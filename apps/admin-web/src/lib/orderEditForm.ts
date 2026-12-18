// Editing an order uses the New Order form itself (see app/orders/page.tsx). These are the two conversions that makes necessary:
// a saved order -> the form's state, and the form's state -> the PATCH /orders/:id body (only what was changed).

import { duplicateSerialProblem, itemRowsProblem, newUnitRow, toOrderItems, unitHasData, unitKvaProblem, type ItemRow, type UnitRow } from "./orderItems";

type ApiItem = { productId: string; quantity: number; unitRate: string | null; gstPercent: string | null };
type ApiProduct = { id: string; name: string; model: string; capacityKva?: string | number | null };
type ApiUnit = { id: string; lineItemId: string | null; serialNo: string | null; kva?: string | number | null; recdModelNo: string | null; dgMake: string | null; dgSerialNo: string | null; dgModelNo: string | null };

export type EditableOrder = ApiItem & {
  id: string;
  orderNumber: string;
  customerId: string;
  poNumber: string | null;
  poDate: string | null;
  orderDate: string | null;
  plannedExhaustHookupType: string | null;
  product: ApiProduct;
  site: { dgMake: string | null; dgSerialNo: string | null; dgModel: string | null } | null;
  lineItems: (ApiItem & { id: string; product: ApiProduct })[];
  units: ApiUnit[];
};

export interface OrderHead {
  customerId: string;
  orderDate: string;
  plannedExhaustHookupType: string;
  poNumber: string;
  poDate: string;
}

export interface OrderFormState {
  head: OrderHead;
  items: ItemRow[];
}

const day = (v: string | null) => (v ? v.slice(0, 10) : "");
const amount = (v: string | null) => (v === null ? "" : String(Number(v)));
const toIso = (v: string) => (v ? `${v}T00:00:00.000Z` : null);

export function formFromOrder(o: EditableOrder): OrderFormState {
  const unitOf = (u: ApiUnit): UnitRow => ({
    id: u.id,
    serial: u.serialNo ?? "",
    kva: u.kva == null ? "" : String(Number(u.kva)),
    unitName: "",
    model: u.recdModelNo ?? "",
    // An order from before DG details were per unit keeps them on its site; they are shown the same way the Orders list shows them.
    dgMake: u.dgMake ?? o.site?.dgMake ?? "",
    dgSerial: u.dgSerialNo ?? o.site?.dgSerialNo ?? "",
    dgModel: u.dgModelNo ?? o.site?.dgModel ?? "",
  });
  const row = (key: number, savedId: string | null, i: ApiItem): ItemRow => {
    const units = o.units.filter((u) => (u.lineItemId ?? null) === savedId).map(unitOf);
    // One line per physical unit: an older item with fewer saved units than its quantity gets blank lines for the rest.
    while (units.length < i.quantity) units.push(newUnitRow());
    return { key, savedId, productId: i.productId, quantity: String(i.quantity), unitRate: amount(i.unitRate), gstPercent: amount(i.gstPercent), units };
  };
  return {
    head: { customerId: o.customerId, orderDate: day(o.orderDate), plannedExhaustHookupType: o.plannedExhaustHookupType ?? "", poNumber: o.poNumber ?? "", poDate: day(o.poDate) },
    items: [row(1, null, o), ...o.lineItems.map((li, i) => row(i + 2, li.id, li))],
  };
}

/**
 * The unit lines of a saved item for a new quantity. More units: lines taken away earlier in this edit come back first, then blank lines.
 * Fewer units: lines without a serial number go first, from the end (the same units the API removes). Null = the quantity cannot go that low.
 */
export function resizeSavedUnits(units: UnitRow[], saved: UnitRow[], n: number): UnitRow[] | null {
  const next = [...units];
  while (next.length < n) next.push(saved.find((s) => s.id && !next.some((u) => u.id === s.id)) ?? newUnitRow());
  while (next.length > n) {
    let at = next.length - 1;
    while (at >= 0 && (next[at].serial.trim() || saved.find((s) => s.id && s.id === next[at].id)?.serial)) at--;
    if (at < 0) return null;
    next.splice(at, 1);
  }
  return next;
}

/** True when a saved unit's serial number has been typed over, which needs a reason. */
export const isCorrectingSerial = (initial: ItemRow[], rows: ItemRow[]): boolean => {
  const saved = initial.flatMap((r) => r.units);
  return rows.some((r) => r.units.some((u) => {
    const was = u.id ? saved.find((s) => s.id === u.id) : undefined;
    return !!was?.serial && u.serial.trim().toUpperCase() !== was.serial;
  }));
};

