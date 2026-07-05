import { Decimal } from "decimal.js";

import type { EvalContext, PredicateFn } from "./types.js";
import { UnsupportedOperatorError } from "./types.js";

/**
 * Node port of `manifold.alarm_engine.predicates` (Python). All 14 operators, ported
 * constant-for-constant against the source read line-by-line:
 *
 *   EQ, NEQ, GT, GTE, LT, LTE, CONTAINS, STARTS_WITH, MATCHES, IN_LIST, IS_NULL, IS_NOT_NULL,
 *   SYNC_FAILED, CONSENT_EXPIRING_WITHIN_DAYS
 *
 * CONTAINS/STARTS_WITH/MATCHES are case-sensitive (plain JS string ops, no case-folding, matching
 * Python's default `str` semantics). MATCHES = Python `re.search(pattern, str(actual))`, no flags,
 * invalid pattern -> false.
 *
 * Python-`re` vs JS-`RegExp` semantic notes (MATCHES operator, documented not "fixed" -- this is
 * an exact-constant port, and regex dialect differences are user-condition-data-dependent, not a
 * porting bug):
 *   - `new RegExp(pattern).test(str)` (no flags) is the correct JS equivalent of `re.search`
 *     (unanchored substring search) -- NOT `re.match`/`re.fullmatch`, which anchor at the start.
 *   - Python `\A`/`\Z` (start/end-of-string anchors) have no JS equivalent escape: JS silently
 *     parses `\A`/`\Z` as the literal characters "A"/"Z", changing the pattern's meaning instead
 *     of erroring. A condition ported verbatim from a Python-authored regex using `\A`/`\Z` will
 *     silently behave differently in Node, not throw.
 *   - Python `(?P<name>...)` named groups must be rewritten as JS `(?<name>...)` -- the Python
 *     syntax is a JS `SyntaxError` (caught here and treated as invalid -> `false`, same fallback
 *     Python takes for its own `re.error`).
 *   - JS `$` (no `m` flag) matches only absolute end-of-string; Python `$` (no `re.MULTILINE`)
 *     additionally matches immediately before a trailing `\n`. A pattern relying on that Python
 *     quirk matches one fewer case in Node.
 *   - Both engines support `(?=...)`/`(?!...)` lookahead; JS lookbehind `(?<=...)`/`(?<!...)` is
 *     supported by the V8 versions this repo targets, so no divergence there.
 */

function toDecimal(value: unknown): Decimal | null {
  if (value instanceof Decimal) return value;
  if (typeof value === "boolean" || value === null || value === undefined) return null;
  try {
    return new Decimal(String(value));
  } catch {
    return null;
  }
}

function coercePair(actual: unknown, expected: unknown): [unknown, unknown] {
  if (actual instanceof Decimal || expected instanceof Decimal) {
    const left = toDecimal(actual);
    const right = toDecimal(expected);
    if (left === null || right === null) return [actual, expected];
    return [left, right];
  }
  return [actual, expected];
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (left instanceof Decimal || right instanceof Decimal) {
    if (left instanceof Decimal && right instanceof Decimal) return left.equals(right);
    return false;
  }
  return left === right;
}

/** Returns -1/0/1, or `null` if the pair is not comparable (mirrors Python's `TypeError` catch). */
function genericCompare(left: unknown, right: unknown): number | null {
  if (left instanceof Decimal && right instanceof Decimal) {
    return left.comparedTo(right);
  }
  if (typeof left === "number" && typeof right === "number") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === "string" && typeof right === "string") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() < right.getTime() ? -1 : left.getTime() > right.getTime() ? 1 : 0;
  }
  return null;
}

function compare(actual: unknown, expected: unknown, op: (cmp: number) => boolean): boolean {
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  const [left, right] = coercePair(actual, expected);
  const cmp = genericCompare(left, right);
  if (cmp === null) return false;
  return op(cmp);
}

function eq(actual: unknown, expected: unknown): boolean {
  const [left, right] = coercePair(actual, expected);
  return valuesEqual(left, right);
}

function neq(actual: unknown, expected: unknown): boolean {
  return !eq(actual, expected);
}

function contains(actual: unknown, expected: unknown): boolean {
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  return String(actual).includes(String(expected));
}

function startsWith(actual: unknown, expected: unknown): boolean {
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  return String(actual).startsWith(String(expected));
}

function matches(actual: unknown, expected: unknown): boolean {
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  try {
    return new RegExp(String(expected)).test(String(actual));
  } catch {
    return false;
  }
}

function looseIncludes(actual: unknown, item: unknown): boolean {
  if (actual instanceof Decimal || item instanceof Decimal) {
    const left = toDecimal(actual);
    const right = toDecimal(item);
    if (left !== null && right !== null) return left.equals(right);
    return false;
  }
  return actual === item;
}

function inList(actual: unknown, expected: unknown): boolean {
  if (expected === null || expected === undefined) return false;
  if (typeof expected === "string") return actual === expected;
  if (Array.isArray(expected)) return expected.some((item) => looseIncludes(actual, item));
  return false;
}

function isNull(actual: unknown): boolean {
  return actual === null || actual === undefined;
}

