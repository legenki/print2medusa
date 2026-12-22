# @legenki/print2medusa

[![npm version](https://img.shields.io/npm/v/@legenki/print2medusa.svg)](https://www.npmjs.com/package/@legenki/print2medusa)
[![npm downloads](https://img.shields.io/npm/dm/@legenki/print2medusa.svg)](https://www.npmjs.com/package/@legenki/print2medusa)
[![license](https://img.shields.io/npm/l/@legenki/print2medusa.svg)](https://github.com/legenki/print2medusa/blob/main/LICENSE)

Printful → Medusa v2 plugin: **sync Store Products**, **auto-create Printful orders** on payment capture, and a **Fulfillment Provider** for admin shipping options.

Published on npm as [`@legenki/print2medusa`](https://www.npmjs.com/package/@legenki/print2medusa). MIT licensed.

## Requirements

- Node.js **20.19+ or 22.12+**, the same as Medusa 2.18–2.21. Medusa 2.22
  and later need **22.22+**. **Node 26**, the current LTS, is recommended; CI
  runs on 26 and 22. Node 20 is past end of life.
- Medusa **≥ 2.18.0** (peer dependency `^2.18.0`, tested against 2.22.7).
  Run **2.22.7 or later** if you can: earlier releases ship dependencies with
  known advisories, among them a critical IP-spoofing bug in `proxy-addr`
  that affects any store behind a trusted proxy. The plugin has no runtime
  dependencies of its own; these come with Medusa.
- Printful store on the **Manual order / API** platform with a private token
  carrying the `orders`, `sync_products` and `webhooks` scopes. `webhooks` is
  needed only to register the webhook from the admin.

## Install

```bash
npm install @legenki/print2medusa
```

Or add it to a Medusa app the plugin-native way:

```bash
npx medusa plugin:add @legenki/print2medusa
```

Register the plugin and fulfillment provider in `medusa-config.ts`:

```ts
plugins: [
  {
    resolve: "@legenki/print2medusa",
    options: {
      apiToken: process.env.PRINTFUL_API_TOKEN,
      storeId: process.env.PRINTFUL_STORE_ID, // required for account-level tokens
      // autoSubmitOrders: true,
      // createOnOrderPlaced: false,
      // allowPartialOrders: false,
      // markupPercent: 30,
      // defaultCurrency: "USD",
      // webhookSecret: process.env.PRINTFUL_WEBHOOK_SECRET, // see Webhooks
    },
  },
],
modules: [
  {
    resolve: "@medusajs/medusa/fulfillment",
    // Required for live rates: the provider resolves each cart line to its
    // Printful catalog variant through `query`. Without this every quote
    // silently falls back to the flat rate above.
    dependencies: ["query"],
    options: {
      providers: [
        {
          resolve: "@medusajs/medusa/fulfillment-manual",
          id: "manual",
        },
        {
          resolve: "@legenki/print2medusa/providers/printful-fulfillment",
          id: "printful",
          // The provider gets only these options, never the plugin's above,
          // so the token is repeated and live rates are configured here.
          options: {
            apiToken: process.env.PRINTFUL_API_TOKEN,
            storeId: process.env.PRINTFUL_STORE_ID,
            // Live shipping rates. `fallbackShippingRates` is required when
            // this is on — it is what a cart prices at if Printful is
            // unreachable.
            liveShippingRates: true,
            fallbackShippingRates: { STANDARD: 7 },
          },
        },
      ],
    },
  },
],
```

Then migrate:

```bash
npx medusa db:migrate
```

See `examples/basic-store/` for a fuller snippet.

## What it does

| Feature              | How                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------- |
| Product sync         | Admin **Sync Now** or `POST /admin/printful/sync` → runs in the background, one at a time |
| Multi-currency       | Prices in extra currencies at the ECB daily rate (`additionalCurrencies`)                 |
| Stock awareness      | Variants Printful reports as unavailable unpublish the product; restock republishes it    |
| Removal handling     | A full sync drafts products that vanished from Printful; a re-add republishes them        |
| Shipping fidelity    | The method the customer paid for is confirmed with Printful and sent on the order         |
| Order economics      | Printful's cost and your margin on the Admin order page                                   |
| Links                | `printful_product_link` / `printful_variant_link` (+ metadata IDs)                        |
| Orders               | On `payment.captured` → creates Printful order with **`sync_variant_id`**                 |
| Fulfillment provider | Select Printful shipping option in Admin locations                                        |
| Status               | `GET /admin/printful/status` + product list widget                                        |
| Admin page           | **Printful** in the sidebar: sales, sync history, webhook health, stuck-sync recovery     |
| Design parameters    | Per product: class, technique, where the design goes, base colours with hex               |
| Mockup prompts       | Paste-ready prompts per product and colour, in three shapes for the three product classes |
| Merch bundles        | One Medusa product that expands into several Printful items when the order is placed      |
| Shipment tracking    | Printful webhooks → Medusa fulfillment + shipment per parcel, with tracking               |
| Order visibility     | Printful status and per-parcel tracking on the Admin order page — or why it is not there  |

### Idempotency

- Re-sync updates existing products via link tables (no duplicates) and **upserts variants** — price and assortment changes in Printful reach Medusa; manually-added Medusa variants are left untouched.
- Concurrent / re-fired payment events will not create a second Printful order: the order is **claimed insert-first** via a unique index on `printful_order_link.medusa_order_id` before the Printful API is called.
- `POST /orders` is **never retried by the client**. A create whose outcome is unknown (timeout, 5xx) is settled by looking the order up by `external_id` instead. A claim younger than ten minutes is left to the create that owns it, so `order.placed` and `payment.captured` arriving together cannot race. Claims still unresolved after that are settled by the `printful-retry-orders` job every 15 minutes — an order canceled in Medusa in the meantime is never sent.
- **A paid order that fails to reach Printful is retried, not dropped.** Whatever the cause — a database error before the claim, an address Printful rejects, items with no Printful variant while `allowPartialOrders` is off — the attempt leaves a claim marked `failed` with the reason, and `printful-retry-orders` tries again: after 10 minutes, doubling to at most every 2 hours, and never giving up. Each retry first looks the order up by `external_id`, so it cannot create a second one. The order page shows the reason until it succeeds; fix it there (the address, say) and the next retry sends the order.
- A parcel whose Medusa fulfillment was created but never marked shipped is **completed on the next webhook or retry**. Canceling a parcel's fulfillment in Medusa does **not** cancel the Printful order; only an order-level fulfillment does.
- A **bundle line is fulfilled only when every member has shipped**, counted across parcels.
- Shipping `province` is normalized to the 2-letter `state_code` Printful expects for US/CA.
- Printful redelivers webhooks by design. Each event is stored under a **derived `event_id`** carrying a unique index, so a redelivery is absorbed rather than producing a second fulfillment. Delivery metadata (`retries`, `store`) is excluded from that id — otherwise the same event would hash differently on each attempt.
- Events for one order are **serialized with a transaction-scoped advisory lock**, so two events cannot both pass the "shipment not yet recorded" check and each create a fulfillment for one parcel.

## Webhooks

Printful notifies the store of fulfillment progress (`package_shipped`,
`order_failed`, `order_canceled`, `package_returned`) at:

```
POST /hooks/printful/<webhookSecret>
```

Set the secret as a plugin option, then register the endpoint with Printful:

```ts
options: {
  apiToken: process.env.PRINTFUL_API_TOKEN,
  webhookSecret: process.env.PRINTFUL_WEBHOOK_SECRET, // long, random
  webhookBaseUrl: "https://your-store.com", // public address of this Medusa server
}
```

Generate it as hex — `openssl rand -hex 32` — so it is URL-safe as it stands.
Other alphabets work too (the registered URL is percent-encoded), but a hex
secret is one you can paste into a URL by hand without surprises. The module
refuses to start with a secret shorter than 32 characters, but length is all
it can check.

```bash
curl -X POST https://your-store.com/admin/printful/webhook \
  -H 'content-type: application/json' \
  -d '{"base_url":"https://your-store.com"}'
```

`base_url` must be an `https://` origin, optionally with a path prefix, and
without a query string, fragment or credentials. `http://` is accepted only for
`localhost`, because the secret would otherwise cross the network in
cleartext.

**Set `webhookBaseUrl`.** The registered URL contains the secret, so whoever
chooses its host receives the secret and every later delivery. With the option
set, the webhook is only ever registered at that address: `base_url` can be
left out, and any other value is ignored. The rules above apply to it too, and
Medusa refuses to start if it breaks one. Without the option, the address comes
from the request, and the admin widget sends the address the admin is open at.

**Changing the registration needs the `store:update` permission** in a store
running Medusa's RBAC module; other admins get `403`. Without that module every
admin is equal to Medusa, so any of them can change it, and `webhookBaseUrl` is
what keeps the address fixed.

The payload is treated as a **trigger, not a source of truth**: the endpoint
stores the event, answers `200`, and the workflow re-reads
`GET /orders/{id}` from Printful for the authoritative state.

**No customer data is kept from a webhook.** Printful sends the whole order,
recipient included; the event row keeps only its type, the Printful order and
shipment ids, and the delivery envelope (`created`, `retries`, `store`).
Events stored by earlier releases are reduced the same way by a migration, so
run `npx medusa db:migrate` after upgrading. Settled events (`processed`,
`ignored`) are deleted after **30 days** by the daily
`printful-prune-webhook-events` job; the newest 200 are always kept, so the
admin page's webhook health still shows the last delivery in a quiet store.

**An event that cannot be applied yet is kept, not dropped.** A webhook can
arrive before `payment.captured` has linked its order, and an apply can fail
on a Printful or database error. Such an event is stored as `deferred` and the
`printful-retry-webhook-events` job retries it every 5 minutes, backing off
from 5 minutes doubling to 6 hours. After 20 attempts it is marked `failed`
and shows up in the admin page's webhook health.

### The secret is in the URL path

Printful API v1's webhook configuration accepts only `url`, `types` and
`params` — there is no custom-header support — so the shared secret has to
travel as a path segment. That has consequences worth planning around.

**Treat the secret as rotatable, and expect it in access logs.** Any reverse
proxy, load balancer, or CDN in front of Medusa logs request paths by default,
and that is entirely outside this plugin's control. Anyone who can read those
logs can forge webhook deliveries.

Mitigations, in rough order of value:

- **Scope it.** The secret only authenticates Printful's callback. It grants no
  API access, and because payloads are re-verified against Printful's API, a
  forged delivery cannot invent a shipment — at worst it triggers a redundant
  re-read.
- **Strip it at the proxy.** If your proxy supports rewriting logged paths, mask
  the segment after `/hooks/printful/`.
- **Rotate it** on any suspected log exposure, and on staff offboarding.

### Rotating the secret

1. Change `webhookSecret` to a new random value and restart Medusa.
2. Re-register with Printful so it stops calling the old URL:
   ```bash
   curl -X POST https://your-store.com/admin/printful/webhook \
     -H 'content-type: application/json' \
     -d '{"base_url":"https://your-store.com"}'
   ```

Printful keeps **one webhook configuration per store**, so step 2 replaces the
previous URL outright — the old secret stops being accepted as soon as Medusa
restarts. Deliveries in flight during the swap are retried by Printful, and
duplicate events are absorbed by the stored `event_id`, so rotation is safe to
perform in production.

`GET /admin/printful/webhook` shows the registered URL with the secret masked,
so the admin UI can confirm the configuration without re-exposing the token.

### Request logging

Errors raised by this route (`404` bad token, `400` malformed payload, `500`
storage failure) are logged with the secret replaced by `[redacted]`, since
Medusa's error handler logs the request path verbatim.

One gap remains and cannot be closed from plugin code: errors thrown by
Medusa's **global body parser** — an oversized body or malformed JSON — reach
the error handler without running any route-scoped middleware, so those log
lines contain the real path. The endpoint's body limit is therefore raised to
**1 MB**, well above the largest realistic delivery (a 50-line-item
`package_shipped` measures ~262 KB; the framework default of 100 KB is in fact
exceeded by roughly a 25-item order), so genuine Printful traffic does not
reach that path. This is another reason to treat the secret as rotatable.

## Live shipping rates

Printful quotes shipping for the destination and cart contents instead of you
setting a flat price by hand.

```ts
modules: [
  {
    resolve: "@medusajs/medusa/fulfillment",
    // Required. The provider reads Printful variant ids from variant metadata
    // through Query, and Medusa only bridges modules a provider declares.
    dependencies: ["query"],
    options: {
      providers: [
        {
          resolve: "@legenki/print2medusa/providers/printful-fulfillment",
          id: "printful",
          options: {
            apiToken: process.env.PRINTFUL_API_TOKEN,
            liveShippingRates: true,
            fallbackShippingRates: { STANDARD: 5 }, // Medusa amount, main units ($5.00)
            // shippingRateCacheTtlSeconds: 600,
            // shippingRateStaleSeconds: 86400,
          },
        },
      ],
    },
  },
],
```

**These options belong to the provider, not the plugin.** Medusa hands a
fulfillment provider only the `options` of its own entry, so
`liveShippingRates` set on the plugin is never seen: the provider reports that
it cannot calculate prices, and every Printful shipping option stays flat.

**`dependencies: ["query"]` is not optional.** Without it the provider cannot
resolve Printful variant ids, and every quote quietly falls back to the flat
rate. Medusa resolves an undeclared dependency to `undefined` rather than
failing, so the plugin logs an error at startup instead.

**Rates are Medusa amounts, in the currency's main unit** — the same unit as
every Medusa v2 price: `5` is $5.00, `800` is ¥800. Before 0.10.0 the plugin
documented minor units here (`500` for $5) and returned live quotes the same
way, which Medusa charged a hundredfold.

**Give `fallbackShippingRates` an entry for every method you offer.** A method
with no entry prices at **zero** rather than blocking checkout: Medusa cannot
complete a cart whose shipping price fails to resolve, so an underpriced
delivery is the lesser harm. The plugin logs an error each time it happens.

### What happens when Printful is unreachable

Checkout still completes. Prices fall back in this order:

1. A cached quote inside `shippingRateCacheTtlSeconds` (default 600)
2. A cached quote past that but within `shippingRateStaleSeconds` (default 86400)
3. The flat rate from `fallbackShippingRates`

A day-old real quote beats a constant someone typed once, which is why the stale
tier outranks the flat rate. One Printful call serves every shipping option on a
cart — the whole response is cached, and each option is picked from it locally.

The first two tiers need Medusa's
[Caching Module](https://docs.medusajs.com/resources/infrastructure-modules/caching).
Medusa 2.24 and later registers it by default; on earlier versions, add it to
`medusa-config.ts`. Without it every quote is a Printful call, and an outage
goes straight to the flat rate.

### Limits worth knowing

- **A method override is sent only when Printful confirmed it live** at selection
  (`rate_source: "live"`). Fallback pricing still lets checkout complete; the
  order then lets Printful pick the method. See the 0.7.0 changelog.
- **Return options are never priced live.** Printful quotes outbound shipping
  only, so a return shipping option must be given a flat admin price.
- **Rates are quoted in the cart's currency** by asking Printful to convert. If
  a quote comes back in another currency it is discarded rather than converted.

## Catalog sync

`POST /admin/printful/sync` returns `202 {sync_id}` right away and the sync runs
in the background, so a large catalog no longer holds the request open. The
widget polls progress while it runs.

**One sync at a time.** A second request gets `409` with the running sync's
`started_at`, and the nightly job (`printful-sync-products`, daily at 03:00
server time) skips quietly rather than piling on. This is
enforced by a partial unique index in Postgres, not by a check-then-insert, so
double-clicking **Sync Now** cannot start two.

**A killed process is recovered lazily.** If Medusa dies mid-sync, the log row
stays `running` and the widget keeps showing a sync that is no longer alive.
Nothing sweeps on a timer: the next sync attempt — manual, or the nightly job —
reclaims any claim whose heartbeat is older than `syncStaleMinutes` (default 60)
and proceeds. Products created but not yet linked are deleted on rollback, so a
crash leaves no half-imported products behind.

**A sync that fails is marked failed at once.** If any step throws, the
workflow rolls back and the log row is set to `failed` with
`workflow_failed`, freeing the claim immediately rather than after
`syncStaleMinutes`.

**New products are put on sale where Medusa can sell them.** Each created
product joins `salesChannelIds` (default: the store's default sales channel)
and gets `shippingProfileId` (default: the store's `default` shipping profile).
Without a channel the Store API never lists a product; without a profile a cart
offers it no shipping option. Both apply on creation only, so channels or
profiles you change afterwards are kept. If neither an option nor a store
default exists, the sync logs a warning and imports the product anyway.

**A product you delete in Medusa is re-imported.** Its stale links are dropped
on the next sync and the Printful product is created afresh.

### Prices in more than one currency

Printful reports a retail price in the store's currency only. A Medusa region
in any other currency then has no price for the product, and a storefront shows
it at zero. Set `additionalCurrencies` to one entry per region currency:

```ts
options: {
  apiToken: process.env.PRINTFUL_API_TOKEN,
  additionalCurrencies: ["eur"],
  // convertedPriceRounding: "charm", // $25 → €22.35 → €22.99 (default)
}
```

Each sync converts the marked-up store price at the European Central Bank's
daily reference rate (free, no key) and writes it beside the original. With
the default `"charm"` rounding a converted price goes up to the next .99 and
never below the exact conversion. If the rates cannot be fetched, existing
variants keep the prices they have — a set missing a currency would leave the
product free in that region — and new products get the store currency only
until the next sync.

Variants are titled by their options (`Heather Slate / L`), and each carries
its own mockup in `metadata.printful_preview_url` for a storefront to show when
that colour is picked.

### Stock

A product whose variants Printful all reports as unavailable is set to `draft`,
and republished when it comes back. The plugin only republishes what it
unpublished itself — a product you set to draft by hand stays draft. Variants
carry `printful_availability_status` in metadata, and discontinued products get
`printful_discontinued` unless `onDiscontinued: "ignore"`.

**Sold-out sizes are still orderable in Medusa cart APIs** (`manage_inventory`
is false for POD). Hide or disable them in your storefront by reading
`printful_availability_status` — see
[the storefront availability guide](https://github.com/legenki/print2medusa/blob/main/docs/storefront-availability.md).

### Products removed from Printful

After a **full** sync, linked products that no longer appear in the Printful
store list are unpublished by default (`onRemovedFromPrintful: "unpublish"`).
Use `"ignore"` to leave publication alone. The plugin never deletes products.
Partial syncs with `limit` skip this pass.

## Order economics

Printful returns what it charged along with the created order, so the plugin
stores it on the Medusa order rather than making a second API call. The order
page shows the Printful cost, the retail total, and the margin between them.
The figures are refreshed whenever a webhook re-reads the order, because
Printful finalizes shipping and fees at fulfillment.

Amounts are stored in minor units under `printful_cost_*`, `printful_retail_*`
and `printful_margin` in order metadata, scaled by the currency's own subunit —
$12.34 stores as `1234`, ¥1500 stores as `1500`. `printful_money_scale` records
which rule produced them; orders written before 0.6.0 carry no marker and were
scaled by 100 whatever their currency.

**Margin is only shown when both figures are in the same currency.** If
Printful bills in USD while the order is in EUR, both totals are stored and the
margin is withheld — converting would need an exchange rate this plugin does
not have, and a margin built on a guessed rate is worse than none.

The order page deliberately shows only the two totals and the margin, not the
per-fee breakdown. Those three are always written together from one response,
so they cannot disagree; the individual `printful_cost_*` fee keys are refreshed
per-key and a fee absent from a later response keeps its previous value, so a
breakdown need not sum to the total.

## The Printful admin page

A **Printful** section in the sidebar, gathering what the widgets could not:

- **Sales** — paid orders and profit from Printful's own reporting
- **Webhooks** — when the last event arrived, how many are waiting or failed
- **Recent syncs** — status, counters, and live progress while one runs
- **Stuck sync recovery** — see below

Two of these behave differently on purpose. **Webhook health never calls
Printful**: a panel whose job is reporting whether Printful reaches you must
still render when Printful is down, so it answers from local rows. **Sales does
call Printful**, because the figures do not exist locally — and an outage
answers with an empty panel rather than blanking the page.

### When a sync gets stuck

If Medusa dies mid-sync, the run stays `running` and nothing else can start
until it is reclaimed — up to `syncStaleMinutes`, one hour by default. The page
notices and offers to clear it.

Clearing is deliberately awkward, because it is destructive. The request must
carry a typed confirmation, and the **server** re-checks the heartbeat: if the
sync is actually alive, it refuses and tells you so. A wrong guess costs a
message, never a killed sync.

A run cleared by a person is recorded as `cleared_by_operator` with how long it
had been silent, so it is never confused with one the timeout reaped.

## Design parameters

Each synced variant carries what the design becomes on that product, read from
Printful's public catalog during sync. The admin page shows it per product.

Products fall into three classes, derived from their techniques and placements
rather than a hardcoded list — so a product you add later is classified rather
than misfiled:

| Class           | What it means for a design                                                                  |
| --------------- | ------------------------------------------------------------------------------------------- |
| **Apparel**     | Ink on fabric. Base colour and material drive how the design reads.                         |
| **Embroidery**  | **Thread, not ink.** A cap supporting only `EMBROIDERY` must never be described as printed. |
| **Print media** | Paper and vinyl. Physical size matters; there is no base colour.                            |

The class matters more than it looks. A dad hat and a t-shirt are both "apparel"
in a catalogue sense, but a design on one is stitched and on the other is
printed — and its placement is `embroidery_front` rather than `front`, so
anything filtering for front-and-back drops it silently.

Parameters live in variant metadata under `printful_design`, and the panel is
built from them without calling Printful.

**What it does not show:** print area dimensions and DPI. Those need an
authenticated endpoint whose response schema Printful does not publish, so the
panel says _where_ a design goes rather than how large the printable region is.

## Mockup prompts

The **Mockup prompts** panel turns design parameters into prompts you paste into
an image model. Pick a style, say what the artwork is, copy one per product.

**The plugin writes prompts and stops there.** Generation happens wherever you
paste them — which is why no API keys, rate limits or image storage live in this
repo. Printful's own mockup generator is a different tool: it renders a product
on a plain background, right for a catalogue thumbnail and wrong for an
editorial mockup.

Prompts come in three shapes because the products differ in kind:

- **Apparel** — a model wearing it, the fabric named, styled with a companion
  garment chosen by how light the base colour is
- **Embroidery** — thread, never ink, and framed head-and-shoulders rather than
  full-length. The dad hat supports `EMBROIDERY` only; a prompt calling it
  printed would describe something Printful cannot make
- **Print media** — an object on a wall. No model, no fabric, no base colour

Colour is the axis the variations run along, and colours are picked for spread
across lightness rather than catalogue order — five near-identical heathers
would produce five near-identical images.

**Nothing is invented.** A clause is dropped rather than defaulted when Printful
did not report the fact: the cap has no material in the catalog, so its prompt
says nothing about fabric.

## Merch bundles

A bundle is an ordinary Medusa product — its own page, price and images — whose
variant records which member variants it contains:

```jsonc
// on the bundle variant's metadata
{
  "printful_bundle_members": [
    { "variant_id": "variant_01J...", "quantity": 1 },
    { "variant_id": "variant_01K...", "quantity": 2 },
  ],
}
```

Printful has no notion of a bundle; it fulfils individual items. So when the
order is placed the bundle line is **replaced by its members**, with each
member's quantity multiplied by how many bundles were bought. Two bundles each
holding two stickers order four stickers.

Composition is read from the **bundle variant** when the Printful order is
created, never from the order line. Line item metadata is whatever the
storefront sent, so a member list there would let a customer choose what
Printful prints. An edit to a bundle therefore reaches orders that are paid
but not yet sent to Printful. Member quantities must be whole numbers and are
capped at 100.

**A bundle is stricter about stock than a plain product.** A product is drafted
only when every variant is gone, since any remaining variant is still sellable.
A bundle promises to ship all of it, so one sold-out member takes it off sale —
and puts it back when the member returns. Only a full sync reconciles bundles:
under a `limit` most members go unrefreshed, and stale metadata would draft
bundles on last week's stock.

The **Bundles** panel on the Printful admin page lists each bundle, its members,
and which member is unavailable when one is.

## Admin usage

1. Create products in Printful (Store Products).
2. Open Medusa Admin → Products list → **Printful → Sync Now**.
3. Configure a location shipping option using the **Printful** fulfillment provider.
4. Place a test order and capture payment → Printful receives the order.

## Local plugin development

Develop the plugin on Node **26**, which releases are built with. The Medusa
2.22 dev dependencies need at least **22.22**. Either way use **npm 11** —
`packageManager` pins 11.17.0; the npm 10 that Node 22 ships rejects the
lockfile in `npm ci`. Stores using the plugin can still run older Node with
older Medusa.

```bash
npm install
npm run build
npm run dev          # watch + yalc publish
npm test             # unit only — no database needed
npm run typecheck
```

The integration suite runs against a real Postgres, so it is a separate
command rather than part of `npm test`:

```bash
createdb print2medusa_test
DATABASE_URL=postgres://localhost:5432/print2medusa_test npm run test:integration
```

`npm run test:all` runs both. The integration tests cover what unit tests
cannot: that the sync claim is atomic under concurrent inserts, and that a
redelivered webhook produces one row rather than two — both of which depend on
real unique-index behaviour.

### Releasing

Publishing runs from CI on a version tag, so the tarball is always built from
a checkout that passed the full suite rather than from a maintainer's laptop:

```bash
npm version 1.2.3 --no-git-tag-version   # edit CHANGELOG first
git commit -am "release: 1.2.3"
git tag -a v1.2.3 -m "1.2.3"
git push origin main --follow-tags
```

A tag whose run fails publishes nothing. Fix forward with the next patch
version rather than moving the tag, as 0.11.3 did for 0.11.2.

The workflow refuses to publish if the tag and `package.json` disagree, or if
that version is already on npm. It publishes with `--provenance`, so npm
records which repository and workflow built the package.

It authenticates with **npm trusted publishing**, so no npm token is stored
in the repository. On npmjs.com the package needs a trusted publisher:
**Settings → Trusted Publisher → GitHub Actions**, organization or user
`legenki`, repository `print2medusa`, workflow `publish.yml`, no environment.
Once a release has gone out that way, set **Publishing access** to "Require
two-factor authentication and disallow tokens" and delete any `NPM_TOKEN`
secret, so a leaked token cannot publish.

In a host Medusa app:

```bash
npx medusa plugin:add @legenki/print2medusa
```

## Roadmap

See [ROADMAP.md](https://github.com/legenki/print2medusa/blob/main/ROADMAP.md)
for what each release shipped, what is still unwired, and the path to `1.0.0`
(stable API and Printful v2 migration).

## Architecture notes

- **Printful is source of truth** for products; Medusa holds a copy + links.
- Printful API **v1** (`https://api.printful.com`).
- Catalog sync runs as a Medusa **workflow** in the background: the route
  claims the run, answers `202` and returns. See [Catalog sync](#catalog-sync).
- Webhooks carry their secret in the URL path because Printful v1 supports no
  custom headers — see [Webhooks](#webhooks).
- Multi-store polish and Printful API v2: see [ROADMAP.md](https://github.com/legenki/print2medusa/blob/main/ROADMAP.md).

## Options

Plugin options go in the `plugins` entry. The fulfillment provider is
configured separately, in its own entry under the fulfillment module, and sees
only the options given there.

| Option                   | Description                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `apiToken`               | Printful private token (required)                                                  |
| `storeId`                | `X-PF-Store-Id` for account-level tokens                                           |
| `timeoutMs`              | Per-request deadline for Printful calls in ms (default 15000)                      |
| `autoSubmitOrders`       | Confirm orders for fulfillment (default true)                                      |
| `createOnOrderPlaced`    | Also create Printful order on `order.placed`, once the order is fully captured     |
| `allowPartialOrders`     | Allow orders that mix Printful + non-Printful items                                |
| `markupPercent`          | Markup on retail prices during sync                                                |
| `defaultCurrency`        | Fallback currency code                                                             |
| `webhookSecret`          | Shared secret for the Printful webhook path (see [Webhooks](#webhooks))            |
| `webhookBaseUrl`         | The only address the webhook may be registered at (see [Webhooks](#webhooks))      |
| `syncStaleMinutes`       | Minutes before a running sync is presumed dead and reclaimed (default 60)          |
| `onDiscontinued`         | `"flag"` (default) marks discontinued products, `"ignore"` omits the marker        |
| `onRemovedFromPrintful`  | `"unpublish"` (default) drafts products gone from Printful, `"ignore"` leaves them |
| `additionalCurrencies`   | Extra currencies to price in, e.g. `["eur"]`, converted at the ECB daily rate      |
| `convertedPriceRounding` | `"charm"` (default, up to .99), `"whole"` or `"exact"` for converted prices        |
| `salesChannelIds`        | Sales channels new products join (default: the store's default sales channel)      |
| `shippingProfileId`      | Shipping profile new products get (default: the store's `default` profile)         |

Fulfillment provider options:

| Option                        | Description                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `apiToken`                    | Printful private token (required, same as the plugin's)                           |
| `storeId`                     | `X-PF-Store-Id` for account-level tokens                                          |
| `timeoutMs`                   | Per-request deadline for Printful calls in ms (default 15000)                     |
| `liveShippingRates`           | Quote shipping from Printful at checkout (see [Live rates](#live-shipping-rates)) |
| `fallbackShippingRates`       | Flat rate per method, in main units, when no live quote is available              |
| `shippingRateCacheTtlSeconds` | How long a quote counts as fresh (default 600)                                    |
| `shippingRateStaleSeconds`    | How long a quote is kept as a fallback (default 86400)                            |

## License

MIT © Andy Legenki
