export type SpecValue = number | string | boolean | string[];

export type ConstraintOp = "<=" | ">=" | "<" | ">" | "=" | "!=" | "in" | "includes";

/** One requirement about a product attribute. Attributes come from the category schema. */
export type Constraint = {
  attr: string;
  op: ConstraintOp;
  value: SpecValue;
  /** Human wording, e.g. "under 60 g". */
  label?: string;
};

/** Structured version of a customer's purchasing intention. */
export type WatchlistSpec = {
  category: string;
  /** One-sentence restatement of what the customer wants. */
  summary: string;
  /** Hard requirements. A product failing any of these never matches. */
  must: Constraint[];
  /** Flexible preferences. They raise the fit score but never exclude. */
  prefer: Constraint[];
  /** Target total price. Null means "best value", no budget. */
  budget_cents: number | null;
  /**
   * How far above budget a product may be and still be tracked as "over budget"
   * because a sale could bring it into range. 0.35 means up to 35% over.
   */
  stretch_pct: number;
  /** Optional reference product for "an alternative to X" or "comparable to X". */
  reference_product_id?: string | null;
  /** Free-text keywords that must appear in the name (rarely needed). */
  keywords?: string[];
};

export type CheckResult = {
  attr: string;
  label: string;
  kind: "must" | "prefer" | "budget";
  pass: boolean | null;
  actual: SpecValue | null;
  detail: string;
};

export type CandidateStatus = "match" | "over_budget" | "rejected" | "dismissed";

export type Product = {
  id: string;
  identity_key: string;
  family_key: string | null;
  name: string;
  brand: string | null;
  model: string | null;
  variant: string | null;
  category: string;
  specs: Record<string, SpecValue>;
  description: string | null;
  image_url: string | null;
  released_on: string | null;
  source: string;
  is_sandbox: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type Listing = {
  id: string;
  product_id: string;
  retailer_id: string;
  retailer_name: string;
  retailer_sandbox: boolean;
  external_id: string;
  condition: "new" | "refurbished" | "used" | "open-box";
  url: string | null;
  currency: string;
  current_price_cents: number | null;
  list_price_cents: number | null;
  in_stock: boolean | null;
  last_checked_at: string | null;
  last_changed_at: string | null;
  active: boolean;
};

export type EventType =
  | "request.submitted"
  | "watchlist.requirements_changed"
  | "price.changed"
  | "stock.changed"
  | "product.discovered";

export type Workflow = "onboarding" | "market";

export type EventStatus = "pending" | "dispatched" | "running" | "completed" | "failed";

export type BusinessEvent = {
  id: string;
  type: EventType;
  workflow: Workflow;
  payload: Record<string, unknown>;
  source: string;
  status: EventStatus;
  attempts: number;
  executor: string | null;
  summary: string | null;
  error: string | null;
  created_at: string;
  dispatched_at: string | null;
  started_at: string | null;
  completed_at: string | null;
};

export type UserPrefs = {
  inApp: boolean;
  /** Minimum drop (fraction) worth a "price drop" notification when no target is set. */
  minDropPct: number;
  /** Notify about forecast-based "sale likely soon" opportunities. */
  predictions: boolean;
  /** Maximum notifications per day. */
  dailyCap: number;
};

export const DEFAULT_PREFS: UserPrefs = { inApp: true, minDropPct: 0.1, predictions: true, dailyCap: 10 };

export type NotificationKind =
  | "target_reached"
  | "price_drop"
  | "historical_low"
  | "new_match"
  | "better_alternative"
  | "back_in_stock"
  | "sale_predicted";
