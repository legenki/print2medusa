import type { ConvertedPriceRounding } from "./fx"

export type PrintfulPluginOptions = {
  apiToken: string
  storeId?: string
  /** When true, confirm Printful draft orders for fulfillment immediately */
  autoSubmitOrders?: boolean
  /** Also listen to order.placed (for capture-on-place flows) */
  createOnOrderPlaced?: boolean
  /** Skip non-Printful line items instead of failing the whole order */
  allowPartialOrders?: boolean
  /** Default currency for mapped prices when missing (lowercase ISO) */
  defaultCurrency?: string
  /** Markup percent applied to Printful retail prices on sync */
  markupPercent?: number
  /**
   * Currencies to price every variant in besides the Printful store's own,
   * e.g. `["eur"]`. Converted on each sync at the European Central Bank's
   * daily reference rate. A Medusa region in a currency with no price shows
   * the product at zero, so add one entry per region currency.
   *
   * If the rates cannot be fetched, a sync leaves existing prices untouched.
   */
  additionalCurrencies?: string[]
  /**
   * How converted prices are rounded. Default `"charm"`: up to the next .99
   * (€22.35 → €22.99), never below the exact conversion. `"whole"` rounds up
   * to a whole unit; `"exact"` keeps the conversion to the cent.
   */
  convertedPriceRounding?: ConvertedPriceRounding
  webhookSecret?: string
  /**
   * Public address of this store, e.g. "https://api.your-store.com". When set,
   * the webhook is only ever registered here, whatever the request names.
   */
  webhookBaseUrl?: string
  /** Enable live shipping rates. Requires fallbackShippingRates. */
  liveShippingRates?: boolean
  /**
   * Flat rate per method id, as a Medusa amount in the main unit (5 is $5.00,
   * 800 is ¥800). Required when live rates are on.
   */
  fallbackShippingRates?: Record<string, number>
  /** How long a quote counts as fresh. Default 600. */
  shippingRateCacheTtlSeconds?: number
  /** How long a quote is retained for emergency use. Default 86400. */
  shippingRateStaleSeconds?: number
  /** Minutes before a running sync claim is presumed abandoned. Default 60. */
  syncStaleMinutes?: number
  /** What to do with variants Printful reports as discontinued. Default "flag". */
  onDiscontinued?: "flag" | "ignore"
  /**
   * What to do when a linked product no longer appears in the Printful store
   * catalogue after a **full** sync. Default `"unpublish"`.
   *
   * - `unpublish` — set to draft and mark so a later re-add can republish
   * - `ignore` — leave Medusa publication alone
   *
   * Never deletes products. Skipped when the sync runs with `limit` (partial).
   */
  onRemovedFromPrintful?: "unpublish" | "ignore"
  /**
   * Sales channels newly imported products are added to. Default: the store's
   * default sales channel. Without one, the Store API never lists a product.
   * Applied on creation only — channels a merchant changes later are kept.
   */
  salesChannelIds?: string[]
  /**
   * Shipping profile newly imported products are assigned. Default: the
   * store's `default` shipping profile. Without one, a cart offers the product
   * no shipping option. Applied on creation only.
   */
  shippingProfileId?: string
  /**
   * Per-attempt deadline for every Printful request, in ms. Default 15000.
   *
   * Node's fetch imposes no overall deadline, so a Printful that hangs rather
   * than refuses would stall the caller for as long as it takes — multiplied
   * by the retry count. That is survivable on a background sync and not on
   * `validateFulfillmentData`, which runs inside the customer's own "add
   * shipping method" request.
   *
   * Raise it only if a slow endpoint is genuinely expected to take longer;
   * lowering it below a few seconds will start cancelling healthy calls.
   */
  timeoutMs?: number
}

export type PrintfulApiResponse<T> = {
  code: number
  result: T
  error?: {
    reason?: string
    message?: string
  }
  paging?: {
    total: number
    offset: number
    limit: number
  }
}

export type PrintfulSyncProductSummary = {
  id: number
  external_id: string | null
  name: string
  variants: number
  synced: number
  thumbnail_url?: string | null
  is_ignored?: boolean
}

export type PrintfulSyncFile = {
  id?: number
  type?: string
  url?: string
  preview_url?: string
  thumbnail_url?: string
}

