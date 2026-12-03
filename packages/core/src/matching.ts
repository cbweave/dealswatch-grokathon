/**
 * Deterministic evaluation of a product against a WatchlistSpec. Grok Bot decides what the
 * customer means; this code checks facts, so a product can never be shown as a match while
 * failing a hard requirement.
 */
import { attrDef, categoryDef } from "./categories.ts";
import { bestOffer } from "./repo.ts";
import type { CandidateStatus, CheckResult, Constraint, Product, SpecValue, WatchlistSpec } from "./types.ts";

export type Evaluation = {
  product_id: string;
  status: Exclude<CandidateStatus, "dismissed">;
  fit_score: number;
  price_cents: number | null;
  checks: CheckResult[];
  failed: string[];
};

function asNumber(v: SpecValue | undefined): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

function describe(c: Constraint): string {
  if (c.label) return c.label;
  const v = Array.isArray(c.value) ? c.value.join(", ") : String(c.value);
  return `${c.attr} ${c.op} ${v}`;
}

export function checkConstraint(product: Product, c: Constraint): { pass: boolean | null; actual: SpecValue | null } {
  const actual = product.specs[c.attr];
  if (actual === undefined || actual === null) return { pass: null, actual: null };
  const def = attrDef(product.category, c.attr);
  const ordered = def?.type === "enum" && def.ordered && def.options;
  const rank = (v: SpecValue) => (ordered ? def!.options!.findIndex((o) => o.toLowerCase() === String(v).toLowerCase()) : -1);
  const eq = (a: SpecValue, b: SpecValue) =>
    typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;
  switch (c.op) {
    case "<=":
    case ">=":
    case "<":
    case ">": {
      let a = asNumber(actual);
      let b = asNumber(c.value);
      if (ordered && (a == null || b == null)) {
        a = rank(actual);
        b = rank(c.value);
        if (a < 0 || b < 0) return { pass: null, actual };
      }
      if (a == null || b == null) return { pass: null, actual };
      const pass = c.op === "<=" ? a <= b : c.op === ">=" ? a >= b : c.op === "<" ? a < b : a > b;
      return { pass, actual };
    }
    case "=":
      return { pass: eq(actual, c.value), actual };
    case "!=":
      return { pass: !eq(actual, c.value), actual };
    case "in": {
      const opts = Array.isArray(c.value) ? c.value : [String(c.value)];
      return { pass: opts.some((o) => eq(actual, o)), actual };
    }
    case "includes": {
      const want = Array.isArray(c.value) ? c.value : [String(c.value)];
      const have = Array.isArray(actual) ? actual : [String(actual)];
      const lower = have.map((h) => h.toLowerCase());
      const textHit = (w: string) =>
        lower.some((h) => h === w.toLowerCase() || h.includes(w.toLowerCase()));
      return { pass: want.every(textHit), actual };
    }
  }
}

