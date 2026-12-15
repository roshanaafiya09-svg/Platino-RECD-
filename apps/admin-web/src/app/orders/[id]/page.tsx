"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { api } from "@/lib/apiClient";
import { mobileOrNone } from "@/lib/contactDisplay";
import { useAuth } from "@/components/AuthContext";
import { apiErrorMessage } from "@/lib/apiError";
import { formatOptionalDate, formatOptionalRupees } from "@/lib/format";
import { paiseToRupees, toHundredths } from "@recd/shared";
import { recordedAmounts, recordedOrderTotals } from "@/lib/orderItems";

/** Calculated amounts (paise) with exactly two decimals; "—" when the order does not record what they need. */
const formatPaise = (paise: bigint | null) => (paise === null ? "—" : `₹${paiseToRupees(paise).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

interface OtherSite {
  id: string;
  address: string | null;
  companyName: string | null;
  gpsLat: string | null;
  gpsLng: string | null;
  currentStage: { label: string };
  order: { orderNumber: string };
}

interface OrderDetail {
  id: string;
  orderNumber: string;
  quantity: number;
  value: string | null;
  orderDate: string | null;
  promisedDeliveryDate: string | null;
  actualDispatchDate: string | null;
  plannedExhaustHookupType: string | null;
  poNumber: string | null;
  poDate: string | null;
  poDuplicateFlag: boolean;
  units: Array<{
    id: string; serialNo: string | null; status: string; product: { name: string; model: string };
    /** The order item the unit belongs to: null = the order's own (first) item, otherwise the id of one of `lineItems`. */
    lineItemId: string | null;
    /** Typed on the New Order form: this unit's RECD details and its own DG details (null = not entered). */
    recdModelNo: string | null; recdUnitName: string | null; dgSerialNo: string | null; dgModelNo: string | null; dgMake: string | null;
  }>;
  customer: {
    id: string;
    name: string;
    address: string | null;
    gstin: string | null;
    contacts: { name: string; phone: string | null; email: string | null }[];
  };
  product: { name: string; model: string; ratingSpec: string | null; capacityKva: string | null };
  /** Value of the order's own (first) item row; null on orders made before item values. `value` is the Total Base Value. */
  itemValue: string | null;
  /** Price per unit and GST % of the first item row; null on orders made before they were recorded. */
  unitRate: string | null;
  gstPercent: string | null;
  lineItems: Array<{ id: string; quantity: number; value: string | null; unitRate: string | null; gstPercent: string | null; product: { name: string; model: string; capacityKva?: string | null } }>;
  salesEngineer: { name: string } | null;
  site: {
    id: string;
    address: string | null;
    companyName: string | null;
    gpsLat: string | null;
    gpsLng: string | null;
    /** The single DG values of an older order (before DG details were per unit): shown for a unit that has none of its own. */
    dgSerialNo: string | null;
    dgModel: string | null;
    dgMake: string | null;
    currentStage: { label: string };
    assignedEngineer: { name: string } | null;
    vendor: { name: string } | null;
  } | null;
  otherCustomerSites: OtherSite[];
}

function mapsUrl(address: string | null, lat: string | null, lng: string | null): string | null {
  if (lat && lng) return `https://www.google.com/maps?q=${lat},${lng}`;
  if (address) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  return null;
}

