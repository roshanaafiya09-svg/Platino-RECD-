// The item rows of the New Order form: ONE order and ONE PO number can hold many rows, each with an item, a quantity (Nos.), a unit rate and a GST %.
// The base value (quantity x unit rate), GST amount and net amount are calculated from those (see lineAmounts in @recd/shared).
// Row 1 becomes the order's own item and the others its extra line items. Every physical unit of every row has its OWN line in the unit table (serial, RECD model,
// DG make, DG serial, DG model), all optional; the number of lines is that row's quantity.

import { gstOnPaise, lineAmounts, paiseToRupees, toHundredths, type LineAmounts } from "@recd/shared";

/** The details of ONE physical RECD unit, typed in the unit table under its item. Every box is optional; a blank serial means "serial pending". */
export interface UnitRow {
  /** The saved unit this line belongs to (Edit order only); absent on a line that is not saved yet. */
  id?: string;
  serial: string;
  kva: string;
  unitName: string;
  model: string;
  dgMake: string;
  dgSerial: string;
  dgModel: string;
}

export const newUnitRow = (): UnitRow => ({ serial: "", kva: "", unitName: "", model: "", dgMake: "", dgSerial: "", dgModel: "" });

export interface ItemRow {
  key: number;
  /** Edit order only: the saved item this row is (null = the order's own first item). Absent on a row that is not saved yet. */
  savedId?: string | null;
  quantity: string;
  productId: string;
  /** Price of one unit (Rs), as typed. */
  unitRate: string;
  /** GST % of this item, as typed. Never pre-filled. */
  gstPercent: string;
  /** One entry per physical unit of THIS item (kept in step with the quantity by the form; see resizeUnits). */
  units: UnitRow[];
}

export const newItemRow = (key: number): ItemRow => ({ key, quantity: "1", productId: "", unitRate: "", gstPercent: "", units: [newUnitRow()] });

/** A quantity as typed: a whole number from 1 to 50, otherwise null. */
export const parseQuantity = (v: string): number | null => (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 50 ? Number(v) : null);

/** A row's quantity as the totals use it: a whole number from 1 to 50 (anything else counts as 1). */
export const rowQty = (r: Pick<ItemRow, "quantity">) => Math.max(1, Math.min(50, parseInt(r.quantity, 10) || 1));

export const padTo = (arr: string[], n: number) => Array.from({ length: n }, (_, i) => arr[i] ?? "");

/** True when any box of the unit has been filled in. */
/** Whether a unit line holds anything typed. `autoKva` is the KVA filled in automatically from the item: it is not something the person typed. */
export const unitHasData = (u: UnitRow, autoKva = "") => Object.entries(u).some(([k, v]) => k !== "id" && v.trim() !== "" && !(k === "kva" && autoKva !== "" && v.trim() === autoKva));

/** The unit list for a new quantity: rows are kept in order, extra rows are added blank, and surplus rows are dropped from the end. */
export const resizeUnits = (units: UnitRow[], n: number): UnitRow[] =>
  n <= units.length ? units.slice(0, n) : [...units, ...Array.from({ length: n - units.length }, newUnitRow)];

/**
 * The KVA an item gives its units: its catalogue capacity when that is set, otherwise the number in its item code ("IC_1000KVA" -> 1000, "62.5 KVA" -> 62.5,
 * or an item code that is just a number), otherwise the same pattern in its model or name. Returns "" when nothing gives a number.
 */
export const itemKva = (p: { capacityKva?: string | number | null; itemCode?: string | null; model?: string | null; name?: string | null } | undefined): string => {
  if (!p) return "";
  const fromCapacity = capacityText(p.capacityKva);
  if (fromCapacity) return fromCapacity;
  for (const text of [p.itemCode, p.model, p.name]) {
    const t = (text ?? "").trim();
    const m = t.match(/(\d+(?:\.\d+)?)\s*kva/i);
    if (m && Number(m[1]) > 0) return capacityText(m[1]);
    if (text === p.itemCode && /^\d+(?:\.\d+)?$/.test(t)) return capacityText(t);
  }
  return "";
};

/** The KVA text an item's catalogue capacity gives a unit ("" when the item has none): 1000, 62.5. */
export const capacityText = (capacity: string | number | null | undefined): string => {
  const n = Number(capacity);
  return capacity !== null && capacity !== undefined && capacity !== "" && Number.isFinite(n) && n > 0 ? String(n) : "";
};

/**
 * New Order: the KVA of every unit comes from the chosen item's capacity automatically. When the item changes, a unit whose KVA box is empty or still holds
 * the PREVIOUS item's capacity takes the new item's; a KVA the person typed themselves is never overwritten.
 */
