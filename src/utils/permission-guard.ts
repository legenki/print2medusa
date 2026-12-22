import * as frameworkHttp from "@medusajs/framework/http"
import type { MiddlewareRoute } from "@medusajs/framework/http"

type Policy = { resource: string; operation: string }

type Middleware = NonNullable<MiddlewareRoute["middlewares"]>[number]

/** The one export this file needs, absent from Medusa before 2.22.3. */
type FrameworkHttp = { authorize?: (policies: Policy[]) => Middleware }

/**
 * What to spread into a `defineMiddlewares` route so that only an admin whose
 * roles grant `policy` gets through.
 *
 * Medusa checks nothing on a plugin's admin routes beyond the login unless the
 * plugin asks for it. How to ask changed inside the range this plugin
 * supports: 2.22.3 introduced the `authorize` middleware and stopped reading
 * the route's `policies` property, which is what earlier releases check.
 *
 * Either way the check applies only in a store running Medusa's RBAC module.
 * Without it every admin is equal, and Medusa skips the check.
 */
export function permissionGuard(
  policy: Policy,
  http: FrameworkHttp = frameworkHttp as FrameworkHttp
): { middlewares: Middleware[] } | { policies: Policy[] } {
  return http.authorize
    ? { middlewares: [http.authorize([policy])] }
    : { policies: [policy] }
}
