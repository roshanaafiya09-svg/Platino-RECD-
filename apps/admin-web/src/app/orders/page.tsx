"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/apiClient";
import { apiErrorMessage, withoutFieldPrefix } from "@/lib/apiError";
import { cleanMobile, mobileFieldError } from "@/lib/mobileInput";
import { canOverrideDuplicatePo, paiseToRupees } from "@recd/shared";
import { useAuth } from "@/components/AuthContext";
import { DataTable } from "@/components/DataTable";
import { UnitEquipmentTable } from "@/components/UnitEquipmentTable";
import { editBody, formFromOrder, isCorrectingSerial, resizeSavedUnits, type EditableOrder, type OrderFormState } from "@/lib/orderEditForm";
import { formatOptionalRupees } from "@/lib/format";
import { autofillKva, itemKva, resizeUnitsWithKva, hsnSacLabel, itemRowsProblem, newItemRow, parseQuantity, recordedOrderTotals, rowAmounts, toOrderItems, totalBaseValue, totalGst, totalNet, totalQuantity, unitEquipmentLines, unitHasData, unitsLostByResize, type ItemRow, type UnitEquipmentLine, type UnitRow } from "@/lib/orderItems";

type ListProduct = { name: string; model: string; hsnSacType?: string | null; hsnSacNo?: string | null; capacityKva?: string | number | null };

interface OrderRow {
  id: string;
  orderNumber: string;
  value: string | null;
  /** Saved value and GST % of the first item row (null on older orders). */
  itemValue: string | null;
  gstPercent: string | null;
  customer: { name: string };
  product: ListProduct;
  lineItems: { id: string; value: string | null; gstPercent: string | null; product: ListProduct }[];
  site: { companyName: string | null; currentStage: { label: string }; dgMake: string | null; dgModel: string | null; dgSerialNo: string | null } | null;
  poNumber: string | null;
  poDuplicateFlag: boolean;
  units: {
    id: string;
    kva: string | null;
    serialNo: string | null;
    lineItemId: string | null;
    recdUnitName: string | null;
    recdModelNo: string | null;
    dgMake: string | null;
    dgSerialNo: string | null;
    dgModelNo: string | null;
  }[];
}

/** The five equipment columns of the Orders list (KVA and RECD Unit are one column: the item's kVA, or the typed RECD Unit when the item has none): one line per physical unit, in item order; the same units line up across columns. */
const EQUIPMENT_COLUMNS: { key: string; label: string; align?: "right"; pick: (l: UnitEquipmentLine) => string }[] = [
  { key: "unitKva", label: "KVA", align: "right", pick: (l) => (l.kva === "—" ? l.unitName : l.kva) },
  { key: "unitModel", label: "RECD Model No.", pick: (l) => l.modelNo },
  { key: "unitDgMake", label: "DG Make", pick: (l) => l.dgMake },
  { key: "unitDgSerial", label: "DG Serial No.", pick: (l) => l.dgSerialNo },
  { key: "unitDgModel", label: "DG Model No.", pick: (l) => l.dgModelNo },
];

/** All RECDs on this order - the base product plus any extra units added as line items
 * (the "add another RECD unit -> same order" path) - see the identical Sites-page fix. */
function allProducts(o: OrderRow): ListProduct[] {
  return [o.product, ...o.lineItems.map((li) => li.product)];
}

/** Each different HSN/SAC code on the order, in item order; "—" stands for item(s) whose product has none. */
const orderHsnCodes = (o: OrderRow) => Array.from(new Set(allProducts(o).map((p) => hsnSacLabel(p) || "—")));

/** Plain amount for filtering and printing ("82600.00"), "—" when not recorded. */
const plainAmount = (paise: bigint | null) => (paise === null ? "—" : paiseToRupees(paise).toFixed(2));

interface Customer {
  id: string;
  name: string;
  contacts: { id: string; name: string; phone: string | null }[];
}

