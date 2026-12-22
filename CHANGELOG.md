# Changelog

## 0.13.0

Two security fixes and one for live shipping rates. **Set the new
`webhookBaseUrl` option after upgrading**: without it, and without Medusa's
RBAC module, any admin can still point the Printful webhook at another host.
No migrations.

### Security

- **Any admin could point the Printful webhook at another host.**
  `POST /admin/printful/webhook` registered whatever `base_url` it was given,
  and the registered URL contains the webhook secret, so the host named there
  received the secret and every later delivery. Two changes:
  - The new `webhookBaseUrl` plugin option fixes the address. When set, the
    webhook is only ever registered there, whatever the request names. Medusa
    refuses to start if the address is not usable.
  - In a store running Medusa's RBAC module, the route now requires
    `store:update`; it used to check only that an admin was logged in. A store
    without that module has no permissions to check, so there the option is
    the protection.
- **Order metadata planted by a customer was not removed.** Medusa copies cart
  metadata, which a customer can write, onto the order. The plugin meant to
  drop any `printful_*` key it found there before its first write, but it did
  so by leaving the key out of the update, and Medusa merges updates: a key
  left out keeps its value. A planted parcel list or tracking link could
  therefore show on the admin's order page as Printful's. Such keys are now
  deleted explicitly, when the order is created and also in the two cases that
  never tried: an order recovered from an unresolved claim, and an order a
  webhook reaches first. Orders already recorded are not cleaned up; the next
  Printful webhook for one replaces its status and parcel list.

### Fixed

- **Live shipping quotes were never cached.** The provider called Medusa's
  Caching Module with positional arguments, which it rejects, and the error was
  swallowed. Every quote was a Printful call, and during a Printful outage
  checkout fell back to the flat rate instead of the last real price. A cache
  that fails is now logged as a warning.
- An order recovered from an unresolved claim now gets its Printful id, status
  and costs at once, so the order page shows it without waiting for a webhook.

### Changed

- Releases are built with Node 26, the current LTS, instead of Node 22. CI runs
  on both. `engines.node` is unchanged, so stores can stay on the Node version
  their Medusa supports.

Verified: typecheck (source and tests), 627 unit tests, 47 integration tests
against a freshly created Postgres database, lint (0 errors, 13 warnings from
pre-existing rules), format and the build all pass on Node 26 and 22. The
permission check and the rate cache were also exercised on the built plugin
with Medusa 2.21.1, 2.22.7 and 2.25.1.

## 0.12.0

Two fixes worth upgrading for: a paid order that failed to reach Printful is
now retried instead of dropped, and webhook events no longer keep the
customer's address. Run `npx medusa db:migrate` after upgrading — two
migrations.

### Security

- **Webhook events no longer keep the customer's details.** Each event used
  to be stored with Printful's whole body, which carries the order's
  recipient — name, address, email, phone — and nothing ever read it back.
  The event row now keeps only the delivery envelope (`type`, `created`,
  `retries`, `store`); the ids the workflow needs were already columns of
  their own. Migration `Migration20261115000000` reduces rows stored by
  earlier releases the same way.
- **Medusa dev dependencies 2.21.1 → 2.22.7** (and `@medusajs/ui` 4.2.14).
  This clears every critical and high advisory `npm audit` reported, all of
  them in Medusa's own dependencies: `proxy-addr` (critical),
  `@graphql-tools/utils`, `lodash`, `follow-redirects`, `body-parser`,
  `multer`, `compression`, `zod`, `brace-expansion`, `source-map-js`. 19 low
  and moderate remain, in versions Medusa itself pins (`express` 4.22.2 and
  its `qs`, `bullmq`, `uuid`, SendGrid) or in the lint toolchain. The
  plugin has no runtime dependencies, so this protects development and CI;
  the README now recommends stores run Medusa 2.22.7 or later.

### Fixed

- **A paid order that failed to reach Printful was never retried.** Order
  creation runs once, on `payment.captured`. An attempt that failed before
  claiming the order — a database error, items with no Printful variant, no
  shipping address — or one Printful refused outright left only a log line,
  and the `printful-retry-orders` sweep, which reads claims, never saw the
  order again. Every failed attempt now leaves a claim marked `failed` with
  the reason; the sweep retries it after 10 minutes, doubling to at most
  every 2 hours, and never gives up. A retry looks the order up by
  `external_id` first, so it cannot create a duplicate. The order page shows
  the reason and the time of the last attempt while the order has no
  Printful order. New column `printful_order_link.attempts`
  (`Migration20261115000100`).

### Added

- **`printful-prune-webhook-events`**, a daily job deleting settled webhook
  events (`processed`, `ignored`) older than 30 days. In-flight and failed
  events stay, and so do the newest 200, which the webhook health panel reads.

### Changed

- `engines.node` is `^20.19.0 || >=22.12.0`, matching the Medusa releases the
  plugin supports, instead of `>=20`. Developing the plugin needs Node 22.22+,
  which Medusa 2.22 requires.
- CI installs the npm `packageManager` pins (11.17.0) before `npm ci`, as
  the Publish workflow already did. The npm 10 that Node 22 ships rejects
  the lockfile over a peer dependency in Medusa 2.22's admin UI.

Verified: typecheck (source and tests), 615 unit tests, 43 integration tests
against a freshly created Postgres database, lint (0 errors, 13 warnings from
pre-existing rules), format and the build all pass, locally and in CI.

## 0.11.4

No change to the plugin's own code. The first release published through npm
trusted publishing, and one worth reading for its README fix if you use live
shipping rates.

### Fixed

- **The README's live shipping rates setup did not turn them on.** It put
  `liveShippingRates` and `fallbackShippingRates` on the plugin, but the
  fulfillment provider only ever reads the options of its own entry under the
  fulfillment module, so it reported that it could not calculate prices and
  every Printful shipping option stayed flat. If you followed it, move those
  options — and `shippingRateCacheTtlSeconds` / `shippingRateStaleSeconds` if
  set — into the provider's `options`. The README, the example config and the
  options table now show where each option belongs.
- **README and ROADMAP brought up to date**: the `webhooks` token scope, Node
  20.19+ or 22.12+, how deferred webhook events are retried, and entries for
  0.10.0 through 0.11.3.

### Changed

- **Releases publish through npm trusted publishing.** The Publish workflow
  authenticates with its GitHub OIDC token instead of an `NPM_TOKEN` secret,
  and installs the npm that `packageManager` pins (11.17.0), since trusted
  publishing needs npm 11.5.1 or later. See "Releasing" in the README for
  the trusted publisher this needs on npmjs.com.
- **vitest 3.2.7 → 4.1.12 and vite 5.4.21 → 7.3.7** (dev only). This clears
  every advisory `npm audit` reported against vitest, `@vitest/mocker`,
  `tinypool`, vite and esbuild, among them two critical ones. vite 7.3.7
  also replaces the 7.3.6 that Medusa's admin bundler pulled in. Not vitest 5
  or vite 8: vitest 5 drops Node 20, which Medusa still supports, and
  Medusa's admin vite plugin accepts vite 7 at most.

