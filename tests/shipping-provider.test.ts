import type { ICachingModuleService } from "@medusajs/framework/types"
import { createRequire } from "module"
import path from "path"
import { describe, expect, it, vi } from "vitest"
import PrintfulFulfillmentProviderService from "../src/providers/printful-fulfillment/service"
import type { ShippingInfo } from "../src/utils/types"
import { PRINTFUL_RETURN_OPTION_ID } from "../src/utils/shipping-rates"

const RATES: ShippingInfo[] = [
  { id: "STANDARD", name: "Flat Rate", rate: "4.99", currency: "USD" },
]

function makeLogger() {
  return { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}

/** Query stub reporting every variant as Printful catalog variant 4012. */
function makeQuery() {
  return {
    graph: vi.fn().mockResolvedValue({
      data: [
        { id: "var_1", metadata: { printful_catalog_variant_id: "4012" } },
      ],
    }),
  }
}

/**
 * Medusa's Caching Module takes one object per call. Typed against its real
 * interface: a stub shaped to match the provider instead is how a provider
 * calling it the wrong way passed every test here.
 */
type CachingModule = Pick<ICachingModuleService, "get" | "set">

function makeCache() {
  const store = new Map<string, unknown>()
  return {
    get: vi.fn<CachingModule["get"]>(async ({ key }) =>
      key ? (store.get(key) ?? null) : null
    ),
    set: vi.fn<CachingModule["set"]>(async ({ key, data }) => {
      store.set(key, data)
    }),
    _store: store,
  } satisfies CachingModule & { _store: Map<string, unknown> }
}

/** The Caching Module Medusa ships, over its own in-memory provider. */
function makeRealCachingModule() {
  const require_ = createRequire(import.meta.url)
  const load = (file: string) =>
    require_(
      path.join(path.dirname(require_.resolve("@medusajs/caching")), file)
    )
  const { MemoryCachingProvider } = load("providers/memory-cache.js")
  const provider = new MemoryCachingProvider({
    logger: makeLogger(),
    hasher: (value: string) => value,
  })
  const caching = new (load("services/cache-module.js").default)(
    {
      cacheProviderService: { retrieveProvider: () => provider },
      [load("types/index.js").CachingDefaultProvider]: "memory",
      strategy: class {
        async computeTags() {
          return []
        }
      },
      logger: makeLogger(),
    },
    { options: {} }
  )
  return { caching, shutdown: () => provider.shutdown() }
}

const CONTEXT = {
  id: "cart_1",
  currency_code: "usd",
  shipping_address: {
    country_code: "US",
    province: "California",
    city: "Chatsworth",
    postal_code: "91311",
    address_1: "19749 Dearborn St",
  },
  items: [{ variant: { id: "var_1" }, quantity: 1, unit_price: 25 }],
} as never

function makeProvider(opts: {
  getShippingRates?: unknown
  query?: unknown
  cache?: unknown
  fallback?: Record<string, number>
}) {
  const logger = makeLogger()
  const service = new PrintfulFulfillmentProviderService(
    {
      logger,
      query: opts.query as never,
      caching: opts.cache as never,
    } as never,
    {
      apiToken: "token",
      liveShippingRates: true,
      fallbackShippingRates: opts.fallback ?? { STANDARD: 7 },
    } as never
  )
  if (opts.getShippingRates) {
    // Swap the whole client for a stub exposing only getShippingRates — the
    // only method calculatePrice uses. No real HTTP happens in these tests.
    ;(service as never as { client_: unknown }).client_ = {
      getShippingRates: opts.getShippingRates,
    }
  }
  return { service, logger }
}

describe("calculatePrice", () => {
  it("returns the live rate when Printful answers", async () => {
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(4.99)
    expect(result.is_calculated_price_tax_inclusive).toBe(false)
  })

  it("falls back to the flat rate when Printful is unreachable", async () => {
    const { service, logger } = makeProvider({
      getShippingRates: vi.fn().mockRejectedValue(new Error("ETIMEDOUT")),
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(7)
    expect(logger.warn).toHaveBeenCalled()
  })

  it("falls back when the requested method is not offered", async () => {
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache: makeCache(),
      fallback: { EXPRESS: 15 },
    })

    const result = await service.calculatePrice(
      { id: "EXPRESS" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(15)
  })

  it("never calls Printful when the address is incomplete", async () => {
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      { ...(CONTEXT as object), shipping_address: {} } as never
    )

    expect(getShippingRates).not.toHaveBeenCalled()
    expect(result.calculated_amount).toBe(7)
  })

  it("never calls Printful when no line resolves to a Printful variant", async () => {
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: {
        graph: vi.fn().mockResolvedValue({
          data: [{ id: "var_1", metadata: {} }],
        }),
      },
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(getShippingRates).not.toHaveBeenCalled()
    expect(result.calculated_amount).toBe(7)
  })

  it("falls back when query is unavailable", async () => {
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service, logger } = makeProvider({
      getShippingRates,
      query: undefined,
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(getShippingRates).not.toHaveBeenCalled()
    expect(result.calculated_amount).toBe(7)
    expect(logger.error).toHaveBeenCalled()
  })

  it("returns zero and logs an error when no fallback is configured", async () => {
    const logger = makeLogger()
    const service = new PrintfulFulfillmentProviderService(
      { logger } as never,
      { apiToken: "token", liveShippingRates: true } as never
    )

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(0)
    expect(logger.error).toHaveBeenCalled()
  })

  it("serves a second option from cache without a second API call", async () => {
    const getShippingRates = vi
      .fn()
      .mockResolvedValue([
        ...RATES,
        { id: "EXPRESS", name: "Express", rate: "15.50", currency: "USD" },
      ])
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache: makeCache(),
    })

    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )
    await service.calculatePrice(
      { id: "EXPRESS" } as never,
      {} as never,
      CONTEXT
    )

    expect(getShippingRates).toHaveBeenCalledTimes(1)
  })

  it("serves repeat and emergency quotes from Medusa's real Caching Module", async () => {
    const { caching, shutdown } = makeRealCachingModule()
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache: caching,
    })
    const price = async () =>
      (
        await service.calculatePrice(
          { id: "STANDARD" } as never,
          {} as never,
          CONTEXT
        )
      ).calculated_amount

    try {
      expect([await price(), await price()]).toEqual([4.99, 4.99])
      expect(getShippingRates).toHaveBeenCalledTimes(1)

      // An hour on the quote is no longer fresh, and Printful is down: the
      // last real price is still better than the flat rate of 7.
      getShippingRates.mockRejectedValue(new Error("ETIMEDOUT"))
      const now = Date.now()
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 3_600_000)
      try {
        expect(await price()).toBe(4.99)
      } finally {
        clock.mockRestore()
      }
    } finally {
      await shutdown()
    }
  })

  it("says so when the cache refuses a call, and still quotes", async () => {
    const { service, logger } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache: {
        get: vi.fn().mockRejectedValue(new Error("read refused")),
        set: vi.fn().mockRejectedValue(new Error("write refused")),
      },
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(4.99)
    const logged = logger.warn.mock.calls.map((c) => String(c[0])).join("\n")
    expect(logged).toContain("read refused")
    expect(logged).toContain("write refused")
  })

  it("works without a cache module", async () => {
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache: undefined,
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(4.99)
  })

  it("prefers a stale quote over the flat rate", async () => {
    const cache = makeCache()
    const getShippingRates = vi
      .fn()
      .mockResolvedValueOnce(RATES)
      .mockRejectedValueOnce(new Error("ETIMEDOUT"))

    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache,
    })

    // Populate the cache, then age the entry past the freshness window.
    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )
    for (const [k, v] of cache._store) {
      cache._store.set(k, {
        ...(v as object),
        cached_at: Date.now() - 60 * 60 * 1000,
      })
    }

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    // 4.99 from the stale quote, not 7 from the flat rate.
    expect(result.calculated_amount).toBe(4.99)
  })

  it("does not treat inherited object keys as configured rates", async () => {
    const logger = makeLogger()
    const service = new PrintfulFulfillmentProviderService(
      { logger } as never,
      {
        apiToken: "token",
        liveShippingRates: true,
        fallbackShippingRates: { STANDARD: 7 },
      } as never
    )

    for (const inherited of ["toString", "constructor", "valueOf"]) {
      const result = await service.calculatePrice(
        { id: inherited } as never,
        {} as never,
        CONTEXT
      )
      expect(typeof result.calculated_amount).toBe("number")
      expect(result.calculated_amount).toBe(0)
    }
  })

  it("rejects a non-numeric configured rate", async () => {
    const logger = makeLogger()
    const service = new PrintfulFulfillmentProviderService(
      { logger } as never,
      {
        apiToken: "token",
        liveShippingRates: true,
        // A rate that came from JSON or an env var arrives as a string.
        fallbackShippingRates: { STANDARD: "7" },
      } as never
    )

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )
    expect(result.calculated_amount).toBe(0)
    expect(logger.error).toHaveBeenCalled()
  })

  it("treats a corrupt cache entry as a miss and still calls Printful", async () => {
    const cache = makeCache()
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache,
    })

    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )
    for (const [k, v] of cache._store) {
      cache._store.set(k, { ...(v as object), rates: "corrupt" })
    }
    getShippingRates.mockClear()

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    // Printful is healthy — a bad cache entry must not stop us asking it.
    expect(getShippingRates).toHaveBeenCalledTimes(1)
    expect(result.calculated_amount).toBe(4.99)
  })

  it("does not serve a future-dated cache entry as fresh", async () => {
    const cache = makeCache()
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache,
    })

    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )
    // Clock skew on the cache node dates the entry ahead of us.
    for (const [k, v] of cache._store) {
      cache._store.set(k, {
        ...(v as object),
        cached_at: Date.now() + 10 * 365 * 24 * 60 * 60 * 1000,
      })
    }
    getShippingRates.mockClear()

    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(getShippingRates).toHaveBeenCalledTimes(1)
  })

  it("reports a variant-query failure as query_unavailable, not Printful", async () => {
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service, logger } = makeProvider({
      getShippingRates,
      query: { graph: vi.fn().mockRejectedValue(new Error("PG down")) },
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(7)
    expect(getShippingRates).not.toHaveBeenCalled()
    // Our database, not Printful — the log must not send the operator to
    // Printful's status page during their own incident.
    const logged = logger.error.mock.calls.map((c) => String(c[0])).join("\n")
    expect(logged).toContain("variant query failed")
  })

  it("survives a non-array graph result", async () => {
    const { service, logger } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: { graph: vi.fn().mockResolvedValue({ data: { rows: [] } }) },
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    // No Printful items resolve, so this is the flat rate. Assert the *route*,
    // not just the amount: without the Array.isArray guard the object is not
    // iterable, and the amount is still 7 — but it arrives via a thrown
    // TypeError rather than a clean no_printful_items skip. Requiring a silent
    // error log is what distinguishes the two paths.
    expect(result.calculated_amount).toBe(7)
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("caches with the stale window, not the freshness window", async () => {
    const cache = makeCache()
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache,
    })

    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    // The entry must outlive its freshness window, or the stale tier cannot
    // exist — this is the trap the design doc calls out explicitly.
    expect(cache.set.mock.calls[0][0].ttl).toBe(86400)
  })

  it("raises a stale window configured below the freshness window", async () => {
    const logger = makeLogger()
    const cache = makeCache()
    const service = new PrintfulFulfillmentProviderService(
      { logger, query: makeQuery() as never, caching: cache as never } as never,
      {
        apiToken: "token",
        liveShippingRates: true,
        fallbackShippingRates: { STANDARD: 7 },
        shippingRateCacheTtlSeconds: 900,
        shippingRateStaleSeconds: 300,
      } as never
    )
    ;(service as never as { client_: unknown }).client_ = {
      getShippingRates: vi.fn().mockResolvedValue(RATES),
    }

    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )

    // Retention cannot be shorter than freshness, or an entry expires while
    // still considered fresh and the stale tier never gets a chance.
    expect(cache.set.mock.calls[0][0].ttl).toBe(900)
    expect(logger.warn).toHaveBeenCalled()
  })

  it("names the legacy id when a pre-0.3.0 option prices at zero", async () => {
    // getFulfillmentOptions no longer lists these, but an option row created
    // before the upgrade still resolves at checkout — silently, at zero.
    const { service, logger } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.calculatePrice(
      { id: "printful-standard" } as never,
      {} as never,
      CONTEXT
    )

    expect(result.calculated_amount).toBe(0)
    const logged = logger.error.mock.calls.map((c) => String(c[0])).join("\n")
    expect(logged).toContain("pre-0.3.0")
    expect(logged).toContain("printful-standard")
    expect(logged).toContain("STANDARD")
  })
})