/** The equipment boxes that are saved as text on the unit, and the API field each one is. */
const UNIT_FIELDS = [
  ["model", "recdModelNo"],
  ["dgMake", "dgMake"],
  ["dgSerial", "dgSerialNo"],
  ["dgModel", "dgModelNo"],
] as const;

/**
 * Only what was changed, in the shape PATCH /orders/:id takes (an empty object = nothing to save). Throws a message for the user when a box cannot be sent.
 * `firstProductId` is row 1's product, which may be a product created a moment ago.
 */
export function editBody(initial: OrderFormState, head: OrderHead, rows: ItemRow[], firstProductId: string, serialReason: string): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const h0 = initial.head;
  if (head.customerId !== h0.customerId) body.customerId = head.customerId;
  if (head.poNumber.trim() !== h0.poNumber) body.poNumber = head.poNumber.trim();
  if (head.poDate !== h0.poDate) body.poDate = toIso(head.poDate);
  if (head.orderDate !== h0.orderDate) body.orderDate = toIso(head.orderDate);
  if (head.plannedExhaustHookupType !== h0.plannedExhaustHookupType) body.plannedExhaustHookupType = head.plannedExhaustHookupType || null;

  const problem = duplicateSerialProblem(rows.flatMap((r) => r.units)) ?? unitKvaProblem(rows.flatMap((r) => r.units));
  if (problem) throw new Error(problem);

  const items: Record<string, unknown>[] = [];
  const addItems: Record<string, unknown>[] = [];
  const units: Record<string, unknown>[] = [];
  rows.forEach((r, i) => {
    const productId = i === 0 ? firstProductId : r.productId;
    if (r.savedId === undefined) {
      const invalid = itemRowsProblem([r], productId);
      if (invalid) throw new Error(invalid.replace(/^Item 1\b/, `Item ${i + 1}`));
      const { first } = toOrderItems([r], productId);
      addItems.push({ productId, quantity: first.quantity, unitRate: first.unitRate, gstPercent: first.gstPercent, newUnits: first.recdUnitDetails.map((d, u) => ({ ...d, serialNo: first.recdSerials[u] })) });
      return;
    }
    const was = initial.items.find((x) => x.savedId === r.savedId)!;
    if (!productId) throw new Error(`Item ${i + 1}: please choose a product`);
    const out: Record<string, unknown> = {};
    if (productId !== was.productId) out.productId = productId;
    if (r.quantity !== was.quantity) {
      if (!/^\d+$/.test(r.quantity) || Number(r.quantity) < 1) throw new Error(`Item ${i + 1}: enter a whole quantity from 1 to 50`);
      out.quantity = Number(r.quantity);
    }
    if (r.unitRate !== was.unitRate || r.gstPercent !== was.gstPercent) {
      if (r.unitRate === "" || r.gstPercent === "") throw new Error(`Item ${i + 1}: enter both the unit rate and the GST %.`);
      out.unitRate = Number(r.unitRate);
      out.gstPercent = Number(r.gstPercent);
    }
    const added = r.units.filter((u) => !u.id);
    if (added.length && (out.quantity !== undefined || added.some((u) => unitHasData(u)))) {
      const { first } = toOrderItems([{ ...r, quantity: String(added.length), units: added }], productId);
      out.newUnits = first.recdUnitDetails.map((d, u) => ({ ...d, serialNo: first.recdSerials[u] }));
    }
    if (Object.keys(out).length) items.push({ id: r.savedId, ...out });

    for (const u of r.units) {
      const saved = u.id ? was.units.find((x) => x.id === u.id) : undefined;
      if (!saved) continue;
      const patch: Record<string, unknown> = {};
      for (const [box, field] of UNIT_FIELDS) if (u[box].trim() !== saved[box]) patch[field] = u[box].trim();
      if (u.kva.trim() !== saved.kva) patch.kva = u.kva.trim() ? Number(u.kva) : null;
      const serial = u.serial.trim().toUpperCase();
      if (serial !== saved.serial) {
        if (!serial) throw new Error(`Serial number ${saved.serial} cannot be removed. You can change it to the correct number.`);
        patch.serialNo = serial;
        if (saved.serial) patch.expectedSerialNo = saved.serial;
      }
      if (Object.keys(patch).length) units.push({ id: u.id, ...patch });
    }
  });

  const removeItems = initial.items.map((x) => x.savedId!).filter((id) => !rows.some((r) => r.savedId === id));
  if (items.length) body.items = items;
  if (units.length) body.units = units;
  if (addItems.length) body.addItems = addItems;
  if (removeItems.length) body.removeItems = removeItems;
  if (isCorrectingSerial(initial.items, rows)) body.serialReason = serialReason.trim();
  return body;
}
