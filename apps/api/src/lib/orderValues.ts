import { Prisma } from "@prisma/client";
import { lineAmounts, paiseToRupees } from "@recd/shared";

/**
 * Item values of an order. "Order"."itemValue" is the first row's value, "OrderLineItem"."value" each additional row's, and "Order"."value" the
 * Total Base Value. The total is only ever recalculated for an order that records a value for EVERY item: an older order (or any order with a row
 * lacking a value) keeps its recorded "value" untouched, so existing financial data is never overwritten.
 */

type Amount = Prisma.Decimal | number | null | undefined;

/** The value of one item row: quantity x unit rate when a rate is given (a caller's own figure is then ignored), otherwise the value as sent. */
export function rowValue(quantity: number, unitRate: number | undefined, value: number | undefined): number | undefined {
  const { base } = lineAmounts(quantity, unitRate, undefined);
  return base === null ? value : paiseToRupees(base);
}

/** The sum of the item values, or null when any of them is missing. */
export function totalBaseValue(values: Amount[]): Prisma.Decimal | null {
  let total = new Prisma.Decimal(0);
  for (const v of values) {
    if (v === null || v === undefined) return null;
    total = total.plus(v);
  }
  return total;
}

/**
 * The current item values of an order, read inside a transaction with the order row locked, so two simultaneous add / remove requests cannot
 * each compute a total without the other's change.
 */
export async function lockedItemValues(tx: Prisma.TransactionClient, orderId: string) {
  await tx.$executeRaw`SELECT 1 FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { itemValue: true, lineItems: { select: { id: true, value: true } } } });
  const itemValue = order?.itemValue ?? null;
  const lineItems = order?.lineItems ?? [];
  return { itemValue, lineItems, complete: totalBaseValue([itemValue, ...lineItems.map((li) => li.value)]) !== null };
}