describe("canCalculate", () => {
  it("refuses live rates for the return option", async () => {
    const { service } = makeProvider({})

    // Printful quotes outbound shipping only; a live-rated return resolves to
    // zero, so it must be priced flat by the admin instead.
    await expect(
      service.canCalculate({ data: { id: "PRINTFUL_RETURN" } } as never)
    ).resolves.toBe(false)
  })

  it("allows live rates for an outbound method", async () => {
    const { service } = makeProvider({})

    await expect(
      service.canCalculate({ data: { id: "STANDARD" } } as never)
    ).resolves.toBe(true)
  })
})

describe("validateFulfillmentData", () => {
  it("accepts a recognized method id", async () => {
    // No query bridged, so confirmation cannot even build a rate request. The
    // method is still accepted — confirmation failure is always soft — but it
    // is recorded as unconfirmed rather than stamped live.
    const { service } = makeProvider({})

    await expect(
      service.validateFulfillmentData({ id: "STANDARD" }, { foo: 1 }, CONTEXT)
    ).resolves.toEqual({
      printful_option_id: "STANDARD",
      rate_source: "query_unavailable",
    })
  })

  it("rejects an unrecognized method id rather than inventing a default", async () => {
    const { service } = makeProvider({})

    // Silently defaulting records STANDARD on the order while the customer was
    // priced for whatever they actually selected.
    for (const bad of [undefined, null, "", "printful-standard", 42]) {
      await expect(
        service.validateFulfillmentData({ id: bad } as never, {}, {})
      ).rejects.toThrow(/unrecognized method id/)
    }
  })

  it("accepts the return option, which validateOption already allows", async () => {
    // The return option is a first-class option here: `getFulfillmentOptions`
    // lists it and `validateOption` accepts it, and `canCalculate` returns
    // false for it precisely so the admin prices it flat. Rejecting it at this
    // step made an option the merchant could create but never use — the method
    // could not be added to a cart at all.
    const { service } = makeProvider({})

    await expect(
      service.validateFulfillmentData(
        { id: PRINTFUL_RETURN_OPTION_ID },
        { foo: 1 },
        {}
      )
    ).resolves.toEqual({
      printful_option_id: PRINTFUL_RETURN_OPTION_ID,
    })
  })

  it("names the return option in the error listing valid ids", async () => {
    // The message tells a merchant how to fix a broken option, so omitting the
    // return id would send them to recreate it against an outbound method.
    const { service } = makeProvider({})

    await expect(
      service.validateFulfillmentData({ id: "nonsense" }, {}, {})
    ).rejects.toThrow(/PRINTFUL_RETURN/)
  })
})