export type PrintfulSyncVariant = {
  id: number
  external_id?: string | null
  sync_product_id: number
  name: string
  synced?: boolean
  variant_id?: number | null
  retail_price?: string | null
  currency?: string
  sku?: string | null
  product?: {
    variant_id?: number
    product_id?: number
    image?: string
    name?: string
  }
  files?: PrintfulSyncFile[]
  size?: string | null
  color?: string | null
  availability_status?: string
}

export type PrintfulSyncProductDetail = {
  sync_product: PrintfulSyncProductSummary & {
    id: number
  }
  sync_variants: PrintfulSyncVariant[]
}

export type PrintfulRecipient = {
  name: string
  address1: string
  address2?: string
  city: string
  state_code?: string
  country_code: string
  zip: string
  phone?: string
  email?: string
}

export type PrintfulOrderItemInput = {
  sync_variant_id: number
  quantity: number
  retail_price?: string
  name?: string
  external_id?: string
}

export type PrintfulCreateOrderInput = {
  external_id?: string
  shipping?: string
  recipient: PrintfulRecipient
  items: PrintfulOrderItemInput[]
  confirm?: boolean
}

/**
 * What Printful bills the merchant. Values are JSON numbers (major units,
 * e.g. 12.34), except `digitization`, which Printful types as a string.
 */
export type PrintfulCosts = {
  currency?: string
  subtotal?: number
  discount?: number
  shipping?: number
  digitization?: string | number
  additional_fee?: number
  fulfillment_fee?: number
  retail_delivery_fee?: number
  tax?: number
  vat?: number
  total?: number
}

/** What the merchant charges the customer, as Printful understands it. */
export type PrintfulRetailCosts = {
  currency?: string
  subtotal?: number
  discount?: number
  shipping?: number
  tax?: number
  vat?: number
  total?: number
}

export type PrintfulOrder = {
  id: number
  external_id?: string | null
  status: string
  shipping?: string
  created?: number
  updated?: number
  costs?: PrintfulCosts
  retail_costs?: PrintfulRetailCosts
  recipient?: PrintfulRecipient
  items?: Array<{
    /** Printful line item id, referenced by OrderShipmentItem.item_id. */
    id: number
    /** Line item id from the external system — we set the Medusa line item id. */
    external_id?: string
    variant_id?: number
    sync_variant_id?: number
    quantity: number
    name?: string
  }>
  shipments?: Array<{
    id: number
    carrier?: string
    service?: string
    tracking_number?: string
    tracking_url?: string
    ship_date?: string
    /** True when Printful re-shipped a parcel; must not be double-counted. */
    reshipment?: boolean
    /** Per-parcel item breakdown. Absent on older/partial payloads. */
    items?: Array<{
      item_id: number
      quantity: number
      picked?: number
      printed?: number
    }>
  }>
}

export type ListSyncProductsParams = {
  offset?: number
  limit?: number
  status?: string
}

export type PrintfulWebhookConfig = {
  url: string | null
  types: string[]
  params?: Record<string, unknown>
}

/** One shipping method returned by POST /shipping/rates. */
export type ShippingInfo = {
  id: string
  name: string
  /** Decimal string, e.g. "4.99" — never parse this as a float for money. */
  rate: string
  currency: string
  minDeliveryDays?: number
  maxDeliveryDays?: number
  minDeliveryDate?: string
  maxDeliveryDate?: string
}

/** One item in a shipping rate request. */
export type ShippingRateItem = {
  /** Printful Catalog variant id. */
  variant_id: number
  quantity: number
  /** Item retail value; helps Printful compute duties. */
  value?: string
}

export type ShippingRatesRequest = {
  recipient: {
    address1?: string
    address2?: string
    city?: string
    state_code?: string
    country_code: string
    zip?: string
    phone?: string
  }
  items: ShippingRateItem[]
  /** Printful converts the quote into this currency when set. */
  currency?: string
  locale?: string
}

/**
 * A cached rate response. Stored with the STALE ttl, not the freshness ttl —
 * freshness is decided from `cached_at`, so an expired-but-retained quote can
 * still serve as a fallback.
 */
export type CachedQuote = {
  rates: ShippingInfo[]
  currency: string
  cached_at: number
}

/** Where a returned price came from. Recorded on the shipping method. */
export type RateSource =
  | "live"
  | "fresh_cache"
  | "stale_cache"
  | "flat_fallback"
  | "misconfigured_zero"