/** New Order amounts as rupees with exactly two decimals ("₹1,15,000.50", "₹45,000.00"). Display only. */
const formatTotalAmount = (total: number) => `₹${total.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatPaise = (paise: bigint | null) => (paise === null ? "—" : formatTotalAmount(paiseToRupees(paise)));

interface Product {
  id: string;
  name: string;
  model: string;
  /** Catalogue fields (all optional); shown read-only in the Items table. */
  itemCode?: string | null;
  hsnSacType?: string | null;
  hsnSacNo?: string | null;
  /** The catalogue capacity (kVA): repeated on every unit row of an item of this product. */
  capacityKva?: string | number | null;
}

const EXHAUST_OPTIONS = [
  { value: "replace_existing_silencer", label: "Replace existing silencer with RECD" },
  { value: "add_after_existing_exhaust", label: "Add RECD after existing exhaust" },
];

const today = () => new Date().toISOString().slice(0, 10);

export default function OrdersPage() {
  return (
    <Suspense fallback={null}>
      <OrdersPageInner />
    </Suspense>
  );
}

function OrdersPageInner() {
  const { hasPermission, user } = useAuth();
  // Same role list the API enforces; hiding the box is a convenience only - POST /orders still decides.
  const canOverridePo = canOverrideDuplicatePo(user?.role.key);
  const canManage = hasPermission("manage_orders");
  const searchParams = useSearchParams();
  const addSiteForCustomerId = searchParams.get("customer");

  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [open, setOpen] = useState(false);
  // Edit order IS the New Order form, filled with a saved order: `editing` holds that order and the form state it was loaded as.
  const [editing, setEditing] = useState<{ order: EditableOrder; initial: OrderFormState } | null>(null);
  const [serialReason, setSerialReason] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [newCustomer, setNewCustomer] = useState(false);
  const [newProduct, setNewProduct] = useState(false);
  const [form, setForm] = useState({
    customerId: "",
    customerName: "",
    customerAddress: "",
    contactName: "",
    contactPhone: "",
    contactEmail: "",
    productName: "",
    productModel: "",
    productRatingSpec: "",
    orderDate: today(),
    plannedExhaustHookupType: EXHAUST_OPTIONS[0].value,
    poNumber: "",
    poDate: "",
    allowDuplicatePo: false,
  });
  // The item rows of ONE order (one PO): row 1 becomes the order's own item, the others its extra line items. Every item has its OWN unit table with one line per
  // physical unit (as many lines as its quantity); each line holds that unit's serial and RECD / DG details, all optional.
  const [items, setItems] = useState<ItemRow[]>([newItemRow(1)]);
  const totalQty = totalQuantity(items);
  const savedRow = (r: ItemRow) => editing?.initial.items.find((x) => r.savedId !== undefined && x.savedId === r.savedId);
  // A half-typed New Order is set aside while an existing order is open, and put back afterwards.
  const draft = useRef<{ form: typeof form; items: ItemRow[]; newCustomer: boolean; newProduct: boolean } | null>(null);
  async function openEdit(id: string) {
    try {
      const order = await api<EditableOrder>(`/orders/${id}`);
      const initial = formFromOrder(order);
      draft.current = { form, items, newCustomer, newProduct };
      setForm((f) => ({ ...f, ...initial.head, allowDuplicatePo: false }));
      // Edit gets the same KVA automation: a saved unit whose KVA is blank is filled from its item (saved only when the person saves the edit).
      setItems(initial.items.map((r) => ({ ...r, units: autofillKva(r.units, null, itemKva(products.find((pr) => pr.id === r.productId))) })));
      setNewCustomer(false);
      setNewProduct(false);
      setSerialReason("");
      setFormError(null);
      setEditing({ order, initial });
      setOpen(true);
    } catch (err) {
      window.alert(apiErrorMessage(err, "Failed to load the order"));
    }
  }
  function closeForm() {
    setOpen(false);
    if (!editing) return;
    setEditing(null);
    setFormError(null);
    if (draft.current) {
      setForm(draft.current.form);
      setItems(draft.current.items);
      setNewCustomer(draft.current.newCustomer);
      setNewProduct(draft.current.newProduct);
    }
  }
  const autoKvaOf = (r: ItemRow) => itemKva(products.find((pr) => pr.id === r.productId));
  const hasUnitData = (r: ItemRow) => r.units.some((u) => unitHasData(u, autoKvaOf(r)));
  function updateItem(key: number, patch: Partial<ItemRow>) {
    setItems((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }
  /** Choosing an item fills the KVA of its units (New Order and Edit Order alike) from the item's KVA; a KVA the person typed is kept. */
  function chooseProduct(key: number, productId: string) {
    setItems((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        const capacityOf = (id: string) => itemKva(products.find((pr) => pr.id === id));
        return { ...r, productId, units: autofillKva(r.units, capacityOf(r.productId), capacityOf(productId)) };
      }),
    );
  }
  /** A quantity change adds or removes unit lines of THAT item only. Lines that hold typed details are never dropped without asking. */
  function changeQuantity(key: number, text: string) {
    const idx = items.findIndex((r) => r.key === key);
    const row = items[idx];
    const n = parseQuantity(text);
    const saved = savedRow(row);
    if (saved && n !== null) {
      // A saved item: units that have a serial number stay.
      setFormError(null);
      const units = resizeSavedUnits(row.units, saved.units, n);
      if (!units) return setFormError(`Item ${idx + 1}: the quantity cannot go below the number of units that already have a serial number.`);
      const lost = row.units.filter((u) => !units.includes(u) && unitHasData(u, autoKvaOf(row))).length;
      if (lost > 0 && !window.confirm(`Item ${idx + 1}: reducing the quantity to ${n} removes ${lost} unit${lost > 1 ? "s" : ""} with equipment details. Continue?`)) return;
      return updateItem(key, { quantity: text, units });
    }
    if (n !== null && n < row.units.length) {
      const lost = unitsLostByResize(row.units, n, autoKvaOf(row));
      if (lost > 0 && !window.confirm(`Item ${idx + 1}: reducing the quantity to ${n} removes unit line${row.units.length - n > 1 ? "s" : ""} ${n + 1}-${row.units.length}, which hold details you entered for ${lost} unit${lost > 1 ? "s" : ""}. Discard those details?`)) return;
    }
    // While the box is empty or not a valid quantity the lines stay as they are.
    setItems((prev) => prev.map((r) => (r.key === key ? { ...r, quantity: text, units: n === null ? r.units : resizeUnitsWithKva(r.units, n, itemKva(products.find((pr) => pr.id === r.productId))) } : r)));
  }
  function setUnit(key: number, ui: number, patch: Partial<UnitRow>) {
    setItems((prev) => prev.map((r) => (r.key === key ? { ...r, units: r.units.map((u, i) => (i === ui ? { ...u, ...patch } : u)) } : r)));
  }
  function addItem() {
    setItems((prev) => [...prev, newItemRow(Math.max(0, ...prev.map((r) => r.key)) + 1)]);
  }
  function removeItem(key: number) {
    if (items.length <= 1) return;
    const idx = items.findIndex((r) => r.key === key);
    if (savedRow(items[idx])?.units.some((u) => u.serial)) return setFormError(`Item ${idx + 1} cannot be removed: its units already have a serial number.`);
    if (hasUnitData(items[idx]) && !window.confirm(`Remove item ${idx + 1}? The unit details you entered for it will be discarded.`)) return;
    setItems((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  }
  function load() {
    api<OrderRow[]>("/orders").then(setOrders).catch((err) => setError(err instanceof Error ? err.message : "Failed to load orders"));
    if (canManage) {
      api<Customer[]>("/customers").then(setCustomers).catch(() => {});
      api<Product[]>("/meta/products").then(setProducts).catch(() => {});
    }
  }

  useEffect(load, [canManage]);

  async function deleteOrder(o: OrderRow) {
    if (!window.confirm(`Delete order ${o.orderNumber}? This also removes its site and cannot be undone.`)) return;
    setDeletingId(o.id);
    try {
      await api(`/orders/${o.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Failed to delete order");
    } finally {
      setDeletingId(null);
    }
  }

  const rowActions = (o: OrderRow) => (
    <span className="whitespace-nowrap">
      <button type="button" onClick={() => openEdit(o.id)} className="mr-3 text-sm font-medium text-blue-600 hover:text-blue-800" data-testid={`order-edit-${o.orderNumber}`}>
        Edit
      </button>
      <button type="button" onClick={() => deleteOrder(o)} disabled={deletingId === o.id} className="text-sm font-medium text-red-600 hover:text-red-800 disabled:opacity-50" data-testid={`order-delete-${o.orderNumber}`}>
        {deletingId === o.id ? "Deleting…" : "Delete"}
      </button>
    </span>
  );

  // Arriving from an order/customer's "Add site" link - prefill and open the modal
  // instead of making the user re-pick the customer from the dropdown.
  useEffect(() => {
    if (addSiteForCustomerId && customers.some((c) => c.id === addSiteForCustomerId)) {
      setForm((f) => ({ ...f, customerId: addSiteForCustomerId }));
      setOpen(true);
    }
  }, [addSiteForCustomerId, customers]);

  const addSiteForCustomer = addSiteForCustomerId ? customers.find((c) => c.id === addSiteForCustomerId) : undefined;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    // Records created by THIS attempt only; if the order is then refused they are removed again, so a failed order leaves no orphan customer / product
    // behind (and a retry does not pile up duplicates).
    let createdCustomerId: string | null = null;
    let createdProductId: string | null = null;
    try {
      let customerId = form.customerId;
      let body: Record<string, unknown> = {};
      if (newCustomer) {
        const phoneError = mobileFieldError(form.contactPhone);
        if (phoneError) throw new Error(phoneError);
        const created = await api<{ id: string }>("/customers", {
          method: "POST",
          body: JSON.stringify({
            name: form.customerName,
            address: form.customerAddress || undefined,
            contactName: form.contactName,
            contactPhone: cleanMobile(form.contactPhone),
            contactEmail: form.contactEmail || undefined,
          }),
        });
        customerId = created.id;
        createdCustomerId = created.id;
      }
      if (!customerId) throw new Error("Please choose or create a customer");

      // Item 1 may be a brand-new product (as before); every other row picks an existing one.
      let firstProductId = items[0].productId;
      if (newProduct) {
        const created = await api<{ id: string }>("/products", {
          method: "POST",
          body: JSON.stringify({
            name: form.productName,
            model: form.productModel,
            ratingSpec: form.productRatingSpec || undefined,
          }),
        });
        firstProductId = created.id;
        createdProductId = created.id;
      }
      if (editing) {
        const { orderDate, plannedExhaustHookupType, poNumber, poDate } = form;
        body = editBody(editing.initial, { customerId, orderDate, plannedExhaustHookupType, poNumber, poDate }, items, firstProductId, serialReason);
        if (canOverridePo && form.allowDuplicatePo && (body.customerId || body.poNumber)) body.allowDuplicatePo = true;
        // Saved on the SAME order; nothing new is created.
        if (Object.keys(body).length) await api(`/orders/${editing.order.id}`, { method: "PATCH", body: JSON.stringify(body) });
        closeForm();
        load();
        return;
      }
      const problem = itemRowsProblem(items, firstProductId);
      if (problem) throw new Error(problem);
      const { first, rest } = toOrderItems(items, firstProductId);

      await api("/orders", {
        method: "POST",
        body: JSON.stringify({
          customerId,
          productId: first.productId,
          quantity: first.quantity,
          // Each row's own value; the API adds them up into the order's Total Base Value.
          itemValue: first.value,
          unitRate: first.unitRate,
          gstPercent: first.gstPercent,
          poNumber: form.poNumber.trim(),
          poDate: form.poDate ? new Date(form.poDate).toISOString() : undefined,
          allowDuplicatePo: (canOverridePo && form.allowDuplicatePo) || undefined,
          recdSerials: first.recdSerials,
          recdUnitDetails: first.recdUnitDetails,
          // The other rows are saved under this SAME order and PO number.
          extraItems: rest.length ? rest : undefined,
          orderDate: new Date(form.orderDate).toISOString(),
          plannedExhaustHookupType: form.plannedExhaustHookupType,
        }),
      });
      setOpen(false);
      setNewCustomer(false);
      setNewProduct(false);
      setForm((f) => ({
        ...f,
        customerName: "",
        customerAddress: "",
        contactName: "",
        contactPhone: "",
        contactEmail: "",
        productName: "",
        productModel: "",
        productRatingSpec: "",
        poNumber: "",
        poDate: "",
        allowDuplicatePo: false,
      }));
      setItems([newItemRow(1)]);
      load();
    } catch (err) {
      // Best effort and safe: the API refuses to delete a customer / product that has any order, so this can only remove what this attempt made.
      if (createdProductId) await api(`/products/${createdProductId}`, { method: "DELETE" }).catch(() => undefined);
      if (createdCustomerId) await api(`/customers/${createdCustomerId}`, { method: "DELETE" }).catch(() => undefined);
      setFormError(withoutFieldPrefix(apiErrorMessage(err, editing ? "Failed to save the order" : "Failed to create order"), "recdSerials"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-7xl" data-testid="orders-page">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight" style={{ color: "var(--text-heading)" }}>Orders</h1>
          <p className="mt-1 text-sm text-gray-500">Sales orders and their installation progress.</p>
        </div>
        {canManage && (
          <button
            data-testid="orders-new-button"
            onClick={() => setOpen(true)}
            disabled={!!editing}
            className="btn-primary px-4 py-2 text-sm self-start sm:self-auto"
          >
            + New order
          </button>
        )}
      </div>

      {error && <p className="text-sm text-red-600 print:hidden">{error}</p>}

      <DataTable
        storageKey="orders"
        title="Orders"
        rows={orders}
        rowKey={(o) => o.id}
        emptyMessage="No orders yet."
        columns={[
          {
            key: "orderNumber",
            label: "Order #",
            className: "whitespace-nowrap",
            accessor: (o) => o.orderNumber,
            filterType: "text",
            alwaysVisible: true,
            render: (o) => (
              <Link href={`/orders/${o.id}`} className="font-mono text-xs font-semibold hover:underline" style={{ color: "var(--theme-primary)" }}>
                {o.orderNumber}
              </Link>
            ),
          },
          {
            key: "po",
            label: "PO #",
            accessor: (o) => o.poNumber ?? "",
            filterType: "text",
            render: (o) => (
              <span className="whitespace-nowrap">
                {o.poNumber ?? "—"}
                {o.poDuplicateFlag && <span className="badge badge-accent ml-1" title="Created as a duplicate PO by an admin">dup</span>}
              </span>
            ),
          },
          {
            key: "serials",
            label: "RECD serial no.",
            className: "min-w-[12rem]",
            accessorList: (o) => o.units.map((u) => u.serialNo ?? "pending"),
            render: (o) => (
              <span className="font-mono text-xs">
                {o.units.length === 0 ? "—" : o.units.map((u, i) => (
                  <span key={u.id} className={u.serialNo ? "" : "text-amber-600"}>
                    {i > 0 && ", "}{u.serialNo ?? "pending"}
                  </span>
                ))}
              </span>
            ),
          },
          { key: "siteName", label: "Site name", accessor: (o) => o.site?.companyName ?? "", render: (o) => o.site?.companyName ?? "Not set", filterType: "text" },
          { key: "customer", label: "Customer", accessor: (o) => o.customer.name },
          {
            key: "product",
            label: "Product",
            className: "min-w-[16rem]",
            accessorList: (o) => allProducts(o).map((p) => `${p.name} (${p.model})`),
            render: (o) => (
              <>
                {allProducts(o).map((p, i) => (
                  <span key={i}>
                    {i > 0 && ", "}
                    {p.name} ({p.model})
                  </span>
                ))}
              </>
            ),
          },
          {
            key: "hsnSac",
            label: "HSN/SAC",
            accessorList: orderHsnCodes,
            render: (o) => orderHsnCodes(o).map((code) => <span key={code} className="block whitespace-nowrap">{code}</span>),
          },
          {
            key: "value",
            label: "Value",
            align: "right",
            accessor: (o) => Number(o.value),
            filterType: "text",
            render: (o) => <span className="whitespace-nowrap">{formatOptionalRupees(o.value)}</span>,
          },
          {
            key: "gstAmount",
            label: "GST Amount",
            align: "right",
            accessor: (o) => plainAmount(recordedOrderTotals(o).gst),
            filterType: "text",
            render: (o) => formatPaise(recordedOrderTotals(o).gst),
          },
          {
            key: "netAmount",
            label: "Total Net Amount",
            align: "right",
            accessor: (o) => plainAmount(recordedOrderTotals(o).net),
            filterType: "text",
            render: (o) => formatPaise(recordedOrderTotals(o).net),
          },
          { key: "stage", label: "Current stage", className: "min-w-[8rem]", accessor: (o) => o.site?.currentStage.label ?? "" },
          ...EQUIPMENT_COLUMNS.map((c) => ({
            key: c.key,
            label: c.label,
            align: c.align,
            className: "min-w-[8rem]",
            accessorList: (o: OrderRow) => unitEquipmentLines(o).map(c.pick),
            render: (o: OrderRow) => {
              const lines = unitEquipmentLines(o);
              if (lines.length === 0) return <span className="text-gray-400">—</span>;
              return (
                <span data-testid={`order-${c.key}-${o.orderNumber}`}>
                  {lines.map((l, i) => (
                    <span key={i} className={`block whitespace-nowrap ${i > 0 && l.item !== lines[i - 1].item ? "mt-2" : ""}`}>{c.pick(l)}</span>
                  ))}
                </span>
              );
            },
          })),
          ...(canManage ? [{ key: "actions", label: "Actions", alwaysVisible: true, render: rowActions }] : []),
        ]}
      >
        {(filteredOrders) => (
          <div className="cards-mobile" data-testid="orders-mobile-cards">
            {filteredOrders.length === 0 ? (
              <div className="card p-6 text-center text-sm text-gray-400">
                {orders.length === 0 ? "No orders yet." : "No rows match the current filters."}
              </div>
            ) : (
              filteredOrders.map((o) => (
                <div key={o.id} className="data-card">
                <Link href={`/orders/${o.id}`} className="block" data-testid={`order-card-${o.orderNumber}`}>
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <span className="font-mono text-xs font-semibold text-gray-900">{o.orderNumber}</span>
                    <span className="badge badge-accent">{o.site?.currentStage.label ?? "—"}</span>
                  </div>
                  <p className="text-sm font-semibold text-gray-900 truncate">{o.site?.companyName ?? "Not set"}</p>
                  <p className="text-xs text-gray-500 truncate">{o.customer.name}</p>
                  <p className="text-xs text-gray-500 mb-2 truncate">{allProducts(o).map((p) => `${p.name} (${p.model})`).join(", ")}</p>
                  <div className="data-card-row">
                    <span className="label">Value</span>
                    <span className="value font-semibold">{formatOptionalRupees(o.value)}</span>
                  </div>
                  <div className="data-card-row">
                    <span className="label">HSN/SAC</span>
                    <span className="value">{orderHsnCodes(o).join(", ")}</span>
                  </div>
                  <div className="data-card-row">
                    <span className="label">GST Amount</span>
                    <span className="value">{formatPaise(recordedOrderTotals(o).gst)}</span>
                  </div>
                  <div className="data-card-row">
                    <span className="label">Total Net Amount</span>
                    <span className="value font-semibold">{formatPaise(recordedOrderTotals(o).net)}</span>
                  </div>
                </Link>
                {canManage && <div className="mt-3 flex justify-end border-t border-gray-100 pt-3">{rowActions(o)}</div>}
                </div>
              ))
            )}
          </div>
        )}
      </DataTable>

      {open && (
        <div className="modal-backdrop" onClick={closeForm}>
          <div className="modal-panel" style={{ maxWidth: "72rem" }} onClick={(e) => e.stopPropagation()} data-testid="order-form">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold">{editing ? `Edit order ${editing.order.orderNumber}` : addSiteForCustomer ? `New site for ${addSiteForCustomer.name}` : "New order"}</h3>
              <button onClick={closeForm} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>
            <form onSubmit={submit} className="space-y-4">
              {/* Customer */}
              {addSiteForCustomer && !editing ? (
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Customer</label>
                  <p className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">{addSiteForCustomer.name}</p>
                </div>
              ) : (
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="block text-xs font-medium text-gray-500">Customer</label>
                  <button type="button" onClick={() => setNewCustomer((v) => !v)} className="text-xs font-medium text-[var(--theme-accent)]">
                    {newCustomer ? "Choose existing" : "+ New customer"}
                  </button>
                </div>
                {newCustomer ? (
                  <div className="space-y-2 rounded-lg border border-gray-200 p-3">
                    <input required placeholder="Company name" className="field w-full" value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input required placeholder="Contact name" className="field" value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
                      <input required inputMode="tel" title="10-digit Indian mobile number" placeholder="Contact mobile (login)" className="field" value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} />
                    </div>
                    <input type="email" placeholder="Contact email (optional)" className="field w-full" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} />
                    <textarea placeholder="Address (optional)" rows={2} className="field w-full" value={form.customerAddress} onChange={(e) => setForm({ ...form, customerAddress: e.target.value })} />
                    <p className="text-[11px] text-gray-400">The phone number is what the customer uses to log in with their Order ID.</p>
                  </div>
                ) : (
                  <select required className="field w-full" value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
                    <option value="">Select a customer</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                )}
              </div>
              )}

              {/* Items: ONE order and ONE PO, as many item rows as needed. Row 1 is the order's own item, the rest are its line items. */}
              <div data-testid="order-items">
                <div className="mb-1 flex items-center justify-between">
                  <label className="block text-xs font-medium text-gray-500">Items</label>
                  <button type="button" onClick={() => setNewProduct((v) => !v)} className="text-xs font-medium text-[var(--theme-accent)]">
                    {newProduct ? "Choose existing product (item 1)" : "+ New product (item 1)"}
                  </button>
                </div>
                <div className="overflow-hidden rounded-lg border border-gray-200">
                  {/* Wide table scrolls sideways inside the card on narrow screens instead of breaking the page layout. */}
                  <div className="overflow-x-auto">
                    <div className="min-w-[1070px]">
                      <div className="grid grid-cols-[2rem_5.5rem_minmax(11rem,1fr)_4rem_6.5rem_7rem_5.5rem_4.5rem_6.5rem_7rem_2rem] items-center gap-1.5 bg-gray-50 px-3 py-2 text-xs font-medium text-gray-500">
                        <span>S.No</span>
                        <span>Item Code</span>
                        <span>Item Name</span>
                        <span className="text-right">Qty</span>
                        <span className="text-right">Unit Rate</span>
                        <span className="text-right">Amount (Base Value)</span>
                        <span>HSN/SAC</span>
                        <span className="text-right">GST %</span>
                        <span className="text-right">GST Amount</span>
                        <span className="text-right">Total Net Amount</span>
                        <span className="text-center">Action</span>
                      </div>
                      {items.map((r, idx) => {
                        const picked = products.find((pr) => pr.id === r.productId);
                        const hsn = hsnSacLabel(picked);
                        const amounts = rowAmounts(r);
                        return (
                          <div key={r.key} className="grid grid-cols-[2rem_5.5rem_minmax(11rem,1fr)_4rem_6.5rem_7rem_5.5rem_4.5rem_6.5rem_7rem_2rem] items-start gap-1.5 border-t border-gray-200 px-3 py-2" data-testid={`order-item-row-${idx}`}>
                            <span className="pt-2.5 text-xs text-gray-500">{idx + 1}</span>
                            <span className="pt-2.5 truncate font-mono text-xs font-semibold text-[var(--theme-accent)]" title={picked?.itemCode ?? undefined} data-testid={`order-item-code-${idx}`}>
                              {idx === 0 && newProduct ? "—" : picked?.itemCode || "—"}
                            </span>
                            <div>
                              {idx === 0 && newProduct ? (
                                <div className="space-y-2 rounded-lg border border-gray-200 p-3">
                                  <input required placeholder="Product name" className="field w-full" value={form.productName} onChange={(e) => setForm({ ...form, productName: e.target.value })} />
                                  <input required placeholder="Model (unique)" className="field w-full" value={form.productModel} onChange={(e) => setForm({ ...form, productModel: e.target.value })} />
                                  <input placeholder="Rating spec (optional)" className="field w-full" value={form.productRatingSpec} onChange={(e) => setForm({ ...form, productRatingSpec: e.target.value })} />
                                </div>
                              ) : (
                                <select required aria-label={`Item ${idx + 1} product`} title={picked ? `${picked.name} (${picked.model})` : undefined} className="field w-full" value={r.productId} onChange={(e) => chooseProduct(r.key, e.target.value)} data-testid={`order-item-product-${idx}`}>
                                  <option value="">Select a product</option>
                                  {products.map((pr) => (
                                    <option key={pr.id} value={pr.id}>{pr.name} ({pr.model})</option>
                                  ))}
                                </select>
                              )}
                            </div>
                            <input type="number" required min={1} max={50} aria-label={`Item ${idx + 1} quantity (Nos.)`} className="field w-full text-right" value={r.quantity} onChange={(e) => changeQuantity(r.key, e.target.value)} data-testid={`order-item-qty-${idx}`} />
                            <input type="number" required={!savedRow(r) || savedRow(r)!.unitRate !== ""} min={0} step="0.01" aria-label={`Item ${idx + 1} unit rate (₹)`} className="field w-full text-right" value={r.unitRate} onChange={(e) => updateItem(r.key, { unitRate: e.target.value })} data-testid={`order-item-unit-rate-${idx}`} />
                            <span className="pt-2.5 text-right text-xs font-medium text-gray-700" data-testid={`order-item-value-${idx}`}>{formatPaise(amounts.base)}</span>
                            <span className="pt-2.5 truncate text-xs text-gray-600" title={hsn || undefined} data-testid={`order-item-hsn-${idx}`}>{idx === 0 && newProduct ? "—" : hsn || "—"}</span>
                            <input type="number" required={!savedRow(r) || savedRow(r)!.gstPercent !== ""} min={0} max={100} step="0.01" aria-label={`Item ${idx + 1} GST %`} className="field w-full text-right" value={r.gstPercent} onChange={(e) => updateItem(r.key, { gstPercent: e.target.value })} data-testid={`order-item-gst-percent-${idx}`} />
                            <span className="pt-2.5 text-right text-xs text-gray-700" data-testid={`order-item-gst-amount-${idx}`}>{formatPaise(amounts.gst)}</span>
                            <span className="pt-2.5 text-right text-xs font-semibold text-gray-800" data-testid={`order-item-net-amount-${idx}`}>{formatPaise(amounts.net)}</span>
                            <div className="flex justify-center pt-1.5">
                              {items.length > 1 && (
                                <button type="button" onClick={() => removeItem(r.key)} aria-label={`Remove item ${idx + 1}`} title="Remove this item" className="rounded-md px-2 py-1 text-sm text-red-600 hover:bg-red-50" data-testid={`order-item-remove-${idx}`}>
                                  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6M8.5 9v4M11.5 9v4" /></svg>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 bg-gray-50 px-3 py-2">
                    <button type="button" onClick={addItem} className="text-xs font-semibold text-[var(--theme-accent)]" data-testid="order-add-item">+ Add Item</button>
                    <p className="text-sm font-semibold text-gray-800" data-testid="order-total-quantity">Total Qty: {totalQty}</p>
                    <p className="text-sm font-semibold text-gray-800" data-testid="order-total-base-value">Total Amount: {formatTotalAmount(totalBaseValue(items))}</p>
                    <p className="text-sm font-semibold text-gray-800" data-testid="order-total-gst">Total GST: {formatTotalAmount(totalGst(items))}</p>
                    <p className="text-sm font-semibold text-gray-800" data-testid="order-total-net">Total Net Amount: {formatTotalAmount(totalNet(items))}</p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Order date</label>
                  <input type="date" required={!editing || editing.initial.head.orderDate !== ""} className="field w-full" value={form.orderDate} onChange={(e) => setForm({ ...form, orderDate: e.target.value })} />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Customer PO number</label>
                  <input required={!editing || editing.initial.head.poNumber !== ""} maxLength={60} className="field w-full" value={form.poNumber} onChange={(e) => setForm({ ...form, poNumber: e.target.value })} data-testid="order-po-number" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">PO date (optional)</label>
                  <input type="date" className="field w-full" value={form.poDate} onChange={(e) => setForm({ ...form, poDate: e.target.value })} />
                </div>
              </div>
              {canOverridePo && (
              <label className="flex items-center gap-2 text-xs text-gray-500">
                <input type="checkbox" data-testid="order-allow-duplicate-po" checked={form.allowDuplicatePo} onChange={(e) => setForm({ ...form, allowDuplicatePo: e.target.checked })} />
                Allow a duplicate PO for this customer (the order is flagged)
              </label>
              )}

              {/* Unit details: ONE table per item with ONE line per physical unit (the item's quantity). Every box is optional; a blank serial leaves the unit "serial pending". */}
              <div className="space-y-3" data-testid="order-equipment">
                {items.map((r, ri) => (
                  <UnitEquipmentTable
                    key={r.key}
                    itemIndex={ri}
                    product={ri === 0 && newProduct ? undefined : products.find((pr) => pr.id === r.productId)}
                    units={r.units}
                    onChange={(ui, patch) => setUnit(r.key, ui, patch)}
                  />
                ))}
                <p className="text-[11px] text-gray-400" data-testid="order-total-units">Total physical units: {totalQty}. All of these details are optional; a serial number left blank can be added later from the order. Each physical RECD has its own unique serial number - it can never be reused.</p>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Planned exhaust hookup</label>
                <select className="field w-full" value={form.plannedExhaustHookupType} onChange={(e) => setForm({ ...form, plannedExhaustHookupType: e.target.value })}>
                  {/* An older order may have no hookup recorded, or one that is no longer offered: it stays as it is unless changed. */}
                  {editing && !EXHAUST_OPTIONS.some((o) => o.value === editing.initial.head.plannedExhaustHookupType) && (
                    <option value={editing.initial.head.plannedExhaustHookupType}>{editing.initial.head.plannedExhaustHookupType || "Not set"}</option>
                  )}
                  {EXHAUST_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>

              {editing && isCorrectingSerial(editing.initial.items, items) && (
                <div>
                  <label className="block text-xs font-medium text-gray-500 mb-1">Reason for changing the serial number</label>
                  <input className="field w-full" required minLength={3} maxLength={500} placeholder="e.g. typed wrongly when the order was created" value={serialReason} onChange={(e) => setSerialReason(e.target.value)} data-testid="order-edit-serial-reason" />
                </div>
              )}

              {formError && <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert" data-testid="order-form-error">{formError}</p>}

              <div className="flex justify-end gap-3">
                <button type="button" onClick={closeForm} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors">Cancel</button>
                <button type="submit" disabled={saving} className="btn-primary px-4 py-2 text-sm">{editing ? (saving ? "Saving…" : "Save changes") : saving ? "Creating…" : "Create order"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
