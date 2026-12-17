"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";
import { apiErrorMessage } from "@/lib/apiError";
import { UnitEquipmentTable } from "@/components/UnitEquipmentTable";
import { duplicateSerialProblem, newUnitRow, parseQuantity, unitHasData, type UnitRow } from "@/lib/orderItems";

const EXHAUST_OPTIONS = [
  { value: "replace_existing_silencer", label: "Replace existing silencer with RECD" },
  { value: "add_after_existing_exhaust", label: "Add RECD after existing exhaust" },
];

type Product = { id: string; name: string; model: string; capacityKva?: string | number | null };
type ApiItem = { productId: string; quantity: number; unitRate: string | null; gstPercent: string | null };
type ApiUnit = { id: string; lineItemId: string | null; serialNo: string | null; recdModelNo: string | null; dgMake: string | null; dgSerialNo: string | null; dgModelNo: string | null };
type ApiOrder = ApiItem & {
  orderNumber: string;
  customerId: string;
  customer: { id: string; name: string };
  poNumber: string | null;
  poDate: string | null;
  orderDate: string | null;
  plannedExhaustHookupType: string | null;
  product: Product;
  site: { dgMake: string | null; dgSerialNo: string | null; dgModel: string | null } | null;
  lineItems: (ApiItem & { id: string; product: Product })[];
  units: ApiUnit[];
};

type Head = { customerId: string; poNumber: string; poDate: string; orderDate: string; exhaust: string };
/** One line of the equipment table. `id` is the saved unit it belongs to; null = a unit this edit will add. */
type EditUnit = UnitRow & { id: string | null };
type ItemRow = { id: string | null; productId: string; quantity: string; unitRate: string; gstPercent: string; units: EditUnit[] };
type Form = { head: Head; items: ItemRow[] };

const day = (v: string | null) => (v ? v.slice(0, 10) : "");
const amount = (v: string | null) => (v === null ? "" : String(Number(v)));
const toIso = (v: string) => (v ? `${v}T00:00:00.000Z` : null);
const blankUnit = (): EditUnit => ({ ...newUnitRow(), id: null });

/** The equipment boxes that are saved on the unit, and the API field each one is. */
const UNIT_FIELDS = [
  ["model", "recdModelNo"],
  ["dgMake", "dgMake"],
  ["dgSerial", "dgSerialNo"],
  ["dgModel", "dgModelNo"],
] as const;

function formOf(o: ApiOrder): Form {
  const unitOf = (u: ApiUnit): EditUnit => ({
    id: u.id,
    serial: u.serialNo ?? "",
    unitName: "",
    model: u.recdModelNo ?? "",
    // An order from before DG details were per unit keeps them on its site; they are shown the same way the Orders list shows them.
    dgMake: u.dgMake ?? o.site?.dgMake ?? "",
    dgSerial: u.dgSerialNo ?? o.site?.dgSerialNo ?? "",
    dgModel: u.dgModelNo ?? o.site?.dgModel ?? "",
  });
  const row = (id: string | null, i: ApiItem): ItemRow => {
    const units = o.units.filter((u) => (u.lineItemId ?? null) === id).map(unitOf);
    // One line per physical unit: an older item with fewer saved units than its quantity gets blank lines for the rest.
    while (units.length < i.quantity) units.push(blankUnit());
    return { id, productId: i.productId, quantity: String(i.quantity), unitRate: amount(i.unitRate), gstPercent: amount(i.gstPercent), units };
  };
  return {
    head: { customerId: o.customerId, poNumber: o.poNumber ?? "", poDate: day(o.poDate), orderDate: day(o.orderDate), exhaust: o.plannedExhaustHookupType ?? "" },
    items: [row(null, o), ...o.lineItems.map((li) => row(li.id, li))],
  };
}

