import { MedusaModule } from "@medusajs/framework/modules-sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import middlewaresConfig from "../src/api/middlewares"
import { permissionGuard } from "../src/utils/permission-guard"

/**
 * Run the middlewares registered for POST /admin/printful/webhook, as Medusa
 * would, for an admin holding `permissions`. Resolves when the request would
 * reach the route and rejects with what would be sent instead.
 */
async function requestWebhookChange(permissions: string[]) {
  const route = (middlewaresConfig.routes ?? []).find(
    (r) =>
      r.matcher === "/admin/printful/webhook" && r.methods?.includes("POST")
  )
  const req = {
    auth_context: { actor_type: "user", actor_id: "user_1" },
    // What Medusa itself caches on the request once roles are resolved.
    rbac_context: { role_ids: ["role_1"], permissions },
    scope: { resolve: () => undefined },
  }
  let reached = true
  for (const middleware of route?.middlewares ?? []) {
    reached = false
    await middleware(req as never, {} as never, () => {
      reached = true
    })
  }
  return reached
}

describe("POST /admin/printful/webhook permissions", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("refuses an admin whose roles cannot change store settings", async () => {
    vi.spyOn(MedusaModule, "isInstalled").mockReturnValue(true)

    await expect(requestWebhookChange(["product:read"])).rejects.toThrow(
      /store:update/
    )
  })

  it("lets through an admin who can change store settings", async () => {
    vi.spyOn(MedusaModule, "isInstalled").mockReturnValue(true)

    await expect(requestWebhookChange(["store:update"])).resolves.toBe(true)
    await expect(requestWebhookChange(["*:*"])).resolves.toBe(true)
  })

  it("changes nothing for a store without RBAC", async () => {
    vi.spyOn(MedusaModule, "isInstalled").mockReturnValue(false)

    await expect(requestWebhookChange([])).resolves.toBe(true)
  })
})

describe("permissionGuard", () => {
  const policy = { resource: "store", operation: "update" }

  it("falls back to route policies where Medusa has no authorize middleware", () => {
    // Up to 2.22.2 the router checks a `policies` property on the route;
    // `authorize` arrived in 2.22.3, which no longer reads that property.
    expect(permissionGuard(policy, {})).toEqual({ policies: [policy] })
  })

  it("uses the authorize middleware where Medusa has one", () => {
    const middleware = vi.fn()
    const authorize = vi.fn(() => middleware)

    expect(permissionGuard(policy, { authorize })).toEqual({
      middlewares: [middleware],
    })
    expect(authorize).toHaveBeenCalledWith([policy])
  })
})
