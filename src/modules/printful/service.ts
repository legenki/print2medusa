import { MedusaError, MedusaService } from "@medusajs/framework/utils"
import { createHash } from "crypto"
import { PrintfulClient } from "../../utils/printful-client"
import type { PrintfulPluginOptions } from "../../utils/types"
import {
  webhookEnvelope,
  type PrintfulWebhookPayload,
} from "../../utils/webhook-events"
import { webhookUrlFor } from "../../utils/webhook-path"
import PrintfulOrderLink from "./models/printful-order-link"
import PrintfulProductLink from "./models/printful-product-link"
import PrintfulSyncLog from "./models/printful-sync-log"
import PrintfulVariantLink from "./models/printful-variant-link"
import PrintfulWebhookEvent from "./models/printful-webhook-event"

type InjectedDependencies = Record<string, unknown>

/**
 * Minimal shape of MikroORM's SqlEntityManager that we depend on.
 *
 * `baseRepository_` is assigned by MedusaService's constructor from
 * `container.baseRepository` (see @medusajs/utils AbstractModuleService_), but
 * it is not part of the factory's declared return type, so a subclass has to
 * redeclare it to reach `getActiveManager()`.
 */
type SqlLikeManager = {
  execute<T = unknown>(query: string, params?: unknown[]): Promise<T>
}

type BaseRepositoryLike = {
  getActiveManager<TManager = unknown>(context?: {
    transactionManager?: unknown
    manager?: unknown
  }): TManager
  transaction<T>(
    task: (manager: SqlLikeManager) => Promise<T>,
    options?: unknown
  ): Promise<T>
}

/**
 * Sentinel stored in a placeholder link before the Printful order exists.
 *
 * Migration20260731000000 excludes this exact value from the unique index on
 * printful_order_id. Changing it without updating that migration reintroduces
 * the concurrent-claim race; tests/order-link.test.ts guards the pairing.
 */
export const PENDING_PRINTFUL_ORDER_ID = "pending"

/**
 * Shortest webhook secret the module will start with.
 *
 * The secret is the sole authentication for the public webhook endpoint, so
 * its length is what stands between a stranger and forged shipment events.
 */
export const MIN_WEBHOOK_SECRET_LENGTH = 32

/** Attempts before an event is parked as permanently failed. */
export const MAX_WEBHOOK_ATTEMPTS = 20

/**
 * Days a settled webhook event is kept before the prune job removes it.
 *
 * Long past the point it is useful: Printful stops redelivering an event
 * within days, and the row's only later reader is the health panel, which
 * pruneWebhookEvents protects separately.
 */
export const WEBHOOK_EVENT_RETENTION_DAYS = 30

/** Backoff: 5 minutes doubling per attempt, capped at 6 hours. */
export function nextRetryDelayMs(attempts: number): number {
  const FIVE_MINUTES = 5 * 60 * 1000
  const SIX_HOURS = 6 * 60 * 60 * 1000
  return Math.min(FIVE_MINUTES * Math.pow(2, attempts), SIX_HOURS)
}

/**
 * Stable 64-bit key for pg_advisory_xact_lock, derived from the order id.
 *
 * Returned as two signed 32-bit halves because that is the shape the
 * two-argument form takes — `pg_advisory_xact_lock(int4, int4)` — and
 * readInt32BE yields exactly that width. The order id itself never reaches
 * SQL; only these two numbers do, as bind parameters.
 *
 * The single-argument form was 32 bits, where distinct orders collided at
 * roughly 2 per 200k ids. A collision only serialized two unrelated orders,
 * which is slower rather than wrong — but 64 bits makes it not worth thinking
 * about, for one extra bind parameter.
 */
export function lockKeyFor(printfulOrderId: string): [number, number] {
  const digest = createHash("sha256").update(String(printfulOrderId)).digest()
  return [digest.readInt32BE(0), digest.readInt32BE(4)]
}

