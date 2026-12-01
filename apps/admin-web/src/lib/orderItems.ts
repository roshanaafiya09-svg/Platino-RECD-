// The item rows of the New Order form: ONE order and ONE PO number can hold many rows, each with a DG / RECD capacity (kVA), a quantity (Nos.) and an item.
// Row 1 becomes the order's own item and the others its extra line items; every unit of every row has its own serial number.

export interface ItemRow {
  key: number;
  capacity: string;
  quantity: string;
  productId: string;
  serials: string[];
  models: string[];
  names: string[];
  /** The DG details of each unit (same position as its serial): every unit has its own DG Serial No, DG Model No and DG Make. */
  dgSerials: string[];
  dgModels: string[];
  dgMakes: string[];
}

export const newItemRow = (key: number): ItemRow => ({ key, capacity: "", quantity: "1", productId: "", serials: [""], models: [""], names: [""], dgSerials: [""], dgModels: [""], dgMakes: [""] });

/** A row's quantity as the form uses it: a whole number from 1 to 50 (anything else counts as 1). */
export const rowQty = (r: Pick<ItemRow, "quantity">) => Math.max(1, Math.min(50, parseInt(r.quantity, 10) || 1));

export const padTo = (arr: string[], n: number) => Array.from({ length: n }, (_, i) => arr[i] ?? "");

/** Total quantity of the order: the quantities of all rows added together. */
export const totalQuantity = (rows: Pick<ItemRow, "quantity">[]) => rows.reduce((sum, r) => sum + rowQty(r), 0);

/** The first problem with the rows, in words for the user, or null when they can be saved. `firstProductId` is item 1's product (which may be a just-created one). */
export function itemRowsProblem(rows: ItemRow[], firstProductId: string): string | null {
  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const label = `Item ${idx + 1}`;
    const productId = idx === 0 ? firstProductId : r.productId;
    if (!productId) return `${label}: please choose${idx === 0 ? " or create" : ""} a product`;
    if (!(parseFloat(r.capacity) > 0)) return `${label}: enter the DG / RECD capacity (kVA)`;
    if (padTo(r.serials, rowQty(r)).some((v) => !v.trim())) return `${label}: enter the RECD serial number for each of the ${rowQty(r)} unit(s)`;
  }
  const upper = rows.flatMap((r) => padTo(r.serials, rowQty(r)).map((v) => v.trim().toUpperCase()));
  if (new Set(upper).size !== upper.length) return "The same serial number is entered twice";
  return null;
}

export interface OrderItemPayload {
  productId: string;
  quantity: number;
  capacityKva: number;
  recdSerials: string[];
  recdUnitDetails: { modelNo?: string; unitName?: string; dgSerialNo?: string; dgModelNo?: string; dgMake?: string }[];
}

/** The rows as the API wants them: `first` is the order's own item, `rest` its extra rows (saved under the same order and PO number). */
export function toOrderItems(rows: ItemRow[], firstProductId: string): { first: OrderItemPayload; rest: OrderItemPayload[] } {
  const payloads = rows.map((r, idx): OrderItemPayload => {
    const n = rowQty(r);
    return {
      productId: idx === 0 ? firstProductId : r.productId,
      quantity: n,
      capacityKva: parseFloat(r.capacity),
      recdSerials: padTo(r.serials, n).map((v) => v.trim()),
      // Typed equipment details: empty boxes are simply not saved.
      recdUnitDetails: Array.from({ length: n }, (_, i) => ({
        modelNo: (r.models[i] ?? "").trim() || undefined,
        unitName: (r.names[i] ?? "").trim() || undefined,
        dgSerialNo: (r.dgSerials[i] ?? "").trim() || undefined,
        dgModelNo: (r.dgModels[i] ?? "").trim() || undefined,
        dgMake: (r.dgMakes[i] ?? "").trim() || undefined,
      })),
    };
  });
  return { first: payloads[0], rest: payloads.slice(1) };
}