/** Why a live quote was not used. */
export type FallbackReason =
  | "printful_unreachable"
  | "method_unavailable"
  | "currency_mismatch"
  | "incomplete_address"
  | "no_printful_items"
  | "query_unavailable"
  | "misconfigured_zero"

/**
 * Printful's per-variant availability. Confirmed against the v1 OpenAPI spec —
 * underscores, not hyphens.
 */
export type PrintfulAvailabilityStatus =
  "active" | "discontinued" | "out_of_stock" | "temporary_out_of_stock"

/** What a product's stock state means for its Medusa publication. */
export type StockPlan = {
  /** The status the product should have, subject to the marker rules. */
  status: "published" | "draft"
  /** True when every variant is unavailable. */
  allUnavailable: boolean
  /** True when any variant reports `discontinued`. */
  hasDiscontinued: boolean
  /** Availability per Printful sync variant id, for variant metadata. */
  variantAvailability: Record<string, string>
}

/**
 * A figure from Printful's statistics report, with its change against the
 * preceding period of the same length.
 */
export type PrintfulStatValue = {
  value?: number
  /** Fraction, not percent: 0.12 is a 12% increase. */
  relative_difference?: number
}

/** One row of the sales-and-costs time series. */
export type PrintfulSalesRow = {
  /** `Y-m-d`, `Y-m`, or the literal "Total" on the first row. */
  date?: string
  order_count?: number
  [key: string]: unknown
}

/**
 * Statistics for one Printful store.
 *
 * Only the fields the admin page renders are named. Printful returns more —
 * per-product and per-variant breakdowns — and they are deliberately left
 * untyped rather than guessed at from an OpenAPI spec whose nested schemas
 * are thin.
 */
export type PrintfulStoreStatistics = {
  store_id?: number
  /** Printful's own currency for the report, not necessarily the store's. */
  currency?: string
  sales_and_costs_summary?: PrintfulSalesRow[]
  profit?: PrintfulStatValue
  total_paid_orders?: PrintfulStatValue
  /** In seconds. */
  average_fulfillment_time?: PrintfulStatValue
}

export type PrintfulStatisticsParams = {
  /** `Y-m-d`. Required by Printful. */
  dateFrom: string
  dateTo: string
  /** Comma-separated report ids, e.g. "profit,total_paid_orders". */
  reportTypes: string
  currency?: string
}

/** One material and how much of the garment it is, as Printful reports it. */
export type PrintfulMaterial = {
  name?: string
  percentage?: number
}

/**
 * A print technique. `DTG` is direct-to-garment ink, `EMBROIDERY` is thread,
 * `DTFILM` is a transfer film, `DIGITAL` is paper and vinyl.
 *
 * The distinction is not cosmetic: a cap that only supports `EMBROIDERY`
 * cannot be described as printed, and a mockup of it should show stitching.
 */
export type PrintfulTechnique = {
  key?: string
  display_name?: string
  is_default?: boolean
}

/** A place a design can go — `front`, `back`, `embroidery_front`, `default`. */
export type PrintfulPlacement = {
  id?: string
  type?: string
  title?: string
  additional_price?: string | null
}

/**
 * A catalog variant with the product it belongs to.
 *
 * From `GET /products/variant/{id}`, which is public — no token needed. Worth
 * preferring over `GET /products/{id}`: the techniques it lists are the ones
 * that apply to **this variant**, which is narrower and more accurate than the
 * product's full set. Variant 4025 reports `DTG` alone where product 71 reports
 * `DTG, EMBROIDERY, DTFILM`.
 */
export type PrintfulCatalogVariant = {
  variant: {
    id?: number
    product_id?: number
    name?: string
    size?: string
    color?: string
    /** Hex, e.g. `#008db5`. The strongest prompt parameter after the artwork. */
    color_code?: string
    color_code2?: string
    image?: string
    material?: PrintfulMaterial[]
    availability_status?: string
  }
  product: {
    id?: number
    title?: string
    type_name?: string
    brand?: string
    model?: string
    description?: string
    /** Physical sizes, present on print media and absent on apparel. */
    dimensions?: Record<string, string> | null
    techniques?: PrintfulTechnique[]
    files?: PrintfulPlacement[]
  }
}