/**
 * Detect a Postgres unique-constraint violation (SQLSTATE 23505) regardless of
 * how the ORM wraps the driver error. Used to turn a lost insert race into a
 * clean "already claimed" signal instead of a thrown error.
 *
 * The mapped-MedusaError branch is load-bearing and cannot be dropped. Medusa's
 * dbErrorMapper (@medusajs/utils dal/mikro-orm/db-error-mapper) intercepts the
 * driver's 23505 and throws a BRAND NEW MedusaError carrying only
 * `type: "invalid_data"` and a prose message ending "already exists." — no
 * `code`, no `cause` chain, and no "23505" anywhere in the text. Every other
 * branch here misses it. Without this check a redelivered webhook (which
 * Printful sends by design) surfaces as a 500 instead of being absorbed as a
 * duplicate, and Printful then retries an event that can never succeed.
 * Verified against a real Postgres in tests/webhook-route.integration.test.ts.
 */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false
  }
  const e = err as {
    code?: string
    cause?: unknown
    message?: string
    type?: string
  }
  if (e.code === "23505") {
    return true
  }
  if (typeof e.message === "string" && e.message.includes("23505")) {
    return true
  }
  if (
    e.type === "invalid_data" &&
    typeof e.message === "string" &&
    /already exists\.?$/i.test(e.message.trim())
  ) {
    return true
  }
  if (e.cause && e.cause !== err) {
    return isUniqueViolation(e.cause)
  }
  return false
}