describe("validateFulfillmentData confirmation", () => {
  /**
   * Seed the cache with a quote under the exact key the pricing path writes,
   * by running `calculatePrice` first. Recomputing the key here by hand would
   * test our arithmetic rather than the agreement between the two paths.
   */
  async function seedCache(
    service: PrintfulFulfillmentProviderService,
    rates: ShippingInfo[] = RATES
  ) {
    const calls = vi.fn().mockResolvedValue(rates)
    const original = (service as never as { client_: unknown }).client_
    ;(service as never as { client_: unknown }).client_ = {
      getShippingRates: calls,
    }
    await service.calculatePrice(
      { id: "STANDARD" } as never,
      {} as never,
      CONTEXT
    )
    ;(service as never as { client_: unknown }).client_ = original
    return calls
  }

  it("confirms live from a fresh cache entry without calling Printful", async () => {
    // The common case: `calculatePrice` populated this exact key moments ago,
    // so selecting the method costs nothing.
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache: makeCache(),
    })
    await seedCache(service)

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      { foo: 1 },
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      printful_shipping: "STANDARD",
      rate_source: "live",
    })
    // The seeding call used its own stub, so this one must be untouched.
    expect(getShippingRates).not.toHaveBeenCalled()
  })

  it("calls Printful once on a cache miss and confirms live", async () => {
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      {},
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      printful_shipping: "STANDARD",
      rate_source: "live",
    })
    expect(getShippingRates).toHaveBeenCalledTimes(1)
  })

  it("does not confirm from a stale entry, and does not fall back to one", async () => {
    // Deliberately unlike `calculatePrice`'s `staleOrFlat`. A stale price is
    // defensible; a stale method confirmation is not — the method may no
    // longer be offered, and stamping "live" would record an agreement
    // Printful never made.
    const cache = makeCache()
    const { service } = makeProvider({
      query: makeQuery(),
      cache,
    })
    await seedCache(service)

    // Age every entry past the freshness window (600s default).
    for (const [key, value] of cache._store) {
      cache._store.set(key, {
        ...(value as object),
        cached_at: Date.now() - 10 * 60 * 1000 - 1000,
      })
    }

    // The re-fetch fails too, so the stale entry is the only thing available —
    // and it must still not confirm.
    ;(service as never as { client_: unknown }).client_ = {
      getShippingRates: vi.fn().mockRejectedValue(new Error("ETIMEDOUT")),
    }

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      {},
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      rate_source: "printful_unreachable",
    })
    expect(result).not.toHaveProperty("printful_shipping")
  })

  it("soft-fails when Printful is unreachable", async () => {
    // Checkout must proceed exactly as it does today. A confirmation failure
    // never blocks a sale.
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockRejectedValue(new Error("ETIMEDOUT")),
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      { foo: 1 },
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      rate_source: "printful_unreachable",
    })
  })

  it("soft-fails when Printful does not offer the method", async () => {
    const { service } = makeProvider({
      getShippingRates: vi
        .fn()
        .mockResolvedValue([
          { id: "OTHER", name: "Other", rate: "3.00", currency: "USD" },
        ]),
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      {},
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      rate_source: "method_unavailable",
    })
  })

  it("soft-fails when the quote is in an unusable currency", async () => {
    const { service } = makeProvider({
      getShippingRates: vi
        .fn()
        .mockResolvedValue([
          { id: "STANDARD", name: "Flat", rate: "4.99", currency: "EUR" },
        ]),
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      {},
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      rate_source: "currency_mismatch",
    })
  })

  it("soft-fails when the cart has no Printful items", async () => {
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      // Reports no catalog id for the variant, so no rate item can be built.
      query: { graph: vi.fn().mockResolvedValue({ data: [] }) },
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      {},
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      rate_source: "no_printful_items",
    })
  })

  it("never confirms the return option, and never calls Printful for it", async () => {
    // Printful quotes outbound shipping only, so a return has nothing to
    // confirm against. It carries no rate_source at all.
    const getShippingRates = vi.fn().mockResolvedValue(RATES)
    const { service } = makeProvider({
      getShippingRates,
      query: makeQuery(),
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: PRINTFUL_RETURN_OPTION_ID },
      { foo: 1 },
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: PRINTFUL_RETURN_OPTION_ID,
    })
    expect(getShippingRates).not.toHaveBeenCalled()
  })

  it("still throws on an unrecognized id rather than soft-failing", async () => {
    // The one hard failure: a misconfigured option is a merchant bug, not a
    // Printful outage, and inventing a default would record one method while
    // the customer was priced for another.
    const { service } = makeProvider({
      query: makeQuery(),
      cache: makeCache(),
    })

    await expect(
      service.validateFulfillmentData({ id: "printful-standard" }, {}, CONTEXT)
    ).rejects.toThrow(/unrecognized method id/)
  })

  it("soft-fails rather than throwing when confirmation blows up unexpectedly", async () => {
    // A bug in our own code must not block a sale either.
    const { service } = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: {
        graph: vi.fn().mockImplementation(() => {
          throw new Error("boom")
        }),
      },
      cache: makeCache(),
    })

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      {},
      CONTEXT
    )

    expect(result).toHaveProperty("printful_option_id", "STANDARD")
    expect(result).not.toHaveProperty("printful_shipping")
  })

  it("keeps printful_option_id whether or not confirmation succeeds", async () => {
    // It predates confirmation and is independent of it.
    const confirmed = makeProvider({
      getShippingRates: vi.fn().mockResolvedValue(RATES),
      query: makeQuery(),
      cache: makeCache(),
    })
    const failed = makeProvider({
      getShippingRates: vi.fn().mockRejectedValue(new Error("down")),
      query: makeQuery(),
      cache: makeCache(),
    })

    for (const { service } of [confirmed, failed]) {
      const result = await service.validateFulfillmentData(
        { id: "STANDARD" },
        {},
        CONTEXT
      )
      expect(result).toHaveProperty("printful_option_id", "STANDARD")
    }
  })
})

