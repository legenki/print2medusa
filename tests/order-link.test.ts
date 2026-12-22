import { readFileSync } from "fs"
import { join } from "path"
import { describe, expect, it } from "vitest"
import PrintfulModuleServiceClass, {
  isUniqueViolation,
  lockKeyFor,
  MAX_WEBHOOK_ATTEMPTS,
  MIN_WEBHOOK_SECRET_LENGTH,
  nextRetryDelayMs,
  PENDING_PRINTFUL_ORDER_ID,
} from "../src/modules/printful/service"

describe("isUniqueViolation", () => {
  it("detects a direct 23505 code", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true)
  })

  it("detects 23505 nested in a cause chain", () => {
    const err = new Error("insert failed")
    ;(err as unknown as { cause: unknown }).cause = {
      cause: { code: "23505" },
    }
    expect(isUniqueViolation(err)).toBe(true)
  })

  it("detects 23505 mentioned in the message", () => {
    expect(
      isUniqueViolation(new Error("duplicate key value ... code 23505"))
    ).toBe(true)
  })

  it("detects the MedusaError that dbErrorMapper substitutes for 23505", () => {
    // Medusa's dbErrorMapper swallows the driver error and throws a fresh
    // MedusaError with no `code`, no `cause`, and no "23505" in the text. This
    // exact shape was captured from a real Postgres insert conflict; if it
    // stops being recognised, redelivered webhooks 500 instead of deduping.
    const mapped = Object.assign(new Error(), {
      __isMedusaError: true,
      type: "invalid_data",
      message: "Printful webhook event with event_id: abc123, already exists.",
    })
    expect(isUniqueViolation(mapped)).toBe(true)
  })

  it("does not treat other invalid_data errors as unique violations", () => {
    expect(
      isUniqueViolation(
        Object.assign(new Error(), {
          type: "invalid_data",
          message: "Cannot set field 'status' of Printful order link to null",
        })
      )
    ).toBe(false)
  })

  it("returns false for unrelated errors", () => {
    expect(isUniqueViolation(new Error("network down"))).toBe(false)
    expect(isUniqueViolation({ code: "23503" })).toBe(false)
    expect(isUniqueViolation(null)).toBe(false)
    expect(isUniqueViolation(undefined)).toBe(false)
    expect(isUniqueViolation("string error")).toBe(false)
  })

  it("does not infinitely recurse on a self-referential cause", () => {
    const err: { cause?: unknown; code?: string } = { code: "42P01" }
    err.cause = err
    expect(isUniqueViolation(err)).toBe(false)
  })
})

describe("PENDING_PRINTFUL_ORDER_ID", () => {
  it("is a stable non-empty sentinel", () => {
    expect(PENDING_PRINTFUL_ORDER_ID).toBe("pending")
  })
})

describe("sentinel coupling between service and migration", () => {
  it("keeps the migration's exclusion predicate in sync with PENDING_PRINTFUL_ORDER_ID", () => {
    const migration = readFileSync(
      join(
        __dirname,
        "../src/modules/printful/migrations/Migration20260731000000.ts"
      ),
      "utf8"
    )

    // The reverse index must exclude the placeholder written by claimOrderLink.
    // Migrations cannot import the constant (they are historical records), so
    // this test is what keeps the literal and the constant from drifting apart.
    expect(migration).toContain(
      `"printful_order_id" <> '${PENDING_PRINTFUL_ORDER_ID}'`
    )
  })
})

describe("nextRetryDelayMs", () => {
  it("starts at five minutes", () => {
    expect(nextRetryDelayMs(0)).toBe(5 * 60 * 1000)
  })

  it("doubles per attempt", () => {
    expect(nextRetryDelayMs(1)).toBe(10 * 60 * 1000)
    expect(nextRetryDelayMs(2)).toBe(20 * 60 * 1000)
  })

  it("caps at six hours", () => {
    expect(nextRetryDelayMs(20)).toBe(6 * 60 * 60 * 1000)
    expect(nextRetryDelayMs(100)).toBe(6 * 60 * 60 * 1000)
  })

  it("never returns a negative or zero delay", () => {
    for (const attempt of [0, 1, 5, 50, 1000]) {
      expect(nextRetryDelayMs(attempt)).toBeGreaterThan(0)
    }
  })
})

describe("lockKeyFor", () => {
  it("is stable for the same order id", () => {
    expect(lockKeyFor("777")).toStrictEqual(lockKeyFor("777"))
  })

  it("differs across order ids", () => {
    expect(lockKeyFor("777")).not.toStrictEqual(lockKeyFor("778"))
  })

  it("fits in two 32-bit signed integers", () => {
    for (const id of ["1", "some-order", "999999999999", ""]) {
      const keys = lockKeyFor(id)
      expect(Array.isArray(keys)).toBe(true)
      expect(keys.length).toBe(2)
      for (const key of keys) {
        expect(Number.isInteger(key)).toBe(true)
        expect(key).toBeGreaterThanOrEqual(-(2 ** 31))
        expect(key).toBeLessThan(2 ** 31)
      }
    }
  })

  it("treats numeric and string forms of an id alike", () => {
    expect(lockKeyFor("42")).toStrictEqual(lockKeyFor(42 as unknown as string))
  })
})

describe("MAX_WEBHOOK_ATTEMPTS", () => {
  it("caps retries at twenty", () => {
    expect(MAX_WEBHOOK_ATTEMPTS).toBe(20)
  })
})

describe("webhookSecret validation", () => {
  // The secret is the sole authentication for the public webhook endpoint, so
  // a short one is a live weakness rather than a style problem. Refused at
  // construction: failing at boot surfaces the misconfiguration while someone
  // is watching, instead of leaving a guessable endpoint serving traffic.
  const construct = (webhookSecret?: string) =>
    new PrintfulModuleServiceClass(
      {} as never,
      {
        apiToken: "t",
        ...(webhookSecret === undefined ? {} : { webhookSecret }),
      } as never
    )

  it("refuses a secret shorter than the minimum", () => {
    expect(() => construct("short")).toThrow(/at least 32 characters/)
  })

  it("names the length it got, so the fix is obvious", () => {
    expect(() => construct("short")).toThrow(/got 5/)
  })

  it("accepts one exactly at the minimum", () => {
    // The boundary itself must pass: an off-by-one here rejects a secret that
    // meets the documented rule.
    expect(() => construct("a".repeat(MIN_WEBHOOK_SECRET_LENGTH))).not.toThrow()
  })

  it("allows the option to be omitted entirely", () => {
    // Optional by design — a deployment that never registers a webhook is
    // entitled to leave it unset, and must still boot.
    expect(() => construct(undefined)).not.toThrow()
  })
})

describe("webhookBaseUrl validation", () => {
  const construct = (webhookBaseUrl?: string) =>
    new PrintfulModuleServiceClass(
      {} as never,
      {
        apiToken: "t",
        ...(webhookBaseUrl === undefined ? {} : { webhookBaseUrl }),
      } as never
    )

  it("refuses an address the webhook could not be registered at", () => {
    // Found at boot, not when an admin next presses Register.
    expect(() => construct("http://shop.example")).toThrow(
      /webhookBaseUrl must use https/
    )
    expect(() => construct("")).toThrow(/webhookBaseUrl is required/)
  })

  it("accepts a usable address, or none", () => {
    expect(() => construct("https://api.shop.example")).not.toThrow()
    expect(() => construct(undefined)).not.toThrow()
  })
})