/** Only what was changed, in the shape PATCH /orders/:id takes. Throws a message for the user when a box cannot be sent. */
function changes(initial: Form, form: Form, serialReason: string) {
  const body: Record<string, unknown> = {};
  const h = form.head, h0 = initial.head;
  if (h.customerId !== h0.customerId) body.customerId = h.customerId;
  if (h.poNumber.trim() !== h0.poNumber) body.poNumber = h.poNumber.trim();
  if (h.poDate !== h0.poDate) body.poDate = toIso(h.poDate);
  if (h.orderDate !== h0.orderDate) body.orderDate = toIso(h.orderDate);
  if (h.exhaust !== h0.exhaust) body.plannedExhaustHookupType = h.exhaust || null;

  const duplicate = duplicateSerialProblem(form.items.flatMap((r) => r.units));
  if (duplicate) throw new Error(duplicate);

  let correcting = false;
  const units: Record<string, unknown>[] = [];
  const items = form.items.flatMap((r, i) => {
    const was = initial.items[i];
    const out: Record<string, unknown> = {};
    if (r.productId !== was.productId) out.productId = r.productId;
    if (r.quantity !== was.quantity) {
      if (parseQuantity(r.quantity) === null && Number(r.quantity) !== r.units.length) throw new Error(`Item ${i + 1}: enter a whole quantity from 1 to 50`);
      out.quantity = Number(r.quantity);
    }
    if (r.unitRate !== was.unitRate || r.gstPercent !== was.gstPercent) {
      if (r.unitRate === "" || r.gstPercent === "") throw new Error(`Item ${i + 1}: enter both the unit rate and the GST %.`);
      out.unitRate = Number(r.unitRate);
      out.gstPercent = Number(r.gstPercent);
    }
    const added = r.units.filter((u) => u.id === null);
    if (added.length && (out.quantity !== undefined || added.some(unitHasData))) {
      out.newUnits = added.map((u) => ({
        serialNo: u.serial.trim(),
        modelNo: u.model.trim() || undefined,
        dgSerialNo: u.dgSerial.trim() || undefined,
        dgModelNo: u.dgModel.trim() || undefined,
        dgMake: u.dgMake.trim() || undefined,
      }));
    }

    for (const u of r.units) {
      const saved = u.id === null ? undefined : was.units.find((x) => x.id === u.id);
      if (!saved) continue;
      const patch: Record<string, unknown> = {};
      for (const [box, field] of UNIT_FIELDS) if (u[box].trim() !== saved[box]) patch[field] = u[box].trim();
      const serial = u.serial.trim().toUpperCase();
      if (serial !== saved.serial) {
        if (!serial) throw new Error(`Serial number ${saved.serial} cannot be removed. You can change it to the correct number.`);
        patch.serialNo = serial;
        if (saved.serial) {
          patch.expectedSerialNo = saved.serial;
          correcting = true;
        }
      }
      if (Object.keys(patch).length) units.push({ id: u.id, ...patch });
    }
    return Object.keys(out).length ? [{ id: r.id, ...out }] : [];
  });
  if (items.length) body.items = items;
  if (units.length) body.units = units;
  if (correcting) body.serialReason = serialReason.trim();
  return body;
}

/**
 * The equipment lines of an item for a new quantity. More units: lines taken away earlier in this edit come back first, then blank lines.
 * Fewer units: lines without a saved serial number go first, from the end (the same units the API removes). Null = the quantity cannot go that low.
 */
function resize(units: EditUnit[], saved: EditUnit[], n: number): EditUnit[] | null {
  const next = [...units];
  while (next.length < n) next.push(saved.find((s) => s.id !== null && !next.some((u) => u.id === s.id)) ?? blankUnit());
  while (next.length > n) {
    let at = next.length - 1;
    while (at >= 0 && (next[at].serial.trim() || saved.find((s) => s.id !== null && s.id === next[at].id)?.serial)) at--;
    if (at < 0) return null;
    next.splice(at, 1);
  }
  return next;
}