function isNotNull(actual: unknown): boolean {
  return !isNull(actual);
}

function syncFailed(actual: unknown, _expected: unknown, context: EvalContext): boolean {
  const status =
    actual !== null && actual !== undefined ? actual : resolveField("sync_run.status", context);
  return status === "failed";
}

function toIntLike(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return /^[+-]?\d+$/.test(trimmed) ? parseInt(trimmed, 10) : null;
  }
  return null;
}

function consentExpiringWithinDays(
  actual: unknown,
  expected: unknown,
  context: EvalContext,
): boolean {
  let consentExpiresAt: unknown =
    actual !== null && actual !== undefined
      ? actual
      : resolveField("provider_connection.consent_expires_at", context);
  if (
    consentExpiresAt === null ||
    consentExpiresAt === undefined ||
    expected === null ||
    expected === undefined
  ) {
    return false;
  }
  if (typeof consentExpiresAt === "string") {
    const parsed = new Date(consentExpiresAt);
    if (Number.isNaN(parsed.getTime())) return false;
    consentExpiresAt = parsed;
  }
  if (!(consentExpiresAt instanceof Date) || Number.isNaN(consentExpiresAt.getTime())) {
    return false;
  }
  const days = toIntLike(expected);
  if (days === null) return false;
  const now = Date.now();
  return consentExpiresAt.getTime() <= now + days * 24 * 60 * 60 * 1000;
}

const PREDICATES: Record<string, PredicateFn> = {
  EQ: (a, e) => eq(a, e),
  NEQ: (a, e) => neq(a, e),
  GT: (a, e) => compare(a, e, (cmp) => cmp > 0),
  GTE: (a, e) => compare(a, e, (cmp) => cmp >= 0),
  LT: (a, e) => compare(a, e, (cmp) => cmp < 0),
  LTE: (a, e) => compare(a, e, (cmp) => cmp <= 0),
  CONTAINS: (a, e) => contains(a, e),
  STARTS_WITH: (a, e) => startsWith(a, e),
  MATCHES: (a, e) => matches(a, e),
  IN_LIST: (a, e) => inList(a, e),
  IS_NULL: (a) => isNull(a),
  IS_NOT_NULL: (a) => isNotNull(a),
  SYNC_FAILED: (a, e, ctx) => syncFailed(a, e, ctx),
  CONSENT_EXPIRING_WITHIN_DAYS: (a, e, ctx) => consentExpiringWithinDays(a, e, ctx),
};

const OPERATOR_SYMBOLS: Record<string, string> = {
  EQ: "=",
  NEQ: "!=",
  GT: ">",
  GTE: ">=",
  LT: "<",
  LTE: "<=",
  CONTAINS: "contains",
  STARTS_WITH: "starts_with",
  MATCHES: "matches",
  IN_LIST: "in",
  IS_NULL: "is null",
  IS_NOT_NULL: "is not null",
  SYNC_FAILED: "sync_failed",
  CONSENT_EXPIRING_WITHIN_DAYS: "consent_expires_within_days",
};

const CURRENCY_SYMBOLS: Record<string, string> = { GBP: "£", EUR: "€", USD: "$" };

export function evaluatePredicate(
  op: string,
  actual: unknown,
  expected: unknown,
  context: EvalContext,
): boolean {
  const predicate = PREDICATES[op];
  if (predicate === undefined) {
    throw new UnsupportedOperatorError(op);
  }
  return predicate(actual, expected, context);
}

export function operatorSymbol(op: string): string {
  return OPERATOR_SYMBOLS[op] ?? op;
}

/** Dot-path resolution through the plain-object context tree. Missing field -> `null` (never throws). */
export function resolveField(field: string | null | undefined, context: EvalContext): unknown {
  if (!field) return null;
  let current: unknown = context;
  for (const part of field.split(".")) {
    if (!isPlainObject(current) || !Object.hasOwn(current, part)) return null;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !(value instanceof Date) &&
    !(value instanceof Decimal) &&
    !Array.isArray(value)
  );
}

function currencyForField(field: string | null | undefined, context: EvalContext): string | null {
  if (!field) return null;
  const lastDot = field.lastIndexOf(".");
  if (lastDot < 0) return null;
  const prefix = field.slice(0, lastDot);
  const currency = resolveField(`${prefix}.currency`, context);
  return currency !== null && currency !== undefined ? String(currency) : null;
}

function formatDecimal(value: Decimal, currency: string | null): string {
  const quantized = value.toFixed(2, Decimal.ROUND_HALF_EVEN);
  const prefix = currency ? (CURRENCY_SYMBOLS[currency] ?? "") : "";
  if (prefix) return `${prefix}${quantized}`;
  if (currency) return `${quantized} ${currency}`;
  return quantized;
}

export function formatFieldValue(
  field: string | null | undefined,
  value: unknown,
  context: EvalContext,
): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Decimal) return formatDecimal(value, currencyForField(field, context));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatFieldValue(field, item, context)).join(", ")}]`;
  }
  return String(value);
}

export function formatTargetValue(
  field: string | null | undefined,
  value: unknown,
  context: EvalContext,
): string {
  return formatFieldValue(field, value, context);
}
