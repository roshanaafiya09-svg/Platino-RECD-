// The item rows of the New Order form: ONE order and ONE PO number can hold many rows, each with an item, a quantity (Nos.) and a value (the total for the row).
// Row 1 becomes the order's own item and the others its extra line items. Every unit of every row has its own serial number; the other RECD and DG details
// are entered once per row and apply to all of that row's units.

export interface ItemRow {
  key: number;
  quantity: string;
  productId: string;
  /** Value (Rs) of the whole row, as typed - not a price per unit. */
  value: string;
  /** One RECD serial number per unit of the row. */
  serials: string[];
  /** Entered once for the row, saved on each of its units. */
  model: string;
  unitName: string;
  dgSerial: string;
  dgModel: string;
  dgMake: string;
}

export const newItemRow = (key: number): ItemRow => ({ key, quantity: "1", productId: "", value: "", serials: [""], model: "", unitName: "", dgSerial: "", dgModel: "", dgMake: "" });

/** A row's quantity as the form uses it: a whole number from 1 to 50 (anything else counts as 1). */
export const rowQty = (r: Pick<ItemRow, "quantity">) => Math.max(1, Math.min(50, parseInt(r.quantity, 10) || 1));

export const padTo = (arr: string[], n: number) => Array.from({ length: n }, (_, i) => arr[i] ?? "");

/** Total quantity of the order: the quantities of all rows added together. */
export const totalQuantity = (rows: Pick<ItemRow, "quantity">[]) => rows.reduce((sum, r) => sum + rowQty(r), 0);

/** A typed value: a non-negative amount with at most two decimals. */
const isAmount = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim());

/** Total Base Value: the row values added together (in paise, so decimals stay exact). Rows without a valid value yet count as 0. */
export const totalBaseValue = (rows: Pick<ItemRow, "value">[]) => rows.reduce((sum, r) => sum + (isAmount(r.value) ? Math.round(Number(r.value) * 100) : 0), 0) / 100;

/** The first problem with the rows, in words for the user, or null when they can be saved. `firstProductId` is item 1's product (which may be a just-created one). */
export function itemRowsProblem(rows: ItemRow[], firstProductId: string): string | null {
  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const label = `Item ${idx + 1}`;
    const productId = idx === 0 ? firstProductId : r.productId;
    if (!productId) return `${label}: please choose${idx === 0 ? " or create" : ""} a product`;
    if (!isAmount(r.value)) return `${label}: enter the value (₹) - a number with at most two decimals`;
    if (padTo(r.serials, rowQty(r)).some((v) => !v.trim())) return `${label}: enter the RECD serial number for each of the ${rowQty(r)} unit(s)`;
  }
  const upper = rows.flatMap((r) => padTo(r.serials, rowQty(r)).map((v) => v.trim().toUpperCase()));
  if (new Set(upper).size !== upper.length) return "The same serial number is entered twice";
  return null;
}

export interface OrderItemPayload {
  productId: string;
  quantity: number;
  value: number;
  recdSerials: string[];
  recdUnitDetails: { modelNo?: string; unitName?: string; dgSerialNo?: string; dgModelNo?: string; dgMake?: string }[];
}

/** The rows as the API wants them: `first` is the order's own item, `rest` its extra rows (saved under the same order and PO number). */
export function toOrderItems(rows: ItemRow[], firstProductId: string): { first: OrderItemPayload; rest: OrderItemPayload[] } {
  const payloads = rows.map((r, idx): OrderItemPayload => {
    const n = rowQty(r);
    // Typed equipment details: empty boxes are simply not saved.
    const details = {
      modelNo: r.model.trim() || undefined,
      unitName: r.unitName.trim() || undefined,
      dgSerialNo: r.dgSerial.trim() || undefined,
      dgModelNo: r.dgModel.trim() || undefined,
      dgMake: r.dgMake.trim() || undefined,
    };
    return {
      productId: idx === 0 ? firstProductId : r.productId,
      quantity: n,
      value: Number(r.value),
      recdSerials: padTo(r.serials, n).map((v) => v.trim()),
      // The API stores the details on each unit, so the row's one set is sent once per unit.
      recdUnitDetails: Array.from({ length: n }, () => ({ ...details })),
    };
  });
  return { first: payloads[0], rest: payloads.slice(1) };
}