describe("checkout latency budget", () => {
  it("builds its client with a short retry budget", () => {
    // calculatePrice runs inside the customer's request. Three retries that
    // each honour a long Retry-After would stall checkout for minutes.
    const { service } = makeProvider({})
    const client = (
      service as never as {
        client_: { maxRetries: number; maxRetryDelayMs: number }
      }
    ).client_
    expect(client.maxRetries).toBeLessThanOrEqual(1)
    expect(client.maxRetryDelayMs).toBeLessThanOrEqual(2_000)
  })
})

describe("fulfillment cancellation", () => {
  function withCancelSpy() {
    const { service, logger } = makeProvider({})
    const cancelOrder = vi.fn().mockResolvedValue({})
    ;(service as never as { client_: unknown }).client_ = { cancelOrder }
    return { service, logger, cancelOrder }
  }

  it("tags a parcel fulfillment with its Printful shipment", async () => {
    const { service } = withCancelSpy()
    const result = await service.createFulfillment(
      {},
      [],
      { id: "order_1" } as never,
      {
        metadata: { printful_order_id: "777", printful_shipment_id: "s1" },
      } as never
    )
    expect(result.data).toMatchObject({
      printful_order_id: "777",
      printful_shipment_id: "s1",
    })
  })

  it("never cancels the whole Printful order for one parcel", async () => {
    // One fulfillment per parcel. Canceling a parcel's record in Medusa used
    // to DELETE the entire Printful order — every other parcel with it.
    const { service, cancelOrder, logger } = withCancelSpy()
    await service.cancelFulfillment({
      printful_order_id: "777",
      printful_shipment_id: "s1",
    })
    expect(cancelOrder).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })

  it("still cancels an order-level fulfillment", async () => {
    const { service, cancelOrder } = withCancelSpy()
    await service.cancelFulfillment({ printful_order_id: "777" })
    expect(cancelOrder).toHaveBeenCalledWith("777")
  })
})