Verified: typecheck (source and tests), 598 unit tests, 33 integration tests
against a freshly created Postgres database, lint (0 errors, 13 warnings from
pre-existing rules), format and the build all pass.

## 0.11.3

The first published release with the 0.11.2 changes below. **0.11.2 was
tagged but never reached npm**: its publish run failed in the integration
tests, before `npm publish`. Upgrade from 0.11.0 straight to 0.11.3 and read
0.11.2's "Upgrading" first.

### Fixed

- **The integration tests no longer build their schema from a hand-kept
  migration list.** Neither list included `Migration20261023000000`, so on a
  fresh Postgres every sync claim failed with
  `column "warning_message" does not exist`. A long-lived local database that
  already had the column hid it.
  A shared helper now applies every migration in the directory, in order. The
  shipped migration itself was always correct — no change to the plugin's own
  code.

Verified: typecheck (source and tests), 598 unit tests, 33 integration tests
against a freshly created Postgres database, lint (0 errors, 13 warnings from
pre-existing rules), format and the build all pass.

## 0.11.2 (not published)

Fixes from a security review. Most of them stop the plugin trusting
`metadata` that a customer writes through Medusa's Store API.

Verified: typecheck (source and tests), 598 unit tests, 33 integration tests
against Postgres, lint (0 errors, 13 warnings from pre-existing rules), format
and the build all pass.

### Upgrading

- **Bundle composition is read from the bundle variant**, at the moment the
  Printful order is created, and no longer from the order line. An edit to a
  bundle now reaches orders that are paid but not yet sent to Printful.
- **`createOnOrderPlaced` acts only on fully captured orders.** An order that
  was only authorized at checkout is sent on `payment.captured`, like on any
  other store.
- **`POST /admin/printful/webhook` requires an `https://` `base_url`**
  (`http://` only for `localhost`) without a query string, fragment or
  credentials.

### Security

- **A customer could choose what Printful prints.** Line item metadata is
  stored as the storefront sends it, and order creation expanded any line
  carrying `printful_bundle_members` — a one-sticker cart could order fifty
  hoodies, billed to the merchant. The `printful_sync_variant_id` fallback
  read the same metadata. Both now come from the variant only. Member
  quantities must be whole numbers and are capped at 100.
- **A customer could have another Printful order canceled.** The shipping
  method's `data` came from the customer's request and was passed through
  into fulfillment data, where `cancelFulfillment` read `printful_order_id`
  from it. Ids were also put into request paths unencoded, so
  `../webhooks` became `DELETE /webhooks`. The provider now keeps only the
  fields it sets itself, takes the order id from fulfillment metadata,
  cancels only numeric ids, and the client encodes every id it puts in a path.
  The same pass-through let a return option carry `rate_source: "live"` and
  upgrade the outbound shipping method.
- **The order widget showed whatever the cart said.** Medusa copies cart
  metadata onto the order, so a customer could plant a Printful order id,
  status, parcels and a `javascript:` tracking link. The widget now appears
  only for orders with a Printful order link (new
  `GET /admin/printful/orders/:id`), renders only http(s) tracking links, and
  order creation drops planted `printful_*` keys before its first write.
- **The webhook secret could be shown or sent in cleartext.** A `base_url`
  with a query string moved the secret past the part the admin GET masks, and
  an unparseable registered URL was returned unmasked.

### Added

- **`warning_message` on sync runs**, kept apart from `error_message` and
  shown on the Printful page and the sync widget. Nothing writes it yet.

### Changed

- The example config no longer falls back to `"supersecret"` for
  `jwtSecret` and `cookieSecret`, and shows `webhookSecret`.

## 0.11.0

### Added

- **Prices in more than one currency.** `additionalCurrencies: ["eur"]` prices
  every variant in euros as well as the Printful store's currency, converted
  on each sync at the ECB daily reference rate. Without it, a Medusa region in
  euros had no price for any Printful product and storefronts showed them at
  zero. `convertedPriceRounding` picks `"charm"` (default: up to .99, never
  below the exact conversion), `"whole"` or `"exact"`. When the rates cannot
  be fetched, existing variants keep their prices rather than losing a
  currency.
- **`metadata.printful_preview_url` on every variant** — the mockup of that
  variant, so a storefront can switch the image when a colour is picked.

### Changed

- **Variants are titled by their options**: `Heather Slate / L` instead of
  Printful's `Unisex t-shirt / Heather Slate / L`, which repeated the product
  title next to it in carts and orders. Existing variants are retitled on the
  next sync.
- **New products list Color before Size**, the order a shopper picks in.

### Fixed

- **Variant names without size and colour fields were split wrongly.** For
  `Unisex t-shirt / Heather Slate / L` the product name was taken as the
  colour and the colour as the size; colour and size are now the last two
  parts.

## 0.10.0

Fixes from a full review. **Contains a breaking configuration change** — read
"Upgrading" first.

### Upgrading

- **`fallbackShippingRates` is now in main units**, like every Medusa v2
  amount: `{ STANDARD: 5 }` is $5.00. A value written for 0.9.x in minor units
  (`500`) now prices shipping at $500 — divide yours by 100 (by 1 for
  zero-decimal currencies, by 1000 for KWD/BHD/JOD/OMR/TND/LYD).
- **Product prices are rewritten on the next sync.** Run one after upgrading;
  every Printful variant price is replaced with the corrected amount.
- New optional options `salesChannelIds` and `shippingProfileId` (see below).
- A new scheduled job, `printful-retry-orders`, runs every 15 minutes.

### Fixed

- **Every amount crossing into Medusa was a hundred times too large.** Medusa
  v2 stores money in the currency's main unit — its admin formats `amount`
  as-is, and payment providers scale it up themselves (Stripe's
  `getSmallestUnit`). The plugin wrote minor units: a $25.00 Printful price
  became a $2,500 variant, a $4.99 live shipping quote charged $499, and the
  customs `value` sent with each rate request was divided by 100. New
  `parsePriceToAmount` / `roundToCurrency` produce main-unit amounts rounded to
  the currency's own precision; `applyMarkup` takes the currency so it rounds
  to cents, whole yen or fils. Order cost metadata (`printful_cost_*`) is the
  plugin's own record and stays in minor units, unchanged.