class PrintfulModuleService extends MedusaService({
  PrintfulProductLink,
  PrintfulVariantLink,
  PrintfulSyncLog,
  PrintfulOrderLink,
  PrintfulWebhookEvent,
}) {
  protected options_: PrintfulPluginOptions
  protected client_: PrintfulClient | null = null
  /** Injected by MedusaService's constructor; see BaseRepositoryLike above. */
  declare protected baseRepository_: BaseRepositoryLike

  constructor(
    container: InjectedDependencies,
    options?: PrintfulPluginOptions
  ) {
    // MedusaService multi-arg constructor
    super(...arguments)
    this.options_ = options ?? ({} as PrintfulPluginOptions)

    // The secret is the whole authentication for the public webhook endpoint:
    // it sits in the URL path and anyone who guesses it can post forged
    // shipment events. Verification is already constant-time, so length is
    // what remains — 32 characters puts brute force out of reach.
    //
    // Refused at construction rather than at the first request. A too-short
    // secret is a misconfiguration, and failing at boot surfaces it while
    // someone is watching, instead of leaving a weak endpoint live.
    //
    // Only checked when set: the option is optional, and a deployment that
    // never registers a webhook is entitled to omit it.
    const secret = this.options_.webhookSecret
    if (secret !== undefined && secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
      throw new Error(
        `Printful webhookSecret must be at least ${MIN_WEBHOOK_SECRET_LENGTH} characters (got ${secret.length}).`
      )
    }

    // Same reasoning: a mistyped address would otherwise surface only when an
    // admin next registers the webhook. Only the address is being checked, so
    // the secret passed here is a stand-in.
    if (this.options_.webhookBaseUrl !== undefined) {
      const address = webhookUrlFor(
        this.options_.webhookBaseUrl,
        "secret",
        "webhookBaseUrl"
      )
      if (!address.ok) {
        throw new MedusaError(
          MedusaError.Types.INVALID_ARGUMENT,
          `Printful ${address.reason}.`
        )
      }
    }
  }

  async getOptions(): Promise<PrintfulPluginOptions> {
    return this.options_
  }

  async getClient(): Promise<PrintfulClient> {
    if (!this.client_) {
      if (!this.options_?.apiToken) {
        throw new Error(
          "Printful apiToken is missing. Set it in plugin options (PRINTFUL_API_TOKEN)."
        )
      }
      this.client_ = new PrintfulClient({
        apiToken: this.options_.apiToken,
        storeId: this.options_.storeId,
        // Undefined leaves the client on its own default; passing it through
        // is what makes the plugin option have any effect at all.
        timeoutMs: this.options_.timeoutMs,
      })
    }
    return this.client_
  }

  async getStoreId(): Promise<string> {
    return this.options_?.storeId ?? "default"
  }

  async findProductLink(syncProductId: string) {
    const storeId = await this.getStoreId()
    const [link] = await this.listPrintfulProductLinks({
      printful_store_id: storeId,
      printful_sync_product_id: String(syncProductId),
    })
    return link ?? null
  }

  async findVariantLink(syncVariantId: string) {
    const storeId = await this.getStoreId()
    const [link] = await this.listPrintfulVariantLinks({
      printful_store_id: storeId,
      printful_sync_variant_id: String(syncVariantId),
    })
    return link ?? null
  }

  async findVariantLinkByMedusaId(medusaVariantId: string) {
    const [link] = await this.listPrintfulVariantLinks({
      medusa_variant_id: medusaVariantId,
    })
    return link ?? null
  }

  async findOrderLink(medusaOrderId: string) {
    const [link] = await this.listPrintfulOrderLinks({
      medusa_order_id: medusaOrderId,
    })
    return link ?? null
  }

  /** Reverse lookup used by webhooks, which only know the Printful order id. */
  async findOrderLinkByPrintfulId(printfulOrderId: string) {
    const [link] = await this.listPrintfulOrderLinks({
      printful_order_id: String(printfulOrderId),
    })
    return link ?? null
  }

  /**
   * Store an inbound event. Returns null when the event_id already exists,
   * which is how redelivered webhooks are absorbed.
   *
   * Only the delivery envelope of `payload` is written — see webhookEnvelope.
   * Stripping here rather than in the route means no caller can store a
   * recipient's details by passing the whole body.
   */
  async recordWebhookEvent(input: {
    event_id: string
    type: string
    printful_order_id: string
    printful_shipment_id?: string | null
    payload: PrintfulWebhookPayload
    status?: string
  }) {
    try {
      return await this.createPrintfulWebhookEvents({
        event_id: input.event_id,
        type: input.type,
        printful_order_id: input.printful_order_id,
        printful_shipment_id: input.printful_shipment_id ?? null,
        payload: webhookEnvelope(input.payload),
        status: input.status ?? "received",
        attempts: 0,
        next_retry_at: new Date(),
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        return null
      }
      throw err
    }
  }

  async findWebhookEvent(eventId: string) {
    const [event] = await this.listPrintfulWebhookEvents({ event_id: eventId })
    return event ?? null
  }

  /**
   * Events due for another processing attempt, most overdue first. Ordering by
   * next_retry_at (not created_at) lets the ("status", "next_retry_at") index
   * satisfy the sort instead of paying an explicit Sort node on every sweep.
   */
  async listDueWebhookEvents(limit = 50) {
    return this.listPrintfulWebhookEvents(
      {
        status: ["received", "deferred"],
        next_retry_at: { $lte: new Date() },
        attempts: { $lt: MAX_WEBHOOK_ATTEMPTS },
      },
      { take: limit, order: { next_retry_at: "ASC" } }
    )
  }

  /**
   * Delete settled webhook events — `processed` and `ignored` — created before
   * `olderThan`, except the newest `keepNewest` rows of the table. Returns how
   * many were removed.
   *
   * `received` and `deferred` rows are still in flight and `failed` ones wait
   * for a human, so all three stay whatever their age.
   *
   * The newest rows are kept so the health panel, which reads exactly that
   * window, still sees the last delivery in a store that has gone quiet for a
   * month. Pruning it would turn "working, nothing lately" into "nothing ever
   * received".
   *
   * A redelivery of a pruned event is stored again as new. That is safe: the
   * apply workflow re-reads the order from Printful and skips shipments
   * already recorded on a fulfillment.
   *
   * One statement, so the window it protects is the one it deletes against.
   */
  async pruneWebhookEvents(
    olderThan: Date,
    keepNewest: number
  ): Promise<number> {
    return this.baseRepository_.transaction(async (manager) => {
      const result = await manager.execute<
        Array<{ id: string }> | { rows?: Array<{ id: string }> }
      >(
        `delete from "printful_webhook_event"
          where "status" in ('processed', 'ignored')
            and "created_at" < ?
            and "id" not in (
              select "id" from "printful_webhook_event"
               where "deleted_at" is null
               order by "created_at" desc
               limit ?
            )
          returning "id"`,
        [olderThan, keepNewest]
      )
      const rows = Array.isArray(result) ? result : (result?.rows ?? [])
      return rows.length
    })
  }

  /**
   * Serialize work per Printful order. Two events for one order must not be
   * applied concurrently: both could pass the "shipment already recorded"
   * check before either writes, producing two fulfillments for one parcel.
   * Different orders remain parallel.
   *
   * This provides serialization, NOT atomicity. Work performed inside `fn`
   * (core-flow runs, module-service writes) uses its own managers and commits
   * independently of this transaction, so a later failure does not roll the
   * earlier writes back. Callers must not assume all-or-nothing semantics.
   *
   * Uses the transaction-scoped lock deliberately. The session-scoped variant
   * cannot work here: getActiveManager() forks without a transaction context,
   * so knex takes a fresh pool connection per statement and the unlock can land
   * on a different connection than the lock — leaking the lock permanently.
   * pg_advisory_xact_lock is released by Postgres on commit or rollback.
   */
  async withOrderLock<T>(
    printfulOrderId: string,
    fn: () => Promise<T>
  ): Promise<T> {
    const keys = lockKeyFor(printfulOrderId)
    return this.baseRepository_.transaction(
      async (txManager: SqlLikeManager) => {
        await txManager.execute("select pg_advisory_xact_lock(?, ?)", keys)
        return await fn()
      }
    )
  }

  /**
   * Atomically claim an order for Printful creation. Relies on the unique index
   * on `medusa_order_id` so that concurrent captures cannot both proceed to
   * `client.createOrder` — the loser hits a unique-constraint violation and is
   * reported as `claimed: false`, avoiding duplicate Printful orders.
   *
   * Returns the created placeholder link on success, or null if already claimed.
   */
  async claimOrderLink(medusaOrderId: string): Promise<{
    id: string
    printful_order_id: string
  } | null> {
    try {
      const link = await this.createPrintfulOrderLinks({
        medusa_order_id: medusaOrderId,
        printful_order_id: PENDING_PRINTFUL_ORDER_ID,
        external_id: medusaOrderId,
        status: "pending",
      })
      return link
    } catch (err) {
      if (isUniqueViolation(err)) {
        return null
      }
      throw err
    }
  }

  /**
   * Claims still holding the `pending` sentinel, oldest first — creates whose
   * outcome was never established. The order sweep settles them; without it
   * they waited for a payment event that never comes again.
   */
  async listUnresolvedOrderLinks(limit = 25) {
    return this.listPrintfulOrderLinks(
      { printful_order_id: PENDING_PRINTFUL_ORDER_ID },
      { take: limit, order: { created_at: "ASC" } }
    )
  }

  /**
   * Leave a durable record of a create attempt that failed with no Printful
   * order behind it, so the order sweep retries it.
   *
   * Without this, the only trace of such a failure was a log line. Order
   * creation is triggered once, by `payment.captured`; an attempt that failed
   * before the claim — or one Printful refused, after which the claim is
   * released — left nothing for the sweep to find, and a paid order never
   * reached Printful.
   *
   * The record is an ordinary unresolved claim: the `pending` sentinel, with
   * `last_attempt_at` set. That is exactly what the sweep and every later
   * create already know how to settle — look the order up by `external_id`,
   * adopt it if Printful has it, create it if not — so a failure needs no
   * second recovery path. It also still blocks a concurrent create, as any
   * claim does.
   *
   * A link holding a real Printful order id is left alone: that order exists.
   * A held claim keeps the reason reconcileClaim wrote, which says more than
   * the error that followed it.
   */
  async recordFailedOrderAttempt(input: {
    medusa_order_id: string
    attempts: number
    error_message: string
  }): Promise<void> {
    const errorMessage = input.error_message.slice(0, 1000)
    const now = new Date()
    const link = await this.findOrderLink(input.medusa_order_id)

    if (link) {
      if (link.printful_order_id !== PENDING_PRINTFUL_ORDER_ID) {
        return
      }
      await this.updatePrintfulOrderLinks({
        id: link.id,
        attempts: input.attempts,
        last_attempt_at: now,
        ...(link.status === "unverified"
          ? {}
          : { status: "failed", error_message: errorMessage }),
      })
      return
    }

    try {
      await this.createPrintfulOrderLinks({
        medusa_order_id: input.medusa_order_id,
        printful_order_id: PENDING_PRINTFUL_ORDER_ID,
        external_id: input.medusa_order_id,
        status: "failed",
        error_message: errorMessage,
        last_attempt_at: now,
        attempts: input.attempts,
      })
    } catch (err) {
      // Another run claimed the order in the meantime. Its claim now carries
      // the order, and it records its own outcome.
      if (isUniqueViolation(err)) {
        return
      }
      throw err
    }
  }

  async getLatestSyncLog() {
    const logs = await this.listPrintfulSyncLogs(
      {},
      { take: 1, order: { started_at: "DESC" } }
    )
    return logs[0] ?? null
  }

  /**
   * Run one conditional UPDATE on printful_sync_log and return the ids it
   * changed.
   *
   * Raw SQL on purpose. The generated list-then-update pair leaves a window
   * between the read that decides and the write that acts: a heartbeat landing
   * in it still gets its live sync marked failed, which frees the claim for a
   * second sync over the same catalog. With the predicate in the UPDATE itself
   * Postgres re-checks it against the row it locks, so the decision and the
   * write are one statement.
   */
  private async failSyncLogsWhere(
    predicate: string,
    params: unknown[],
    errorMessage: string
  ): Promise<string[]> {
    return this.baseRepository_.transaction(async (manager) => {
      const result = await manager.execute<
        Array<{ id: string }> | { rows?: Array<{ id: string }> }
      >(
        `update "printful_sync_log"
            set "status" = 'failed',
                "error_message" = ?,
                "finished_at" = now(),
                "updated_at" = now()
          where "status" = 'running'
            and "deleted_at" is null
            and (${predicate})
          returning "id"`,
        [errorMessage, ...params]
      )
      const rows = Array.isArray(result) ? result : (result?.rows ?? [])
      return rows.map((row) => row.id)
    })
  }

  /**
   * Mark abandoned running syncs as failed.
   *
   * A row is abandoned when its heartbeat is older than the stale window, or
   * when it never got one. One statement — see failSyncLogsWhere.
   */
  async reapStaleSyncLogs(staleMinutes: number): Promise<number> {
    const cutoff = new Date(Date.now() - staleMinutes * 60 * 1000)
    const reaped = await this.failSyncLogsWhere(
      `"heartbeat_at" is null or "heartbeat_at" < ?`,
      [cutoff],
      "stale_running"
    )
    return reaped.length
  }

  /**
   * Mark one sync failed because its workflow failed, if it is still running.
   *
   * Without this a sync whose workflow threw stayed `running` — blocking every
   * other sync and showing the admin a progress bar — until the stale reaper
   * noticed an hour later.
   */
  async failRunningSyncLog(id: string, errorMessage: string): Promise<boolean> {
    const failed = await this.failSyncLogsWhere(
      `"id" = ?`,
      [id],
      errorMessage.slice(0, 1000)
    )
    return failed.length > 0
  }

  /**
   * Claim the right to run a sync.
   *
   * Returns the new log on success, or null when another sync already holds
   * the claim. The unique index on `status = 'running'` is what makes this
   * atomic — a second concurrent claim collides in the database rather than
   * racing between a read and a write.
   */
  async claimSyncLog(staleMinutes: number): Promise<{ id: string } | null> {
    await this.reapStaleSyncLogs(staleMinutes)

    const now = new Date()
    try {
      return await this.createPrintfulSyncLogs({
        status: "running",
        started_at: now,
        heartbeat_at: now,
        products_created: 0,
        products_updated: 0,
        products_failed: 0,
        products_processed: 0,
        products_total: 0,
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        return null
      }
      throw err
    }
  }

  /** The sync currently holding the claim, for a 409 body. */
  async getRunningSyncLog() {
    const [log] = await this.listPrintfulSyncLogs({ status: "running" })
    return log ?? null
  }

  /**
   * Clear a specific stuck sync on an operator's instruction.
   *
   * Separate from `reapStaleSyncLogs` on purpose. That one is the timeout
   * reaper: it selects its own victims by age and stamps them `stale_running`.
   * This one clears exactly the row the operator was looking at and records a
   * marker naming them as the cause, so the two are distinguishable in the log
   * long after the fact.
   *
   * The `heartbeat_at` predicate, evaluated inside the UPDATE itself, makes
   * the write conditional on the row still being as stale as the caller
   * observed. Between the route's read and this
   * write, a sync everyone believed dead can emit one more heartbeat; without
   * this predicate that row would be marked `failed` underneath a live
   * process. With it, the late heartbeat moves `heartbeat_at` past the
   * observed value, the update matches nothing, and the caller is told the
   * sync is alive after all.
   *
   * Returns true when a row was actually cleared.
   */
  async clearStuckSyncLog(input: {
    id: string
    /** The heartbeat the caller based its decision on; null if there was none. */
    observedHeartbeatAt: Date | null
    errorMessage: string
  }): Promise<boolean> {
    const cleared = input.observedHeartbeatAt
      ? await this.failSyncLogsWhere(
          `"id" = ? and "heartbeat_at" <= ?`,
          [input.id, input.observedHeartbeatAt],
          input.errorMessage
        )
      : await this.failSyncLogsWhere(
          `"id" = ? and "heartbeat_at" is null`,
          [input.id],
          input.errorMessage
        )
    return cleared.length > 0
  }

  /** Refresh the claim so it is not reaped, and report progress. */
  async heartbeatSyncLog(
    id: string,
    progress: { products_processed?: number; products_total?: number } = {}
  ) {
    return this.updatePrintfulSyncLogs({
      id,
      heartbeat_at: new Date(),
      ...progress,
    })
  }
}

export default PrintfulModuleService