describe("customer-controlled shipping method data", () => {
  // `validateFulfillmentData`'s second argument is the `data` field of the
  // customer's own add-shipping-method request. Its return value becomes
  // `shipping_method.data`, which Medusa later hands to `createFulfillment`.
  const PLANTED = {
    printful_order_id: "../webhooks",
    printful_shipment_id: "s_fake",
    printful_shipping: "EXPRESS",
    rate_source: "live",
  }

  it("keeps nothing the customer sent for an outbound method", async () => {
    const { service } = makeProvider({})

    const result = await service.validateFulfillmentData(
      { id: "STANDARD" },
      PLANTED,
      CONTEXT
    )

    expect(result).toEqual({
      printful_option_id: "STANDARD",
      rate_source: "query_unavailable",
    })
  })

  it("keeps nothing the customer sent for the return option", async () => {
    // The return path skips confirmation entirely, so a pass-through here
    // let a planted `rate_source: "live"` upgrade the outbound shipment.
    const { service } = makeProvider({})

    const result = await service.validateFulfillmentData(
      { id: PRINTFUL_RETURN_OPTION_ID },
      PLANTED,
      {}
    )

    expect(result).toEqual({ printful_option_id: PRINTFUL_RETURN_OPTION_ID })
  })

  it("takes the Printful order id from fulfillment metadata, not data", async () => {
    const { service } = makeProvider({})

    const result = await service.createFulfillment(
      { printful_order_id: "123", printful_shipment_id: "s_fake" },
      [],
      { id: "order_1" } as never,
      { metadata: { printful_order_id: "777" } } as never
    )

    expect(result.data).toMatchObject({ printful_order_id: "777" })
    expect(result.data).not.toHaveProperty("printful_shipment_id")
  })

  it("drops planted ids when no Printful order is known", async () => {
    // Legacy orders may still carry a customer-written id in shipping data.
    const { service } = makeProvider({})

    const result = await service.createFulfillment(
      { printful_order_id: "123", printful_shipment_id: "s_fake", keep: 1 },
      [],
      { id: "order_1" } as never,
      {} as never
    )

    expect(result.data).toEqual({ keep: 1, medusa_order_id: "order_1" })
  })

  it("refuses to cancel anything that is not a Printful order id", async () => {
    const { service, logger } = makeProvider({})
    const cancelOrder = vi.fn().mockResolvedValue({})
    ;(service as never as { client_: unknown }).client_ = { cancelOrder }

    for (const id of ["../webhooks", "pending", "12?x=1", "-1", "0", "1e3"]) {
      await service.cancelFulfillment({ printful_order_id: id })
    }

    expect(cancelOrder).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })
})