export default function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("manage_orders");
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pendingSerials, setPendingSerials] = useState<Record<string, string>>({});
  const [savingUnitId, setSavingUnitId] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!id) return;
    setError(null);
    api<OrderDetail>(`/orders/${id}`).then(setOrder).catch((e) => setError(e instanceof Error ? e.message : "Failed to load order"));
  }, [id]);

  useEffect(load, [load]);

  async function deleteOrder() {
    if (!order) return;
    if (!window.confirm(`Delete order ${order.orderNumber}? This also removes its site and cannot be undone.`)) return;
    setDeleting(true);
    setError(null);
    try {
      await api(`/orders/${id}`, { method: "DELETE" });
      router.push("/orders");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete order");
      setDeleting(false);
    }
  }

  async function saveSerial(unitId: string) {
    const serialNo = (pendingSerials[unitId] ?? "").trim();
    if (!serialNo) return;
    setSavingUnitId(unitId);
    setError(null);
    try {
      await api(`/recd-units/${unitId}/serial`, { method: "PUT", body: JSON.stringify({ serialNo }) });
      setPendingSerials((p) => ({ ...p, [unitId]: "" }));
      load();
    } catch (err) {
      setError(apiErrorMessage(err, "Failed to save serial number"));
    } finally {
      setSavingUnitId(null);
    }
  }

  if (error && !order) return <p className="text-sm text-red-600">{error}</p>;
  if (!order) return <p className="text-sm text-gray-500">Loading...</p>;

  // GST and net amounts are not stored: see recordedAmounts (shared with the Orders list).
  const itemRows = [
    { id: "primary", quantity: order.quantity, value: order.itemValue, unitRate: order.unitRate, gstPercent: order.gstPercent, product: order.product },
    ...order.lineItems,
  ].map((row) => ({ ...row, ...recordedAmounts(row.value, row.gstPercent) }));
  const totals = recordedOrderTotals(order);
  // The physical units of each item, in the order the items were entered: the order's own item first (units without a line item), then each extra row.
  const unitGroups = [
    { id: "primary", product: order.product, quantity: order.quantity, units: order.units.filter((u) => !u.lineItemId) },
    ...order.lineItems.map((li) => ({ id: li.id, product: li.product, quantity: li.quantity, units: order.units.filter((u) => u.lineItemId === li.id) })),
  ];

  const contact = order.customer.contacts[0];
  const siteMap = order.site ? mapsUrl(order.site.address, order.site.gpsLat, order.site.gpsLng) : null;

  return (
    <div className="space-y-6 max-w-4xl" data-testid="order-detail-page">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Link href="/orders" className="text-xs font-medium text-gray-400 hover:text-gray-600">← Orders</Link>
          </div>
          <h1 className="text-xl sm:text-2xl font-semibold" style={{ color: "var(--text-heading)" }}>{order.orderNumber}</h1>
          <p className="text-sm text-gray-500">
            {order.customer.name} · Placed {formatOptionalDate(order.orderDate)}
            {order.salesEngineer && <> · Sales: {order.salesEngineer.name}</>}
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={deleteOrder}
            disabled={deleting}
            className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
          >
            {deleting ? "Deleting…" : "Delete order"}
          </button>
        )}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">{error}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <section className="card p-5 space-y-2">
          <h2 className="text-sm font-semibold">Customer</h2>
          <p className="text-sm text-gray-700">{order.customer.name}</p>
          <p className="text-sm text-gray-500 whitespace-pre-line">{order.customer.address ?? "No address on file"}</p>
          {order.customer.gstin && <p className="text-xs text-gray-400">GSTIN: {order.customer.gstin}</p>}
          {contact && (
            <p className="text-xs text-gray-500 pt-1">
              Contact: {contact.name} · {mobileOrNone(contact.phone)}{contact.email && <> · {contact.email}</>}
            </p>
          )}
        </section>

        <section className="card p-5 space-y-2 sm:col-span-2">
          <h2 className="text-sm font-semibold">Product</h2>
          <p className="text-sm text-gray-700">{order.product.name} ({order.product.model})</p>
          {order.product.ratingSpec && <p className="text-xs text-gray-500">{order.product.ratingSpec}</p>}
          {/* Every item row of this order (one order, one PO): the order's own item first, then its additional rows. */}
          <div className="pt-2 border-t border-gray-100" data-testid="order-detail-items">
            <p className="text-xs text-gray-500 mb-1">Items on this order</p>
            <div className="overflow-x-auto [container-type:inline-size]">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-gray-500">
                    <th className="py-1 pr-3 font-medium">#</th>
                    <th className="py-1 pr-3 font-medium">Quantity (Nos.)</th>
                    <th className="py-1 pr-3 font-medium">Item / Product details</th>
                    <th className="py-1 pr-3 text-right font-medium">Unit Rate</th>
                    <th className="py-1 pr-3 text-right font-medium">Amount (Base Value)</th>
                    <th className="py-1 pr-3 text-right font-medium">GST %</th>
                    <th className="py-1 pr-3 text-right font-medium">GST Amount</th>
                    <th className="py-1 text-right font-medium">Total Net Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {itemRows.map((row, i) => {
                    // This item's own physical units (item 1 = units with no line item; later items = their own line item id).
                    const g = unitGroups[i];
                    const gi = i;
                    const kva = Number(g.product.capacityKva);
                    return (
                    <Fragment key={row.id}>
                    <tr className="border-t border-gray-100 text-gray-700" data-testid={`order-detail-item-${i}`}>
                      <td className="py-1.5 pr-3 text-gray-400">{i + 1}</td>
                      <td className="py-1.5 pr-3">{row.quantity}</td>
                      <td className="py-1.5 pr-3">{row.product.name} ({row.product.model})</td>
                      <td className="py-1.5 pr-3 text-right whitespace-nowrap" data-testid={`order-detail-item-unit-rate-${i}`}>{formatPaise(toHundredths(row.unitRate))}</td>
                      <td className="py-1.5 pr-3 text-right whitespace-nowrap" data-testid={`order-detail-item-value-${i}`}>{formatPaise(toHundredths(row.value))}</td>
                      <td className="py-1.5 pr-3 text-right whitespace-nowrap" data-testid={`order-detail-item-gst-percent-${i}`}>{row.gstPercent === null ? "—" : `${Number(row.gstPercent)}%`}</td>
                      <td className="py-1.5 pr-3 text-right whitespace-nowrap" data-testid={`order-detail-item-gst-amount-${i}`}>{formatPaise(row.gst)}</td>
                      <td className="py-1.5 text-right whitespace-nowrap" data-testid={`order-detail-item-net-amount-${i}`}>{formatPaise(row.net)}</td>
                    </tr>
                    {/* The equipment table of THIS item, directly under it (always rendered; it scrolls sideways inside the card). */}
                    <tr>
                      <td colSpan={8} className="pb-4 pt-1">
                        <div className="sticky left-0 w-[100cqw]">
                    <div className="space-y-2" data-testid={`order-unit-group-${gi}`}>
                      <p className="text-xs font-semibold uppercase tracking-wide text-gray-600">
                        Item {gi + 1}
                        <span className="ml-2 font-normal normal-case tracking-normal text-gray-500">{g.product.name} ({g.product.model}) · quantity {g.quantity}</span>
                      </p>
                      {g.units.length === 0 && <p className="text-xs text-gray-500" data-testid="order-unit-group-empty">No unit records are saved for this item (quantity {g.quantity}).</p>}
                      {g.units.length > 0 && g.units.length !== g.quantity && (
                        <p className="text-xs text-gray-500">{g.units.length} unit record{g.units.length === 1 ? "" : "s"} saved for a quantity of {g.quantity}.</p>
                      )}
                      {/* The table is always shown (never hidden because values are blank). */}
                      <div className="overflow-x-auto" data-testid={`order-unit-table-${gi}`}>
                        <table className="w-full min-w-[840px] border-collapse text-xs">
                          <thead>
                            <tr className="bg-gray-50 text-left text-gray-500">
                              <th className="w-16 border border-gray-200 px-2 py-2 text-right font-medium">KVA</th>
                              <th className="border border-gray-200 px-2 py-2 font-medium">RECD Serial No.</th>
                              <th className="border border-gray-200 px-2 py-2 font-medium">RECD Unit</th>
                              <th className="border border-gray-200 px-2 py-2 font-medium">RECD Model No.</th>
                              <th className="border border-gray-200 px-2 py-2 font-medium">DG Make</th>
                              <th className="border border-gray-200 px-2 py-2 font-medium">DG Serial No.</th>
                              <th className="border border-gray-200 px-2 py-2 font-medium">DG Model No.</th>
                            </tr>
                          </thead>
                          <tbody>
                            {g.units.map((u) => {
                              // The unit's own DG details; an older unit (from before they were per unit) falls back to its order's single DG values.
                              const dg = { make: u.dgMake ?? order.site?.dgMake ?? null, model: u.dgModelNo ?? order.site?.dgModel ?? null, serial: u.dgSerialNo ?? order.site?.dgSerialNo ?? null };
                              return (
                                <tr key={u.id} data-testid="order-unit">
                                  <td className="border border-gray-200 px-2 py-1.5 text-right text-gray-700">{kva > 0 ? kva.toLocaleString("en-IN") : "—"}</td>
                                  <td className="border border-gray-200 px-2 py-1.5">
                                    {u.serialNo ? (
                                      <span className="font-mono font-semibold">{u.serialNo}</span>
                                    ) : canManage ? (
                                      <span className="flex flex-wrap items-center gap-2">
                                        <span className="badge badge-accent">serial pending</span>
                                        <input
                                          className="field font-mono text-xs w-40"
                                          placeholder="Enter serial no."
                                          value={pendingSerials[u.id] ?? ""}
                                          onChange={(e) => setPendingSerials((p) => ({ ...p, [u.id]: e.target.value }))}
                                        />
                                        <button
                                          type="button"
                                          disabled={savingUnitId === u.id || !(pendingSerials[u.id] ?? "").trim()}
                                          onClick={() => saveSerial(u.id)}
                                          className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
                                        >
                                          {savingUnitId === u.id ? "Saving…" : "Save"}
                                        </button>
                                      </span>
                                    ) : (
                                      <span className="badge badge-accent">serial pending</span>
                                    )}
                                  </td>
                                  <td className="border border-gray-200 px-2 py-1.5 break-words" data-testid="order-unit-name">{u.recdUnitName || "—"}</td>
                                  <td className="border border-gray-200 px-2 py-1.5 break-words" data-testid="order-unit-model">{u.recdModelNo || "—"}</td>
                                  <td className="border border-gray-200 px-2 py-1.5 break-words">{dg.make || "—"}</td>
                                  <td className="border border-gray-200 px-2 py-1.5 font-mono break-words">{dg.serial || "—"}</td>
                                  <td className="border border-gray-200 px-2 py-1.5 break-words">{dg.model || "—"}</td>
                                </tr>
                              );
                            })}
                            {/* An older item can have fewer unit records than its quantity: the missing lines stay visible, empty, so the table always shows the quantity. */}
                            {Array.from({ length: Math.max(0, g.quantity - g.units.length) }, (_, mi) => (
                              <tr key={`missing-${mi}`} data-testid="order-unit-missing">
                                <td className="border border-gray-200 px-2 py-1.5 text-right text-gray-700">{kva > 0 ? kva.toLocaleString("en-IN") : "—"}</td>
                                <td className="border border-gray-200 px-2 py-1.5 text-gray-400">no unit record</td>
                                {[0, 1, 2, 3, 4].map((c) => <td key={c} className="border border-gray-200 px-2 py-1.5 text-gray-400">—</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                        </div>
                      </td>
                    </tr>
                    </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <div className="data-card-row">
            <span className="label">Total quantity</span>
            <span className="value font-semibold" data-testid="order-detail-total-quantity">{order.quantity + order.lineItems.reduce((sum, li) => sum + li.quantity, 0)}</span>
          </div>
          <div className="data-card-row">
            <span className="label">Total Amount</span>
            <span className="value font-semibold" data-testid="order-detail-total-base-value">{formatOptionalRupees(order.value)}</span>
          </div>
          <div className="data-card-row">
            <span className="label">Total GST</span>
            <span className="value font-semibold" data-testid="order-detail-total-gst">{formatPaise(totals.gst)}</span>
          </div>
          <div className="data-card-row">
            <span className="label">Total Net Amount</span>
            <span className="value font-semibold" data-testid="order-detail-total-net">{formatPaise(totals.net)}</span>
          </div>
          {(order.itemValue === null || order.lineItems.some((li) => li.value === null)) && (
            <p className="text-xs text-gray-500">Not every item has a recorded value, so this is the value recorded on the order, not a sum of the items.</p>
          )}
        </section>

        <section className="card p-5 space-y-2">
          <h2 className="text-sm font-semibold">Dates</h2>
          <div className="data-card-row">
            <span className="label">Order date</span>
            <span className="value">{formatOptionalDate(order.orderDate)}</span>
          </div>
          <div className="data-card-row">
            <span className="label">Promised delivery</span>
            <span className="value">{order.promisedDeliveryDate ? new Date(order.promisedDeliveryDate).toLocaleDateString() : "-"}</span>
          </div>
          <div className="data-card-row">
            <span className="label">Actual dispatch</span>
            <span className="value">{order.actualDispatchDate ? new Date(order.actualDispatchDate).toLocaleDateString() : "-"}</span>
          </div>
          <div className="data-card-row">
            <span className="label">Customer PO</span>
            <span className="value" data-testid="order-po">
              {order.poNumber ?? "—"}
              {order.poDuplicateFlag && <span className="badge badge-accent ml-2" title="Created as a duplicate PO by an admin">duplicate PO</span>}
            </span>
          </div>
          {order.poDate && (
            <div className="data-card-row">
              <span className="label">PO date</span>
              <span className="value">{new Date(order.poDate).toLocaleDateString()}</span>
            </div>
          )}
        </section>

        <section className="card p-5 space-y-2">
          <h2 className="text-sm font-semibold">Installation site</h2>
          {order.site ? (
            <>
              <div className="data-card-row">
                <span className="label">Site name</span>
                <span className="value">{order.site.companyName ?? "Not set"}</span>
              </div>
              <div className="data-card-row">
                <span className="label">Stage</span>
                <span className="value">{order.site.currentStage.label}</span>
              </div>
              <div className="data-card-row">
                <span className="label">Engineer</span>
                <span className="value">{order.site.assignedEngineer?.name ?? "Unassigned"}</span>
              </div>
              <div className="data-card-row">
                <span className="label">Vendor</span>
                <span className="value">{order.site.vendor?.name ?? "Internal"}</span>
              </div>
              <p className="text-sm text-gray-500 pt-1 whitespace-pre-line">{order.site.address ?? "No site address on file"}</p>
              <div className="flex flex-wrap gap-3 pt-1">
                <Link href={`/sites/${order.site.id}`} className="btn-primary px-3 py-1.5 text-xs">Open site progress</Link>
                {siteMap && (
                  <a href={siteMap} target="_blank" rel="noreferrer" className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">
                    📍 View on Google Maps
                  </a>
                )}
              </div>
            </>
          ) : (
            <p className="text-sm text-gray-400">No site record.</p>
          )}
        </section>
      </div>

      <section>
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-medium text-gray-600">
            {order.otherCustomerSites.length > 0
              ? `Other sites for ${order.customer.name} (${order.otherCustomerSites.length})`
              : `Sites for ${order.customer.name}`}
          </h2>
          {canManage && (
            <Link
              href={`/orders?customer=${order.customer.id}`}
              className="text-xs font-medium text-[var(--theme-accent)] whitespace-nowrap"
            >
              + Add site
            </Link>
          )}
        </div>
        <p className="mb-3 text-xs text-gray-400">
          A customer can have multiple installation sites - each one gets its own address/location and progress tracking.
        </p>
        {order.otherCustomerSites.length === 0 && (
          <p className="text-sm text-gray-400">No other sites for this customer yet.</p>
        )}
        {order.otherCustomerSites.length > 0 && (
          <div className="cards-mobile sm:grid sm:grid-cols-2 sm:gap-3 sm:space-y-0">
            {order.otherCustomerSites.map((s) => {
              const otherMap = mapsUrl(s.address, s.gpsLat, s.gpsLng);
              return (
                <div key={s.id} className="data-card">
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <Link href={`/sites/${s.id}`} className="font-mono text-xs font-semibold hover:underline" style={{ color: "var(--theme-primary)" }}>
                      {s.order.orderNumber}
                    </Link>
                    <span className="badge badge-accent">{s.currentStage.label}</span>
                  </div>
                  <p className="text-sm font-semibold text-gray-900 truncate">{s.companyName ?? "Unnamed site"}</p>
                  <p className="text-xs text-gray-500 mb-2 truncate">{s.address ?? "No address on file"}</p>
                  {otherMap && (
                    <a href={otherMap} target="_blank" rel="noreferrer" className="text-xs font-medium" style={{ color: "var(--theme-accent)" }}>
                      📍 View on Google Maps
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