- **Imported products were invisible on the storefront.** They were created in
  no sales channel and with no shipping profile, so the Store API never listed
  them and carts offered them no shipping option. New products now join
  `salesChannelIds` (default: the store's default sales channel) and get
  `shippingProfileId` (default: the store's `default` profile), on creation
  only.
- **Concurrent creates could delete each other's claim.** A fresh `pending`
  claim looked exactly like an abandoned one, so `order.placed` and
  `payment.captured` arriving together on a capture-on-place store could
  reconcile — and release — a claim whose POST was still in the air. Claims
  younger than ten minutes without `last_attempt_at` are now left alone
  (`create_in_progress`).
- **`POST /orders` was retried inside the client.** A create that timed out
  but landed met Printful's duplicate-`external_id` rejection on the retry; if
  that is a 400 rather than a 409, it read as "never created" and released the
  claim for an order that exists. Creates are never retried by the client now;
  the workflow's lookup by `external_id` settles unknown outcomes.
- **Unresolved claims were never revisited.** A create held as `unverified`,
  or interrupted between claim and POST, waited for a payment event that never
  came again. `printful-retry-orders` settles them through the ordinary create
  workflow. Orders canceled in Medusa are skipped (`order_canceled`).
- **A parcel could stay unshipped forever.** Fulfillment and shipment are two
  workflows; a failure between them left a fulfillment that marked the parcel
  as recorded, so no retry looked again. The webhook path now completes such
  shipments first. A canceled fulfillment no longer counts as recording its
  parcel.
- **Canceling one parcel's fulfillment canceled the whole Printful order.**
  Parcel fulfillments now carry `printful_shipment_id` in their data, and
  `cancelFulfillment` leaves the Printful order alone for them.
- **A bundle was marked fulfilled by its first parcel.** Members shipping in
  separate parcels closed the bundle line with the first one. A bundle unit is
  now fulfilled only once every member has shipped, counted across parcels.
- **A parcel without an item breakdown fulfilled non-Printful lines** of a
  mixed cart. It now covers Printful lines only.
- **Checkout could stall for minutes.** The shipping provider inherited the
  client's three retries, each honouring an uncapped `Retry-After`. It now
  makes one retry with at most a 2s wait; the client caps every retry wait
  (`maxRetryDelayMs`, default 30s).
- **The nightly sync always logged itself as failed.** Its steps run in the
  background, so `run()` returns before any counters exist and reading
  `result.counters` threw. The job no longer reads them.
- **A failed sync stayed `running` for an hour.** A new first step's
  compensation marks the log `failed` (`workflow_failed`) as soon as any step
  throws, freeing the claim.
- **Reaping and clearing a sync were read-then-write.** Both are now a single
  conditional `UPDATE … RETURNING`, so a heartbeat landing between the check
  and the write can no longer get a live sync marked failed.
- **A product deleted in Medusa failed every sync forever.** Its stale product
  and variant links are now dropped and the product is re-imported.
- **Design enrichment fired one catalog request per colour at once** — 84 for
  a full tee — into Printful's rate limiter, caching each 429 as a blank. At
  most four are in flight now.
- **The webhook secret was not URL-encoded** when registering the endpoint, so
  a base64 secret containing `/` or `+` made every delivery 404.
- **Admin lists stopped at 100 or 1000 products.** The design, prompts and
  bundles routes and the sync's bundle pass now page through the whole
  catalogue, so bundle members on large stores are no longer reported missing.
- **The admin page polled five endpoints every 3s during a sync**, one of them
  a live Printful call competing with the sync for the rate limit. It now
  polls sync history only and refreshes the rest once the sync ends. Prompt
  requests are debounced.

### Changed

- CI and publish run `npm run lint` and use Node 22 (Node 20 is end-of-life).

## 0.9.8

Tests and builds against Medusa 2.21.1. No change to the plugin's own code.

### Changed

- **Dev dependencies pinned to `@medusajs/*` 2.21.1** (and `@medusajs/ui`
  4.2.5, which is what 2.21.1's dashboard ships). Exact, as before: they
  record which version the suite ran against.
- **Peer ranges are unchanged** at `^2.18.0`.

### Why this release exists

Stores are moving to 2.21 for its Store API hardening, and the suite should
run against what they run. `dependencies` is still `{}`, so
`npm audit --omit=dev` reports zero before and after; the dev-only count goes
from 84 to 81.

Verified: typecheck (source and tests), 518 unit tests, 31 integration tests
against Postgres, lint (0 errors, 13 warnings from pre-existing rules), format
and the build all pass on 2.21.1.

### What 2.20 and 2.21 change for this plugin

- **Store API field limits (2.20 relation depth, 2.21 strict `allowed`
  lists)** do not reach here. Every route the plugin adds is under
  `/admin/printful` or the webhook at `/hooks/printful/:token`; it defines no
  Store route and requests no Store fields.
- **New `@medusajs/eslint-plugin` workflow rules** (`no-nested-when-then`,
  `missing-when-name`, `throw-in-workflow-definition`) report nothing.
- **Calculated shipping in draft orders (2.20).** Medusa now calls
  `calculatePrice` when an operator adds a calculated shipping option to a
  draft order, but that context carries no `currency_code`. `selectRate`
  refuses a quote it cannot match to a currency, so draft orders get the flat
  fallback (`currency_mismatch`) rather than a live rate — after one Printful
  rate request. Nothing throws and checkout is unaffected. A host can supply
  the currency through the new `setCalculatedShippingPricingContext` hook.

## 0.9.7

Three-decimal currencies, a plumbed-through request deadline, and typed
errors on the order path.

### Fixed

- **Dinars were scaled by 100 instead of 1000.** BHD, JOD, KWD, LYD, OMR and
  TND carry three decimal places: 1 KWD is 1000 fils, so a price Medusa stores
  as `1.234` is 1234 minor units, not 123. `minorUnitFactor` only ever asked
  whether a currency was zero-decimal, so every amount in those six was stored
  at a tenth of its value. Recorded as a known limit in 0.9.3; fixed here.
- **`timeoutMs` was unreachable.** The client has had a 15s per-attempt
  deadline since 0.7.0, but neither `getClient()` nor the fulfillment provider
  passed the option through, so setting it in plugin options did nothing. Both
  now forward it. This matters most for the provider: `calculatePrice` runs
  inside the customer's own "add shipping method" request, so a hanging
  Printful holds up checkout rather than a background job.

### Changed

- **The order path throws `MedusaError`** (`INVALID_DATA`) instead of bare
  `Error` for a non-Printful item mix, a missing shipping address, and an
  unusable `external_id`, matching the fulfillment provider and letting Medusa
  classify them rather than surfacing them as unknown failures.
- **Removed a duplicated `external_id` length check** in
  `create-printful-order`. It sat two lines above `assertUsableExternalId`,
  tested the same bound, and was weaker — length only, no character check.

### Added

- `THREE_DECIMAL_CURRENCIES` and `isThreeDecimalCurrency`, guarded by the same
  two-way comparison against Medusa's `decimal_digits` that protects the
  zero-decimal set, plus a test that no currency can be classified as both.

## 0.9.6

Tests and builds against Medusa 2.19.0. No change to the plugin's own code.

### Changed

- **Dev dependencies pinned to `@medusajs/*` 2.19.0** (and `@medusajs/ui`
  4.2.1, which is what 2.19.0's dashboard ships). The pins are exact on
  purpose — they say which version the suite actually ran against.
- **Peer ranges are unchanged** at `^2.18.0`. They already admit 2.19.0, and
  narrowing them would drop 2.18 hosts for no reason.

### Why this release exists

The plugin declares **no runtime dependencies** — `dependencies: {}` — so
`npm audit --omit=dev` reports zero vulnerabilities both before and after.
Nothing here reaches a host application. What it buys is that the suite now
runs against the version stores are being upgraded to.

### What 2.19.0 changes for this plugin

One thing, and it is an improvement rather than a break:

> fix(core-flows): pass the cart's currency and region to fulfillment providers
> when calculating shipping option prices

`calculatePrice` already reads `context.currency_code`, and refuses to quote
rather than converting when it is absent. With 2.19.0 supplying it reliably,
live Printful rates apply in carts that previously fell back.

The 2.19.0 breaking changes do not reach here. The admin surface imports only
`react`, `@medusajs/ui` and `@medusajs/admin-sdk`, and uses none of the removed
APIs — `Response.json()`, `defer()`, `splitVendorChunkPlugin`, `UIMatch.data`.
The removed `sdk.admin.product.*Option` methods were never called.

### Reading the audit numbers after upgrading

`npm audit` looks worse and is not: high goes from 19 to 72. 51 of those are
Medusa packages whose severity was recomputed from the worst advisory in their
chain, not new findings. Seven are genuinely resolved, including both
`react-router` packages and `fast-uri`. All of it is devDependencies either
way.

## 0.9.5

Follow-up to the 0.9.4 refactor: fixes a webhook handoff that could throw
after the response, and repairs the integration suite it broke.

### Fixed

- **The Event Bus emit ran after `res.json()`.** A failure there — an
  unresolvable bus, a broken transport — threw with the 200 already sent: an
  unhandled rejection Printful reads as success, with nothing logged and the
  event left for the retry job. It now emits before responding, inside a
  `try`/`catch`.
- **A failed emit no longer passes silently.** It logs and still answers 200:
  the durable row is written and the retry job owns it, so asking Printful to
  redeliver an event we already hold would only create a duplicate.
- **The integration suite was red.** The new `webhookSecret` length check
  rejected the test fixture at bootstrap, and the fake container had no
  `event_bus` — six tests failed once the fixture was lengthened. `npm test`
  stayed green throughout, which is why it went unnoticed: it does not run the
  integration suite.

### Added

- **`PRINTFUL_WEBHOOK_RECEIVED`**, shared by the route and the subscriber. A
  typo on either side used to be silent — stored, answered 200, never applied.
- **Four tests over the webhook handoff**: the event is emitted with the stored
  row id, emitted _before_ the response, not emitted for unhandled types, and a
  bus failure still answers 200 while logging.
- **Four tests over the secret check**, including the boundary at exactly 32
  and the omitted-option case.

### Changed

- **`MIN_WEBHOOK_SECRET_LENGTH`** replaces the inline `32`, and the error now
  names the length it received.
- **The `lockKeyFor` docstring** described the 32-bit single-argument lock that
  0.9.4 replaced with the 64-bit two-argument form.
- **Removed `test-workflow.js`**, a debug scratch file that was not ignored and
  would have shipped in the package.

## 0.9.4

Closes a path where one paid order could be printed and shipped twice.

### Fixed

- **A create whose outcome was unknown released its claim.** When
  `POST /orders` threw, `create-printful-order` deleted the claim row and
  rethrew so a retry could create the order. That is right only when the
  request never reached Printful. A create that timed out _after_ Printful
  accepted it is indistinguishable from the caller, and releasing the claim
  there let the next `payment.captured` place a second order — the customer's
  item printed and shipped twice, with the unique index on `medusa_order_id`
  no longer able to stop it.

The claim is now released only on an authoritative answer.

| Failure                         | Outcome                               | Action                      |
| ------------------------------- | ------------------------------------- | --------------------------- |
| 4xx other than 429 and 409      | Printful rejected it                  | release; a retry may create |
| 429, 5xx, timeout, socket error | unknown                               | ask Printful                |
| 409                             | unknown — may be "external_id exists" | ask Printful                |

When the outcome is unknown the order is looked up by `external_id`, the
idempotency key already stamped on every order the plugin creates:

- **found** — the order exists and only the response was lost. The claim is
  completed with the real id and the step reports success rather than
  rethrowing, which would mark a fulfilled order as failed.
- **404** — an authoritative absence. Release the claim; a retry may create it.
- **lookup failed** — still unknown. The claim is _held_, marked
  `status: "unverified"` with the reason and `last_attempt_at`, and logged.

Holding a claim stalls one order visibly and recoverably. Releasing it wrongly
prints and ships a second one. The trade is deliberate.

### 409 is not treated as a rejection

On create it can mean an order with that `external_id` already exists — exactly
the case where releasing the claim duplicates the order. It is classified as
unknown so the lookup decides.

### An outstanding claim no longer strands the order

A link still holding the `pending` sentinel was reported as `already_linked`:
nothing created the order, and nothing ever looked again. Such a link now
reconciles instead. A second `POST /orders` is never issued while a claim is
open.

### Added

- `PrintfulClient.getOrderByExternalId()`. The `@` prefix Printful requires is
  applied inside the client, so a bare external id cannot reach `getOrder()`
  and read a different order that happens to carry it as a numeric id.
- `PrintfulApiError.provesNotCreated`, stating the release policy once.
- `printful_order_link.error_message` and `.last_attempt_at`, with a partial
  index on unresolved rows so a stalled claim is cheap to find.

### `external_id` is validated before the claim

Printful caps it at 32 characters. A Medusa order id — `order_` plus a
26-character ULID — is exactly 32, with nothing to spare. A host app with a
longer id now fails loudly before anything is created, rather than having the
key silently truncated: a shortened key reads as a missing order and invites
the duplicate it was meant to prevent.

### Scopes

Unchanged, and narrower than they may look. The plugin reads Printful products
and never writes them, and never calls `/files` — file previews arrive inside
the sync product response. A token needs only **view orders**, **manage
orders**, **view products** and **manage webhooks**.

## 0.9.3

Fixes a crash that made the entire Medusa admin fail to load.

### Fixed

- **`chr.inherits is not a function` on admin load.** `src/utils/currency.ts`
  imported `defaultCurrencies` from `@medusajs/framework/utils`, and the admin
  order widget imports that file. The package reaches
  `@medusajs/utils/dist/auth/token.js` → `jsonwebtoken` → `jws`, which calls
  `util.inherits` — a Node API absent in browsers. The failure was total: not a
  broken widget, a blank admin.

The currency table is now written out in the module, with no package import.

### Why this was not caught

The import is valid TypeScript and the module exists; only the runtime
environment makes it wrong, so typecheck and the build were both green. The
file's own comment reasoned about the server — "`@medusajs/framework` is a peer
dependency, so the table is always present in a host app" — which is true, and
irrelevant to a file the browser also loads.

`tests/admin-bundle.test.ts` now walks every file reachable from `src/admin`
and fails on any server-only package import. Reintroducing the original line
fails it.

### The hand-written list is checked, not trusted

Taking the table from Medusa was the right instinct: a hand-kept list is how
HUF, ISK and CLP get missed. `currency.test.ts` now compares the built-in set
against `defaultCurrencies` in both directions — a missing code and an invented
one each fail — so the data still comes from Medusa while the import stays on
the server.

### Known limits

- **Six three-decimal currencies are still scaled by 100.** BHD, JOD, KWD, LYD,
  OMR and TND carry `decimal_digits: 3` in Medusa's table, and this code has
  only ever asked whether a currency is zero-decimal. Pre-existing, unchanged
  here, and recorded rather than quietly carried.

## 0.9.2

Merch bundles: one Medusa product that ships as several Printful ones.

### Added

- **Bundles as ordinary Medusa products.** A variant becomes a bundle by
  carrying `printful_bundle_members` in its metadata — a list of member
  variant ids and quantities. It gets its own page, price and images, and no
  new table.
- **Order expansion.** A bundle line is replaced by its members before the
  order reaches Printful.
- **A stock pass over bundles** during a full sync, so a bundle goes off sale
  when a member sells out and comes back when it returns.
- **A "Bundles" panel** on the Printful admin page, and
  **`GET /admin/printful/bundles`**.

### Configuring one

```jsonc
// on the bundle product's variant metadata
{
  "printful_bundle_members": [
    { "variant_id": "variant_01J...", "quantity": 1 },
    { "variant_id": "variant_01K...", "quantity": 2 },
  ],
}
```

### Why expansion is not optional

`create-printful-order` resolves one order line to one Printful item via
`variant_id`. A bundle left unexpanded ships one thing where the customer
bought three — and since a bundle variant has no Printful link of its own, the
order is skipped as `no_printful_items` and nothing ships at all.

Composition is read from the order line's own metadata, captured at purchase.
Editing a bundle after a sale does not change what an already-placed order
ships.

### A bundle is stricter about stock than a product

`planStockActions` drafts a product only when _every_ variant is gone, because
any remaining variant is still sellable. A bundle is a promise to ship all of
it, so one missing member already breaks the promise.

Publication goes through the same `resolvePublication` as everything else: the
plugin undoes only unpublishes it performed, and a draft you made yourself is
left alone.

### Known limits

- **Bundles are reconciled only on a full sync.** Under a `limit` most members
  go unrefreshed, and deciding availability from stale metadata would draft
  bundles on last week's stock.
- **A member the sync cannot load is treated as unknown, not gone.** If no
  member resolves at all, the pass writes nothing — republishing on the
  strength of a failed lookup would put a sold-out bundle back on sale.
- **Fulfillment is recorded against the bundle line, not per member.** Medusa
  has one line to fulfil, so a parcel holding two members counts once against
  it. Printful's per-item detail is preserved in the item `external_id`.
- **Bundle members are not checked at checkout.** A member that sells out
  between the last sync and the order still reaches Printful and fails there.

## 0.9.1

Mockup prompts, built from what Printful actually says about the product.

### Added

- **A "Mockup prompts" panel** on the Printful admin page: pick a style, say
  what the artwork is, copy a prompt per product.
- **`GET /admin/printful/prompts`** — a database read plus string assembly.

### What the plugin does and does not do here

**It writes prompts and stops.** Image generation happens wherever you paste
them, which keeps API keys, rate-limit queues and file storage out of a repo
that is otherwise a clean Printful-to-Medusa integration.

**Printful's own mockup generator does not cover this.** It renders a product
on a plain background — right for a catalogue thumbnail, wrong for the
editorial look these prompts target.

### Three shapes, because the products differ in kind

- **Apparel** — a model wearing it, the fabric named, styled with a companion
  garment chosen by how light the base colour is
- **Embroidery** — thread, never ink. The dad hat supports `EMBROIDERY` only,
  so a prompt calling it printed describes an object Printful cannot make. It
  is also framed head-and-shoulders rather than "full garment visible"
- **Print media** — an object on a wall. No model, no fabric, no base colour,
  and the variant's own size rather than the product's size table

The tote is neither worn nor printed on a chest: it is _carried_, and its
design sits on the front panel.

### What it refuses to invent

Every clause is dropped rather than defaulted when Printful did not report the
fact. The cap has no material in the catalog, so its prompt says nothing about
fabric — a guess of "cotton" would be a claim about the garment. A colour with
no hex gets no hex and no pairing: styling an unknown base colour is the same
error in a different place.

### Colour is the axis

A design ships across seven products every two weeks, and colour is what the
4–5 mockups per product vary along. Colours are picked for **spread across
lightness** rather than catalogue order — five near-identical heathers would
be five near-identical images.

Pairing is a table keyed by lightness band, not colour theory: a merchant can
read the file and predict what a new colour produces.

## 0.9.0

Design parameters: what a design becomes on each product.

### Added

- **A design panel on the Printful admin page.** Per product: what class it is,
  the technique that makes the design, where the design goes, base colour
  swatches with their hex, and sizes.
- **Design parameters stamped on every variant during sync**, read from
  `GET /products/variant/{id}` — public, no token needed. Colour and its hex,
  material with percentages, brand and model, techniques and placements.
- **`GET /admin/printful/design`** — a pure database read; the sync already
  paid for the catalog lookups.

### The three product classes

Derived from techniques and placements rather than a list of catalog ids, so
the eighth product a store adds is classified rather than misfiled:

| Class       | What it means                                                                             |
| ----------- | ----------------------------------------------------------------------------------------- |
| Apparel     | ink on fabric; base colour and material drive how the design reads                        |
| Embroidery  | **thread, not ink** — a cap supporting only EMBROIDERY must never be described as printed |
| Print media | paper and vinyl; physical size matters, base colour does not exist                        |

### Details that would otherwise mislead

- **A colour appears once**, though a tee reports it nine times — once per size.
- **A colour whose hex Printful never sent renders as absent, not black.** An
  invented hex is a claim about the garment.
- **A product no sync has enriched is omitted rather than shown empty.** "Never
  asked" and "nothing to show" are different states, and rendering them alike
  tells the owner something false about a product that is fine.
- **The catalog is read once per colour, not once per variant.** A tee with 84
  colours across 9 sizes costs 84 calls rather than 756; a 33-size colourless
  poster costs 1. Product-level facts are identical across variants, and the
  hex is identical across the sizes of a colour.

### Known limits

- **No print area geometry.** Pixel dimensions and DPI live in
  `/mockup-generator/printfiles/{id}` and `/templates/{id}`, both of which
  require a token and whose response schemas Printful does not publish. The
  panel is therefore qualitative — it says _where_ a design goes, not how large
  the printable region is. Tracked in #11.
- **A variant with no catalog variant id gets no design parameters.** Printful
  leaves `variant_id` null on manually-created sync variants and warehouse
  items. Such a variant imports and sells normally; only the design panel is
  quieter.

## 0.8.2

A dedicated Printful page in the admin, and a way out of a stuck sync.

### Added

- **A "Printful" section in the admin sidebar** gathering what previously had
  no home: sales figures, webhook health, sync history with live progress, and
  the stuck-sync recovery below. The clear button is offered on a client-side
  guess about the heartbeat and the server checks again — so a wrong guess
  costs a `409` and a "still alive" message, never a killed sync.
- **`GET /admin/printful/statistics`** — sales and profit from Printful's
  `/reports/statistics`. Unlike `/health` this one genuinely has to call
  Printful, so an outage answers `200` with an empty list rather than an error:
  the page fetches its panels independently and a throw here would blank the
  one screen an owner opens _because_ something is wrong.
- **`GET /admin/printful/history`** — recent sync runs, newest first (20 per
  page, `limit`/`offset`), with counters, progress and error message.
- **`GET /admin/printful/health`** — webhook delivery health: when the last
  event arrived, how many are `deferred` versus permanently `failed`, and
  whether a webhook is confirmed reaching the store. Answered entirely from
  local rows and plugin options — it makes **no** call to Printful, so the one
  page you check during a Printful outage still renders during one.
- **`POST /admin/printful/sync/clear`** — clear a sync stuck in `running`,
  closing the limit recorded in 0.4.0. Previously a crashed sync blocked the
  catalogue for up to `syncStaleMinutes` (default 60) with no way to intervene.

  Two guards, because the operation is destructive: the request must carry
  `{ "confirm": "clear-stuck-sync" }`, and the server independently verifies
  the heartbeat really is stale — a sync that is still checking in returns
  `409` and is left alone. The write is conditional on the heartbeat the
  request observed, so a sync that revives between the check and the write is
  not marked failed underneath a live process.

  A row cleared this way records `cleared_by_operator` plus how long the sync
  had been silent, so it is never confused with the `stale_running` marker the
  timeout reaper writes.

### Known limits

- **A sub-millisecond race remains in the clear path.** The heartbeat check and
  the write are two statements rather than one atomic `UPDATE ... WHERE`. To
  hit it, a sync would have to be silent for the full stale window and then
  revive in that exact instant. The loser is a `failed` row under a live sync,
  which the next claim reaps normally. Closing it fully means dropping to raw
  SQL, which this module does only for `pg_advisory_xact_lock`.
- **`registered` in the health response is evidence-based, not authoritative.**
  It requires both a configured secret and a delivered event, so a store with a
  secret but nothing received reads "configured, nothing received yet" — which
  is exactly the state a misconfigured webhook leaves behind.
- **History and health have no route-level integration tests** — unit tests on
  the extracted helpers plus service-level integration coverage, matching how
  `status` and `sync` are already tested.

## 0.8.1

Publishing moves to CI.

### Changed

- **Releases publish from a version tag**, not from a maintainer's machine.
  Pushing `vX.Y.Z` runs the full suite — format, both typechecks, unit and
  integration against a real Postgres, build — and only then publishes. The
  tarball therefore comes from a checkout that passed, rather than whatever
  happened to be on the publisher's disk.
- The workflow **refuses to publish** when the tag and `package.json` disagree,
  or when that version already exists on npm. Both were previously ways to put
  a wrong or duplicate version on the registry with no signal until afterwards.
- Published with **`--provenance`**, so npm records the repository, commit and
  workflow that built the package.

Requires an `NPM_TOKEN` repository secret. See the release section in the
README.

## 0.8.0

Catalog hygiene, easier installs, and storefront guidance for sold-out variants.

### Added

- **`onRemovedFromPrintful`** (`"unpublish"` \| `"ignore"`, default `"unpublish"`).
  After a **full** sync, products that still have a link row but no longer
  appear in the Printful store catalogue are set to `draft` and marked with
  `printful_removed` + `printful_stock_status: "unavailable"`. A later re-add
  and sync can republish them. Partial syncs (`limit`) never run this pass —
  that would treat the unfetched rest of the catalogue as deleted.
- **[Storefront availability guide](https://github.com/legenki/print2medusa/blob/main/docs/storefront-availability.md)** —
  how to read `printful_availability_status` so a sold-out size is not still
  orderable when `manage_inventory` is false.

### Changed

- **Peer dependencies are `^2.18.0`** (and `^4.2.0` for `@medusajs/ui`) so a
  host on 2.19+ can install without an exact-pin fight. DevDependencies stay
  pinned for reproducible CI builds of this package.

### Fixed

- Removal markers are cleared when a product is seen on Printful again during
  a normal update sync.

## 0.7.0

Printful now ships the method the customer paid for.

### Fixed

- **The selected shipping method reaches Printful.** Orders were created with no
  `shipping` override, so Printful chose its own method regardless of what the
  customer selected and paid for — the delivery speed sold and the cost incurred
  could both differ from what was quoted.

  0.3.0 attempted this and shipped dead code: it stamped fields onto the object
  returned by `calculatePrice`, which Medusa discards — it reads only
  `calculated_amount` and `is_calculated_price_tax_inclusive` from a calculated
  price. That attempt needed a type cast to compile and was removed rather than
  left looking functional.

  The method is now confirmed in `validateFulfillmentData`, which receives the
  whole cart and whose return value Medusa persists verbatim onto the shipping
  method and then onto the order.

- **Every Printful request has a deadline.** Node's `fetch` bounds headers and
  body at 300 seconds each and imposes no overall deadline, so a Printful that
  hung rather than failed could stall a request indefinitely — four times over,
  once per retry. Tolerable on a background sync; not on the confirmation call,
  which runs inside the customer's own request. Now 15 seconds per attempt.

### The rule that governs it

**A `shipping` override is sent only when Printful itself confirmed that method
for this cart.** A fallback price was never confirmed by Printful, so insisting
on that method risks an order Printful rejects — worse than letting Printful
choose. Confirmation failure is always soft: checkout proceeds exactly as before,
and the order is created with no override.

`shipping_method.data` records the outcome: `printful_shipping` and
`rate_source: "live"` on success, or `rate_source` naming the reason
(`printful_unreachable`, `method_unavailable`, `currency_mismatch`,
`no_printful_items`, `query_unavailable`) on failure. The order path is a pure
read of that record — no Printful call when the order is created.

A **stale cache entry never confirms**, and a failed re-fetch does not fall back
to one. A stale price is defensible; a stale method confirmation is not, because
the method may no longer be offered.

### Known limits

- **The price shown and the method confirmed can disagree.** The cart may have
  priced from a flat or stale-cache fallback while confirmation moments later
  succeeded live. The customer is then charged an amount that is not the live
  quote, for a method that is. Both halves are individually honest, and it needs
  a failure at pricing time followed by a success seconds later. Re-pricing on
  selection is a separate decision.
- **Selecting a method costs one Printful call on a cache miss.** Bounded — once
  per selection, not per cart refresh — and the common case is a fresh-cache hit,
  because pricing populated that exact key moments earlier.
- **Confirmation needs `dependencies: ["query"]`**, the same requirement live
  rates already have. Without it, confirmation soft-fails to no override.
- **A cart mixing shipping profiles is not narrowed.** Medusa hands the pricing
  path only the items under the option's profile but hands the confirmation path
  the whole cart, and the option's profile id is not among the arguments the
  provider receives. Both paths use the same unfiltered lines, so they agree with
  each other; the quote for a mixed cart simply includes non-Printful items.

## 0.6.0

Money is scaled by the currency instead of always by 100.

### Fixed

Most currencies have 100 minor units to the major unit — $12.34 stores as
`1234`. Zero-decimal currencies have none: ¥1500 is fifteen hundred yen, and
Medusa stores `1500`. The plugin multiplied by 100 regardless, so a store
selling in JPY, KRW, HUF, ISK, CLP or any of the other 38 zero-decimal
currencies got values a hundredfold wrong.

Five places crossed between major and minor units. All now consult the
currency, using Medusa's own `defaultCurrencies` table rather than a
hand-written list:

- **Order costs** stored on the Medusa order
- **Catalog prices** written during sync — this one had no compensating error
  anywhere, so a JPY store's product prices were simply wrong
- **The order page**, which divided by 100 unconditionally. This cancelled the
  cost error, which is why the order page looked correct while the stored data
  was not
- **Shipping rates** returned to Medusa from a Printful quote
- **Cart line values sent to Printful** when requesting a quote, which
  under-reported a JPY cart's value by 100× and affects both the rate Printful
  calculates and the customs value it declares

### Added

- **`printful_money_scale` on order metadata.** Orders stamped before 0.6.0
  carry no marker, and nothing in the data distinguishes a JPY order holding
  `150000` from a correct `150000` in a currency that has minor units. The
  order page reads the marker and keeps the old rule for unmarked orders, so
  they still display correctly.

### Upgrading

**Nothing migrates automatically, by design.** A store that has only ever sold
in USD, EUR or any other two-decimal currency has nothing wrong and needs to do
nothing.

If you have sold in a zero-decimal currency:

- **Order costs** correct themselves the next time a webhook re-reads the
  order, which restamps both the amounts and the marker.
- **Catalog prices** correct themselves on the next sync.
- Values written before this release stay as they are until then. A blind
  division by 100 was deliberately not shipped: it would corrupt anything a
  merchant had already corrected by hand, and there is no way to tell the two
  apart.

## 0.5.3

Order visibility and honest sync reporting, from a second external review.

### Fixed

- **The Printful panel appears as soon as the order is created.** The create
  path wrote only cost keys, but the order widget gates on
  `printful_order_id` — so the order existed in Printful, its costs were
  stored, and the merchant saw nothing until the first webhook arrived.
- **A sync with failures no longer reports success.** The old rule demanded
  zero creates _and_ zero updates before calling a run failed, so 100 failures
  beside one successful update showed a green sync. Such a run is now
  `partial`.
- **A fee Printful stops reporting is cleared.** Fee keys were merged per-key,
  so a shipping fee that dropped out of a later response kept its old value
  beside a fresh total. A refresh now clears the fee keys it did not write.
- **The create path takes the same advisory lock as webhooks.** Both do a
  read-modify-write of order metadata, and a webhook arriving between the link
  becoming resolvable and this write could have its newer `printful_status`
  clobbered back to the status captured at creation.

### Known limits

- **Zero-decimal currencies are wrong in more places than 0.5.0 recorded.**
  `parsePriceToMinorUnits` — which prices the **catalog** — carries the same
  unconditional ×100 as the cost converter, so a JPY Printful store gets
  product prices a hundredfold too large as well. **Fixed in 0.6.0.**

## 0.5.2

Closes the known limit 0.5.1 left open.

### Fixed

- **A variant whose link row failed to write is repaired on the next sync.**
  The update path only refreshed link rows it already found, and
  `diffVariantsForUpsert` matches on variant metadata rather than link rows —
  so a variant that lost its row looked already-synced and was never written
  again. It stayed permanently unlinked, and order creation resolves
  `sync_variant_id` through those rows, so a customer ordering it could fail to
  map. The sync now creates any missing link whose Medusa variant carries the
  matching `printful_sync_variant_id`.
- **Variant linking is resumable instead of best-effort.** A failure part-way
  through used to abandon every remaining variant for that product, and because
  the product's own link row already existed, the next sync took the update
  path and never went back for them. One unwritable row now costs only that
  row.

## 0.5.1

Two correctness fixes found by an external review of the released code, both
in the catalog sync.

### Fixed

- **A product you drafted by hand is no longer re-published by the next sync.**
  `resolvePublication` was written and unit-tested in 0.4.0 but **never
  called** — the sync force-set status from Printful stock alone. The plugin
  now marks the products it unpublishes for being sold out, and re-publishes
  only those, leaving a merchant's own draft alone. A product created while
  sold out is marked too, so it is republished when it comes back.
- **A product created but never linked is no longer stranded.** If the link
  write failed, the per-product error handler swallowed it and the sync step
  still succeeded — and compensation only runs when a step _fails_, so the
  orphan was never deleted. The next sync could not see it either, so it
  created a duplicate. The failing product is now cleaned up where the error is
  caught.
- **A return shipping option can now be used.** `validateOption` accepted
  `PRINTFUL_RETURN` and `canCalculate` excluded it from live rates on purpose,
  but `validateFulfillmentData` rejected it — so the option could be created
  and priced, never added to a cart.

### Docs

- The ROADMAP intro said live rates, stock and taxes "remain unwired" at
  version 0.5.0. Rewritten to say what is actually shipped, what is not, and
  why returns are held to 1.0.0.
- The README install snippet omitted `liveShippingRates`,
  `fallbackShippingRates` and `dependencies: ["query"]`. Without the last one
  every quote silently falls back to the flat rate.

## 0.5.0

What each order cost and what it earned, visible on the order page.

### Added

- **Printful costs on the Medusa order.** The cost breakdown and retail totals
  are stored in order metadata in minor units, taken from the order response
  Printful already returns — no extra API call.
- **Margin on the order page**, when the Printful currency matches the order's.
- **Costs refresh from webhooks**, so the figures reflect the shipping and fees
  Printful finalizes at fulfillment rather than the provisional ones.

### Known limits

- **No currency conversion.** When Printful bills in a different currency than
  the order, both totals are stored but the margin is withheld.
- **Zero-decimal currencies are stored 100× too large.** A ¥1500 order stores
  `printful_cost_total: 150000`, because JPY, KRW and the other ISO 4217
  exponent-0 currencies have no minor unit. The order page displays the correct
  figure — it divides by 100, cancelling the error — but any other reader of
  that metadata gets a hundredfold overstatement. **Fixed in 0.6.0**, which
  scales by the currency and stamps `printful_money_scale` so values written
  before it can still be read correctly.
- **The per-fee breakdown can drift from the total.** Fee keys are merged
  per-key, so a fee absent from a later Printful response keeps its previous
  value beside a fresh total. The order page shows only the two totals and the
  margin, which are always written together, and never the breakdown.
  **Fixed in 0.5.3.**
- **An unparseable fee is indistinguishable from a fee of zero** — both simply
  omit the key. An unparseable _total_ is handled properly: it suppresses the
  margin rather than fabricating one.
- **Returns are not implemented.** Printful API v1 has no endpoint for creating
  a return or generating a return label — only a `package_returned` webhook
  reporting one that already happened. `createReturnFulfillment` therefore
  remains a stub. Real returns need API v2 and are deferred to 1.0.0.
- **No tax provider.** `/tax/rates` exists in Printful API v1, but its request
  and response contract is undocumented, so `ITaxProvider` is deferred until
  the contract can be established against the live API.

## 0.4.0

The catalog sync runs in the background, one at a time, and Printful stock
decides whether a product is published.

### Added

- **Background sync.** `POST /admin/printful/sync` responds `202 {sync_id}`
  immediately instead of holding the request open for the whole catalog. The
  admin widget polls progress and disables **Sync Now** while a sync runs.
- **One sync at a time.** A second request gets `409` with the running sync's
  `started_at`; the scheduled job skips quietly. Enforced by a partial unique
  index on `status = 'running'` rather than a check-then-insert, so a
  double-click cannot start two syncs.
- **Stale claim recovery.** A sync whose process died is reclaimed after
  `syncStaleMinutes` (default 60) by the next sync attempt.
- **Stock-driven publication.** A product with no available variant is set to
  `draft` and republished on restock. Only products the plugin unpublished are
  republished — a draft you set by hand stays draft.
- **Discontinued marker.** `printful_discontinued` in product metadata, and
  `printful_availability_status` per variant. `onDiscontinued: "ignore"` turns
  the marker off (it does not turn off hiding).
- **Rollback of half-created products.** Products created but not yet linked are
  deleted if the sync fails, so a crash leaves nothing stranded.
- Options: `syncStaleMinutes`, `onDiscontinued`.

### Known limits

- **Recovery is lazy, not scheduled.** After a crash the sync log stays
  `running` and the widget shows a sync that is not alive. Nothing reclaims it
  until the next sync attempt, so with the default 60 minutes a crash shortly
  after the nightly job means the catalog is blocked until someone tries again.
  _(Addressed in Unreleased by `POST /admin/printful/sync/clear`, which lets an
  operator clear a stuck sync without waiting out the window.)_
- **No resume.** A reclaimed sync restarts from the beginning of the catalog
  rather than continuing where it stopped.
- **The compensation is unit-tested, not integration-tested.** Which products a
  failed sync may delete is covered by `tests/orphans.test.ts`, but the
  end-to-end rollback is not exercised against a live database:
  `createProductsWorkflow` transitively needs the Inventory module, remote
  links, sales-channel association and the event bus, and `@medusajs/product`'s
  initial migration branches on a live query result, which the plugin test
  harness cannot run.

## 0.3.0

Shipping is priced from Printful's live rates instead of by hand.

### Breaking

- **Fulfillment option ids are now Printful's own method ids.** `printful-standard`
  and `printful-return` are replaced by `STANDARD` and `PRINTFUL_RETURN`, because
  the old ids matched nothing Printful returns and could never price from a live
  quote.

  **A shipping option created against an old id will price at zero — free
  shipping — until you recreate it.** The plugin logs an error naming the option
  each time it happens, but nothing blocks checkout, because Medusa cannot
  complete a cart whose shipping price fails to resolve.

- **Live rates require `dependencies: ["query"]`** on the `@medusajs/medusa/fulfillment`
  module. See the README. Without it every quote falls back to the flat rate.

### Added

- Live shipping rates via `POST /shipping/rates`, behind the `liveShippingRates` option
- Rate caching through Medusa's caching module, with a stale tier that outranks the flat fallback — a day-old real quote beats a typed-in constant
- One Printful call serves every shipping option on a cart; the whole response is cached and each option is selected from it locally
- Australian state codes in `resolveStateCode` — Printful requires `state_code` for AU as well as US and CA, and quotes were going out without it
- `fallbackShippingRates`, `shippingRateCacheTtlSeconds`, and `shippingRateStaleSeconds` options

### Fixed

- `calculatePrice` never throws. Medusa blocks checkout when it does, so a Printful outage no longer prevents customers completing an order
- Rate and catalog-id strings are validated in full rather than through `parseFloat`/`parseInt`, which accepted `"-4.99"` as a negative price and turned catalog id `"40.12"` into variant `40` — a quote for a different product
- The rate cache key hashes a JSON array rather than a delimiter-joined string, so a `|` typed into an address field can no longer collide two different addresses onto one quote
- Configured rates are read as own properties and type-checked, so a shipping option named `toString` no longer returns a function as the price
- A malformed cache entry is treated as a miss instead of throwing before the API call, where it would have pinned every matching cart to the flat rate for the full stale window while Printful was healthy

### Known limits

- The shipping method the customer selected is not passed to Printful, which picks its own. Medusa does not carry provider data from price calculation onto the shipping method; closing this needs a different mechanism and its own release. **Fixed in 0.7.0**, by confirming the method in `validateFulfillmentData` instead.
- Return shipping options are never priced live — Printful quotes outbound shipping only.

## 0.2.0

Printful order state now flows back into Medusa, so customers see tracking and
store owners see failures without opening the Printful dashboard.

### Added

- **Webhook endpoint** `POST /hooks/printful/:token` for `package_shipped`, `order_failed`, `order_canceled`, and `package_returned`
- **Medusa fulfillment and shipment per parcel**, with tracking number and carrier URL. Printful splits orders across facilities, so each parcel gets its own fulfillment covering only its line items
- **`printful_webhook_event` log** — every inbound event stored with a derived `event_id` under a unique index, which is what absorbs Printful's redeliveries
- **Scheduled retry job** every 5 minutes for events that arrived before their order link existed, with exponential backoff to a 6-hour cap and a 20-attempt limit
- **Admin order widget** showing Printful status and per-parcel tracking; reshipments are marked distinctly
- **Webhook configuration route** `GET`/`POST /admin/printful/webhook`, warning that Printful replaces the whole config on save
- Integration tests against real Postgres covering redelivery absorption, the retry query's filter operators, and that a forged payload creates nothing

### Security

- The payload is a **trigger, not a source of truth**. Printful API v1 does not sign webhooks, so every decision comes from re-reading `GET /orders/{id}`
- Constant-time token comparison; a bad token returns `404`, never `401`
- The secret is redacted from `req.path` before Medusa's error handler can log it, and the body-parser limit is sized so real deliveries never trip a 413 that would bypass that redaction
- `canonicalize` is depth-limited, so a deeply nested payload cannot overflow the stack

### Fixed

- Per-order **transaction-scoped advisory lock**. The session-scoped variant leaked under Medusa's connection pooling — lock and unlock could land on different pooled connections, turning a rare duplicate into a permanent hang
- `isUniqueViolation` now recognizes the `MedusaError` that `dbErrorMapper` substitutes for a raw 23505, without which **every redelivered webhook returned 500**

## 0.1.1

### Fixed

- Re-sync now **upserts product variants** (price + new variants), not just core product fields
- Printful order creation is **insert-first** to prevent duplicate orders on concurrent `payment.captured` events
- Shipping `province` is mapped to the ISO `state_code` Printful requires for US/CA (avoids rejected orders)
- Placeholder order link is released if the Printful API call fails, so retries are not permanently blocked

## 0.1.0

### Added

- Printful client (API v1) with retry / rate-limit handling
- Plugin module with product/variant/order links and sync logs
- `printful-sync-products` workflow (Store Products → Medusa)
- `printful-create-order` workflow (Medusa order → Printful via `sync_variant_id`)
- Subscribers: `payment.captured` (primary), optional `order.placed`
- Fulfillment provider `printful-fulfillment`
- Admin routes `POST /admin/printful/sync`, `GET /admin/printful/status`
- Admin widget “Sync Now” on product list
- Optional scheduled daily sync job
- Unit tests for client and mappers
