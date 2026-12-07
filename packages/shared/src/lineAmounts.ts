/**
 * The money arithmetic of one order item, used by the API and the admin screens so they can never disagree.
 *
 *   Base Value       = Qty x Unit Rate
 *   GST Amount       = Base Value x GST % / 100   (rounded half-up to paise, on EACH row)
 *   Total Net Amount = Base Value + GST Amount
 *
 * Everything is worked out in whole paise (BigInt), never in floating point. There is no default GST rate: without a GST % there is no GST amount.
 */

type Typed = string | number | null | undefined;

/** "1234.5" -> 123450 (hundredths). Null for anything that is not a non-negative number with at most two decimals. */
export function toHundredths(v: Typed): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v ?? "").trim());
  return m ? BigInt(m[1]) * BigInt(100) + BigInt((m[2] ?? "").padEnd(2, "0") || "0") : null;
}

/** Paise back to rupees as a number (exact for every amount the database columns can hold). */
export const paiseToRupees = (paise: bigint): number => Number(`${paise / BigInt(100)}.${String(paise % BigInt(100)).padStart(2, "0")}`);

export interface LineAmounts {
  /** All in paise; null when the inputs needed for it are missing or invalid. */
  base: bigint | null;
  gst: bigint | null;
  net: bigint | null;
}

/** GST of a base amount (paise) at a percentage, rounded half-up to paise. */
export function gstOnPaise(base: bigint, gstPercent: Typed): bigint | null {
  const pct = toHundredths(gstPercent);
  if (pct === null || pct > BigInt(10000)) return null;
  return (base * pct + BigInt(5000)) / BigInt(10000);
}

export function lineAmounts(quantity: Typed, unitRate: Typed, gstPercent: Typed): LineAmounts {
  const qtyText = String(quantity ?? "").trim();
  const rate = toHundredths(unitRate);
  const base = /^\d+$/.test(qtyText) && rate !== null ? BigInt(qtyText) * rate : null;
  const gst = base === null ? null : gstOnPaise(base, gstPercent);
  return { base, gst, net: base === null || gst === null ? null : base + gst };
}