export const autofillKva = (units: UnitRow[], previousCapacity: string | number | null | undefined, capacity: string | number | null | undefined): UnitRow[] => {
  const prev = capacityText(previousCapacity);
  const next = capacityText(capacity);
  return units.map((u) => (u.kva.trim() === "" || (prev !== "" && u.kva.trim() === prev) ? { ...u, kva: next } : u));
};

/** Like resizeUnits, but the lines it adds start with the item's capacity as their KVA. */
export const resizeUnitsWithKva = (units: UnitRow[], n: number, capacity: string | number | null | undefined): UnitRow[] =>
  resizeUnits(units, n).map((u, i) => (i >= units.length && u.kva === "" ? { ...u, kva: capacityText(capacity) } : u));

/** How many units that hold typed details would be discarded by resizing to `n`. */
export const unitsLostByResize = (units: UnitRow[], n: number, autoKva = ""): number => units.slice(n).filter((u) => unitHasData(u, autoKva)).length;

/** The problem with serials typed for one order, or null: the same serial may not appear twice (ignoring case); blanks are fine. Used by New Order and Edit Order. */
export const duplicateSerialProblem = (units: Pick<UnitRow, "serial">[]): string | null => {
  const upper = units.map((u) => u.serial.trim().toUpperCase()).filter(Boolean);
  return new Set(upper).size !== upper.length ? "The same serial number is entered twice" : null;
};

/** The problem with the typed KVA values, or null: a box may be empty, otherwise it holds a number above 0. */
export const unitKvaProblem = (units: Pick<UnitRow, "kva">[]): string | null => {
  const bad = units.map((u) => u.kva.trim()).find((v) => v !== "" && !(/^\d+(\.\d{1,2})?$/.test(v) && Number(v) > 0 && Number(v) <= 100000));
  return bad === undefined ? null : `KVA "${bad}" is not valid - enter a number above 0, for example 250`;
};

/** Total quantity of the order: the quantities of all rows added together. */
export const totalQuantity = (rows: Pick<ItemRow, "quantity">[]) => rows.reduce((sum, r) => sum + rowQty(r), 0);

/** A typed money amount or percentage: non-negative with at most two decimals. */
const isAmount = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim());
const isPercent = (v: string) => isAmount(v) && Number(v) <= 100;
const isQuantity = (v: string) => /^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 50;

/** One row's calculated amounts (in paise); null where an input is missing or invalid. */
export const rowAmounts = (r: Pick<ItemRow, "quantity" | "unitRate" | "gstPercent">): LineAmounts =>
  lineAmounts(isQuantity(r.quantity) ? r.quantity : "", r.unitRate, r.gstPercent);

const sum = (rows: Pick<ItemRow, "quantity" | "unitRate" | "gstPercent">[], key: keyof LineAmounts) =>
  paiseToRupees(rows.reduce((total, r) => total + (rowAmounts(r)[key] ?? BigInt(0)), BigInt(0)));

/** Footer totals: the sums of the rows' base values, GST amounts and net amounts. A figure a row does not have yet counts as 0. */
export const totalBaseValue = (rows: Parameters<typeof sum>[0]) => sum(rows, "base");
export const totalGst = (rows: Parameters<typeof sum>[0]) => sum(rows, "gst");
export const totalNet = (rows: Parameters<typeof sum>[0]) => sum(rows, "net");

/** The first problem with the rows, in words for the user, or null when they can be saved. `firstProductId` is item 1's product (which may be a just-created one). */
export function itemRowsProblem(rows: ItemRow[], firstProductId: string): string | null {
  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const label = `Item ${idx + 1}`;
    const productId = idx === 0 ? firstProductId : r.productId;
    if (!productId) return `${label}: please choose${idx === 0 ? " or create" : ""} a product`;
    if (!isQuantity(r.quantity)) return `${label}: enter a whole quantity from 1 to 50`;
    if (!isAmount(r.unitRate)) return `${label}: enter the unit rate (₹) - 0 or more, at most two decimals`;
    if (!isPercent(r.gstPercent)) return `${label}: enter the GST % - from 0 to 100, at most two decimals (type 0 for no GST)`;
  }
  const units = rows.flatMap((r) => resizeUnits(r.units, rowQty(r)));
  return duplicateSerialProblem(units) ?? unitKvaProblem(units);
}

export interface OrderItemPayload {
  productId: string;
  quantity: number;
  /** quantity x unitRate; the API works it out again and ignores this figure for a rated row. */
  value: number;
  unitRate: number;
  gstPercent: number;
  recdSerials: string[];
  recdUnitDetails: { kva?: number; modelNo?: string; unitName?: string; dgSerialNo?: string; dgModelNo?: string; dgMake?: string }[];
}