/** Edits everything on an existing order. The equipment details use the same table as New Order (UnitEquipmentTable). Only what was changed is sent. */
export function EditOrderModal({ orderId, onClose, onSaved }: { orderId: string; onClose: () => void; onSaved: () => void }) {
  const [order, setOrder] = useState<ApiOrder | null>(null);
  const [initial, setInitial] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [customers, setCustomers] = useState<{ id: string; name: string }[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [serialReason, setSerialReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api<ApiOrder>(`/orders/${orderId}`), api<{ id: string; name: string }[]>("/customers"), api<Product[]>("/products")])
      .then(([o, c, p]) => {
        setOrder(o);
        setCustomers(c);
        setProducts(p);
        setInitial(formOf(o));
        setForm(formOf(o));
      })
      .catch((err) => setError(apiErrorMessage(err, "Failed to load the order")));
  }, [orderId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!initial || !form) return;
    setError(null);
    let body: Record<string, unknown>;
    try {
      body = changes(initial, form, serialReason);
    } catch (err) {
      return setError((err as Error).message);
    }
    if (Object.keys(body).length === 0) return onClose();
    setSaving(true);
    try {
      await api(`/orders/${orderId}`, { method: "PATCH", body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to save the order"));
      setSaving(false);
    }
  }

  const setHead = (patch: Partial<Head>) => setForm((f) => f && { ...f, head: { ...f.head, ...patch } });
  const setItem = (index: number, patch: Partial<ItemRow>) => setForm((f) => f && { ...f, items: f.items.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
  const setUnit = (index: number, unitIndex: number, patch: Partial<UnitRow>) =>
    setForm((f) => f && { ...f, items: f.items.map((r, i) => (i === index ? { ...r, units: r.units.map((u, j) => (j === unitIndex ? { ...u, ...patch } : u)) } : r)) });

  function changeQuantity(index: number, value: string) {
    if (!form || !initial) return;
    const n = parseQuantity(value);
    const row = form.items[index];
    setError(null);
    // An empty or invalid quantity leaves the lines alone while it is being typed.
    if (n === null) return setItem(index, { quantity: value });
    const units = resize(row.units, initial.items[index].units, n);
    if (!units) return setError(`Item ${index + 1}: the quantity cannot go below the number of units that already have a serial number.`);
    const lost = row.units.filter((u) => !units.includes(u) && unitHasData(u)).length;
    if (lost > 0 && !window.confirm(`Item ${index + 1}: reducing the quantity to ${n} will remove ${lost} unit${lost === 1 ? "" : "s"} with equipment details. Continue?`)) return;
    setItem(index, { quantity: value, units });
  }

  const correcting = !!initial && !!form && form.items.some((r, i) => r.units.some((u) => {
    const saved = u.id === null ? undefined : initial.items[i].units.find((x) => x.id === u.id);
    return !!saved?.serial && u.serial.trim().toUpperCase() !== saved.serial;
  }));
  const label = "block text-xs text-gray-600";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: "72rem" }} role="dialog" aria-labelledby="order-edit-title" onClick={(e) => e.stopPropagation()} data-testid="order-edit-modal">
        <div className="mb-4 flex items-center justify-between">
          <h3 id="order-edit-title" className="text-lg font-semibold">Edit order {order?.orderNumber ?? ""}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">✕</button>
        </div>
        {!form && !error && <p className="text-sm text-gray-500">Loading…</p>}
        {order && form && (
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className={`${label} sm:col-span-2`}>
                Customer
                <select className="field mt-1 w-full" value={form.head.customerId} onChange={(e) => setHead({ customerId: e.target.value })} data-testid="order-edit-customer">
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className={label}>
                PO number
                <input className="field mt-1 w-full" maxLength={60} required={order.poNumber !== null} value={form.head.poNumber} onChange={(e) => setHead({ poNumber: e.target.value })} data-testid="order-edit-po" />
              </label>
              <label className={label}>
                PO date
                <input type="date" className="field mt-1 w-full" value={form.head.poDate} onChange={(e) => setHead({ poDate: e.target.value })} data-testid="order-edit-po-date" />
              </label>
              <label className={label}>
                Order date
                <input type="date" className="field mt-1 w-full" value={form.head.orderDate} onChange={(e) => setHead({ orderDate: e.target.value })} data-testid="order-edit-order-date" />
              </label>
              <label className={label}>
                Planned exhaust hookup
                <select className="field mt-1 w-full" value={form.head.exhaust} onChange={(e) => setHead({ exhaust: e.target.value })} data-testid="order-edit-exhaust">
                  <option value="">Not set</option>
                  {EXHAUST_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
            </div>

            {form.items.map((r, i) => (
              <fieldset key={r.id ?? "first"} className="space-y-3 rounded-lg border border-gray-200 p-3" data-testid={`order-edit-item-${i}`}>
                <legend className="px-1 text-xs font-semibold text-gray-600">Item {i + 1}</legend>
                <label className={label}>
                  Item
                  <select className="field mt-1 w-full" value={r.productId} onChange={(e) => setItem(i, { productId: e.target.value })} data-testid={`order-edit-item-${i}-product`}>
                    {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.model})</option>)}
                  </select>
                </label>
                <div className="grid grid-cols-3 gap-3">
                  <label className={label}>
                    Quantity
                    <input type="number" required min={1} step={1} max={Math.max(50, Number(initial!.items[i].quantity))} className="field mt-1 w-full" value={r.quantity} onChange={(e) => changeQuantity(i, e.target.value)} data-testid={`order-edit-item-${i}-quantity`} />
                  </label>
                  <label className={label}>
                    Unit rate (₹)
                    <input type="number" min={0} step="0.01" className="field mt-1 w-full" value={r.unitRate} onChange={(e) => setItem(i, { unitRate: e.target.value })} data-testid={`order-edit-item-${i}-rate`} />
                  </label>
                  <label className={label}>
                    GST %
                    <input type="number" min={0} max={100} step="0.01" className="field mt-1 w-full" value={r.gstPercent} onChange={(e) => setItem(i, { gstPercent: e.target.value })} data-testid={`order-edit-item-${i}-gst`} />
                  </label>
                </div>
              </fieldset>
            ))}

            <div className="space-y-3" data-testid="order-edit-equipment">
              {form.items.map((r, i) => (
                <UnitEquipmentTable
                  key={r.id ?? "first"}
                  testIdPrefix="order-edit"
                  itemIndex={i}
                  product={products.find((p) => p.id === r.productId)}
                  units={r.units}
                  onChange={(ui, patch) => setUnit(i, ui, patch)}
                />
              ))}
              <p className="text-[11px] text-gray-400">Total physical units: {form.items.reduce((n, r) => n + r.units.length, 0)}. All of these details are optional; a serial number left blank can be added later. Each physical RECD has its own unique serial number - it can never be reused.</p>
            </div>

            {correcting && (
              <label className={label}>
                Reason for changing the serial number
                <input className="field mt-1 w-full" required minLength={3} maxLength={500} placeholder="e.g. typed wrongly when the order was created" value={serialReason} onChange={(e) => setSerialReason(e.target.value)} data-testid="order-edit-serial-reason" />
              </label>
            )}
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert" data-testid="order-edit-error">{error}</p>}
            <div className="flex justify-end gap-3">
              <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-5 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={saving} className="btn-primary px-5 py-2 text-sm font-semibold" data-testid="order-edit-save">{saving ? "Saving…" : "Save changes"}</button>
            </div>
          </form>
        )}
        {!form && error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert">{error}</p>}
      </div>
    </div>
  );
}
