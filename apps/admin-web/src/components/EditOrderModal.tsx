"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/apiClient";

type FieldKey = "recdUnitName" | "recdModelNo" | "dgMake" | "dgSerialNo" | "dgModelNo";

const FIELDS: { key: FieldKey; label: string }[] = [
  { key: "recdUnitName", label: "RECD Unit" },
  { key: "recdModelNo", label: "RECD Model No." },
  { key: "dgMake", label: "DG Make" },
  { key: "dgSerialNo", label: "DG Serial No." },
  { key: "dgModelNo", label: "DG Model No." },
];

type Product = { name: string; model: string };
type ApiUnit = { id: string; lineItemId: string | null } & Record<FieldKey, string | null>;
type ApiOrder = { orderNumber: string; poNumber: string | null; product: Product; lineItems: { id: string; product: Product }[]; units: ApiUnit[] };
type Row = { id: string; title: string } & Record<FieldKey, string>;

/** Edits an existing order's PO number and each unit's equipment details. Only what was changed is sent. */
export function EditOrderModal({ orderId, onClose, onSaved }: { orderId: string; onClose: () => void; onSaved: () => void }) {
  const [order, setOrder] = useState<ApiOrder | null>(null);
  const [po, setPo] = useState("");
  const [initial, setInitial] = useState<Row[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<ApiOrder>(`/orders/${orderId}`)
      .then((o) => {
        // Units under the item they belong to (no line item = the order's first item), in the saved order.
        const items = [{ id: null as string | null, product: o.product }, ...o.lineItems];
        const loaded = items.flatMap((item, i) =>
          o.units
            .filter((u) => (u.lineItemId ?? null) === item.id)
            .map((u, n) => ({
              id: u.id,
              title: `Item ${i + 1}, unit ${n + 1}: ${item.product.name}`,
              recdUnitName: u.recdUnitName ?? "",
              recdModelNo: u.recdModelNo ?? "",
              dgMake: u.dgMake ?? "",
              dgSerialNo: u.dgSerialNo ?? "",
              dgModelNo: u.dgModelNo ?? "",
            })),
        );
        setOrder(o);
        setPo(o.poNumber ?? "");
        setInitial(loaded);
        setRows(loaded);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load the order"));
  }, [orderId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!order) return;
    const units = rows
      .filter((r, i) => FIELDS.some((f) => r[f.key].trim() !== initial[i][f.key]))
      .map(({ title: _title, ...unit }) => unit);
    const poChanged = po.trim() !== (order.poNumber ?? "");
    if (!poChanged && units.length === 0) return onClose();
    setSaving(true);
    setError(null);
    try {
      await api(`/orders/${orderId}`, { method: "PATCH", body: JSON.stringify({ ...(poChanged && { poNumber: po.trim() }), ...(units.length > 0 && { units }) }) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the order");
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" style={{ maxWidth: "46rem" }} role="dialog" aria-labelledby="order-edit-title" onClick={(e) => e.stopPropagation()} data-testid="order-edit-modal">
        <div className="mb-4 flex items-center justify-between">
          <h3 id="order-edit-title" className="text-lg font-semibold">Edit order {order?.orderNumber ?? ""}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">✕</button>
        </div>
        {!order && !error && <p className="text-sm text-gray-500">Loading…</p>}
        {order && (
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-sm font-medium text-gray-700">
              PO number
              <input className="field mt-1 w-full" maxLength={60} required={order.poNumber !== null} value={po} onChange={(e) => setPo(e.target.value)} data-testid="order-edit-po" />
            </label>
            {rows.map((r, i) => (
              <fieldset key={r.id} className="rounded-lg border border-gray-200 p-3" data-testid={`order-edit-unit-${i}`}>
                <legend className="px-1 text-xs font-semibold text-gray-600">{r.title}</legend>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {FIELDS.map((f) => (
                    <label key={f.key} className="block text-xs text-gray-600">
                      {f.label}
                      <input className="field mt-1 w-full" maxLength={120} value={r[f.key]} onChange={(e) => setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, [f.key]: e.target.value } : x)))} data-testid={`order-edit-unit-${i}-${f.key}`} />
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <p className="text-xs text-gray-500">KVA comes from the item: set it in Items, then Edit. Quantities, prices and serial numbers are not changed here.</p>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert" data-testid="order-edit-error">{error}</p>}
            <div className="flex justify-end gap-3">
              <button type="button" onClick={onClose} className="rounded-lg border border-gray-300 px-5 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</button>
              <button type="submit" disabled={saving} className="btn-primary px-5 py-2 text-sm font-semibold" data-testid="order-edit-save">{saving ? "Saving…" : "Save changes"}</button>
            </div>
          </form>
        )}
        {!order && error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" role="alert">{error}</p>}
      </div>
    </div>
  );
}