/** The rows as the API wants them: `first` is the order's own item, `rest` its extra rows (saved under the same order and PO number). */
export function toOrderItems(rows: ItemRow[], firstProductId: string): { first: OrderItemPayload; rest: OrderItemPayload[] } {
  const payloads = rows.map((r, idx): OrderItemPayload => {
    const n = rowQty(r);
    // One entry per physical unit, in table order: its serial and its own details (an empty box is simply not saved).
    const units = resizeUnits(r.units, n);
    return {
      productId: idx === 0 ? firstProductId : r.productId,
      quantity: n,
      value: paiseToRupees(rowAmounts(r).base ?? BigInt(0)),
      unitRate: Number(r.unitRate),
      gstPercent: Number(r.gstPercent),
      recdSerials: units.map((u) => u.serial.trim()),
      recdUnitDetails: units.map((u) => ({
        ...(u.kva.trim() && { kva: Number(u.kva) }),
        unitName: u.unitName.trim() || undefined,
        modelNo: u.model.trim() || undefined,
        dgSerialNo: u.dgSerial.trim() || undefined,
        dgModelNo: u.dgModel.trim() || undefined,
        dgMake: u.dgMake.trim() || undefined,
      })),
    };
  });
  return { first: payloads[0], rest: payloads.slice(1) };
}

/* ── Saved orders ─────────────────────────────────────────────────────────
   GST and net amounts are not stored. The order details page and the Orders list both work them out HERE, from each row's saved value and GST %,
   with the same rounding as the New Order form (per row, half-up to paise). */

/** One saved row's amounts in paise; null where the order does not record what they need. */
export function recordedAmounts(value: string | null, gstPercent: string | null): LineAmounts {
  const base = toHundredths(value);
  const gst = base === null ? null : gstOnPaise(base, gstPercent);
  return { base, gst, net: base === null || gst === null ? null : base + gst };
}

/** A whole order's GST and net: a total exists only when every row has the figure, so it can never be a partial sum. */
export function recordedOrderTotals(order: { itemValue: string | null; gstPercent: string | null; lineItems: { value: string | null; gstPercent: string | null }[] }) {
  const rows = [recordedAmounts(order.itemValue, order.gstPercent), ...order.lineItems.map((li) => recordedAmounts(li.value, li.gstPercent))];
  const total = (key: "gst" | "net") => rows.reduce<bigint | null>((sum, r) => (sum === null || r[key] === null ? null : sum + r[key]!), BigInt(0));
  return { gst: total("gst"), net: total("net") };
}

/** The HSN/SAC code of a catalogue product as shown on screen ("HSN 84213990"), or "" when it has none. */
export const hsnSacLabel = (product: { hsnSacType?: string | null; hsnSacNo?: string | null } | undefined): string =>
  product?.hsnSacNo ? [product.hsnSacType, product.hsnSacNo].filter(Boolean).join(" ") : "";


/** One physical unit's equipment details as shown on the Orders list (every value is text; "—" when not saved). */
export interface UnitEquipmentLine {
  /** 0 = the order's own first item, 1.. = its extra items, in the order they were entered. */
  item: number;
  kva: string;
  unitName: string;
  modelNo: string;
  dgMake: string;
  dgSerialNo: string;
  dgModelNo: string;
}

interface UnitEquipmentOrder {
  product: { capacityKva?: string | number | null };
  lineItems: { id: string; product: { capacityKva?: string | number | null } }[];
  site?: { dgMake?: string | null; dgModel?: string | null; dgSerialNo?: string | null } | null;
  units: {
    kva?: string | number | null;
    lineItemId?: string | null;
    recdUnitName?: string | null;
    recdModelNo?: string | null;
    dgMake?: string | null;
    dgSerialNo?: string | null;
    dgModelNo?: string | null;
  }[];
}

/**
 * The equipment details of every physical unit of an order, in item order.
 * A unit belongs to the item it is linked to (lineItemId, NULL = the order's own first item) - never to a product -
 * and its KVA is the one entered for the unit, or that item's product capacity when none was entered. An older unit saved before DG details were per unit falls back to
 * its order's single DG values, the same as the Order Details page.
 */
export function unitEquipmentLines(order: UnitEquipmentOrder): UnitEquipmentLine[] {
  const text = (v: string | null | undefined) => (v && v.trim() ? v : "—");
  return order.units.map((u) => {
    const at = u.lineItemId ? order.lineItems.findIndex((li) => li.id === u.lineItemId) : -1;
    const product = at >= 0 ? order.lineItems[at].product : order.product;
    const kva = Number(u.kva ?? product.capacityKva);
    return {
      item: at >= 0 ? at + 1 : 0,
      kva: kva > 0 ? kva.toLocaleString("en-IN") : "—",
      unitName: text(u.recdUnitName),
      modelNo: text(u.recdModelNo),
      dgMake: text(u.dgMake ?? order.site?.dgMake),
      dgSerialNo: text(u.dgSerialNo ?? order.site?.dgSerialNo),
      dgModelNo: text(u.dgModelNo ?? order.site?.dgModel),
    };
  });
}