export function evaluateProduct(product: Product, spec: WatchlistSpec): Evaluation {
  const checks: CheckResult[] = [];
  const failed: string[] = [];
  if (spec.category && spec.category !== product.category) {
    checks.push({
      attr: "category",
      label: `Category: ${categoryDef(spec.category)?.label ?? spec.category}`,
      kind: "must",
      pass: false,
      actual: product.category,
      detail: `Product is in ${product.category}`,
    });
    failed.push("category");
  }
  for (const c of spec.must) {
    const { pass, actual } = checkConstraint(product, c);
    const label = describe(c);
    checks.push({
      attr: c.attr,
      label,
      kind: "must",
      pass,
      actual,
      detail: pass === null ? "Spec not known for this product" : pass ? "Meets requirement" : "Does not meet requirement",
    });
    if (pass !== true) failed.push(label);
  }
  for (const kw of spec.keywords ?? []) {
    const pass = product.name.toLowerCase().includes(kw.toLowerCase());
    checks.push({ attr: "name", label: `Name contains "${kw}"`, kind: "must", pass, actual: product.name, detail: "" });
    if (!pass) failed.push(`keyword ${kw}`);
  }
  let preferHits = 0;
  for (const c of spec.prefer) {
    const { pass, actual } = checkConstraint(product, c);
    if (pass) preferHits++;
    checks.push({
      attr: c.attr,
      label: describe(c),
      kind: "prefer",
      pass,
      actual,
      detail: pass === null ? "Unknown" : pass ? "Preferred" : "Not preferred",
    });
  }
  const offer = bestOffer(product.id);
  const price = offer?.current_price_cents ?? null;
  let status: Evaluation["status"];
  if (failed.length) status = "rejected";
  else if (spec.budget_cents == null || (price != null && price <= spec.budget_cents)) status = "match";
  else if (price == null || price <= spec.budget_cents * (1 + Math.max(0, spec.stretch_pct))) status = "over_budget";
  else status = "rejected";
  if (spec.budget_cents != null) {
    const pass = price != null && price <= spec.budget_cents;
    checks.push({
      attr: "price",
      label: `Price at or under $${(spec.budget_cents / 100).toFixed(0)}`,
      kind: "budget",
      pass: price == null ? null : pass,
      actual: price,
      detail:
        price == null
          ? "No current price"
          : pass
            ? "Within budget"
            : status === "over_budget"
              ? `${Math.round((price / spec.budget_cents - 1) * 100)}% over budget. Tracking in case of a sale`
              : "Too far over budget",
    });
    if (status === "rejected" && !failed.length) failed.push("price far over budget");
  }
  const preferScore = spec.prefer.length ? preferHits / spec.prefer.length : 1;
  const priceScore =
    spec.budget_cents == null || price == null ? 0.5 : Math.max(0, Math.min(1, 1.2 - price / spec.budget_cents));
  const fit = status === "rejected" ? 0 : Math.round((0.6 * preferScore + 0.4 * priceScore) * 100) / 100;
  return { product_id: product.id, status, fit_score: fit, price_cents: price, checks, failed };
}

const OPS = new Set(["<=", ">=", "<", ">", "=", "!=", "in", "includes"]);

/** Validate a spec against the category schema. Returns problems (empty means valid). */
export function validateSpec(spec: WatchlistSpec): string[] {
  const problems: string[] = [];
  const cat = categoryDef(spec.category);
  if (!cat) problems.push(`Unknown category "${spec.category}". Use list_categories.`);
  if (!spec.summary) problems.push("summary is required");
  if (!Array.isArray(spec.must)) problems.push("must must be an array");
  if (!Array.isArray(spec.prefer)) problems.push("prefer must be an array");
  if (spec.budget_cents != null && (!Number.isInteger(spec.budget_cents) || spec.budget_cents <= 0))
    problems.push("budget_cents must be a positive integer or null");
  if (typeof spec.stretch_pct !== "number" || spec.stretch_pct < 0 || spec.stretch_pct > 1)
    problems.push("stretch_pct must be between 0 and 1");
  for (const c of [...(spec.must ?? []), ...(spec.prefer ?? [])]) {
    if (!OPS.has(c.op)) problems.push(`Unsupported operator ${c.op}`);
    if (cat && cat.key !== "other" && !cat.attributes.some((a) => a.key === c.attr))
      problems.push(`Attribute "${c.attr}" is not defined for ${cat.key}. Known: ${cat.attributes.map((a) => a.key).join(", ")}`);
    const def = cat?.attributes.find((a) => a.key === c.attr);
    if (!def) continue;
    const values = Array.isArray(c.value) ? c.value : [c.value];
    const isNum = (v: unknown) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v)));
    const ordering = ["<=", ">=", "<", ">"].includes(c.op);
    if (def.type === "number" && (!values.every(isNum) || (ordering && Array.isArray(c.value))))
      problems.push(`${c.attr} is a number${def.unit ? ` in ${def.unit}` : ""}; got ${JSON.stringify(c.value)}`);
    if (def.type === "boolean" && (typeof c.value !== "boolean" || !["=", "!="].includes(c.op)))
      problems.push(`${c.attr} is true/false and takes "=" or "!="`);
    if (def.type === "enum" && def.options) {
      const bad = values.filter((v) => !def.options!.some((o) => o.toLowerCase() === String(v).toLowerCase()));
      if (bad.length) problems.push(`${c.attr} must be one of: ${def.options.join(", ")} (got ${bad.join(", ")})`);
      if (ordering && !def.ordered) problems.push(`${c.attr} is unordered; use "=", "!=" or "in"`);
    }
    if (def.type === "tags" && !["includes", "in", "="].includes(c.op)) problems.push(`${c.attr} is a list; use "includes"`);
  }
  return problems;
}
