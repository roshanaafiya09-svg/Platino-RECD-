// Orders list: Edit and Delete on every row, for users with manage_orders only. Checked as source (the repo has no component-test runner).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { updateOrderSchema } from "@recd/shared";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8").replace(/\r\n/g, "\n");
const page = read("apps/admin-web/src/app/orders/page.tsx");
const api = read("apps/api/src/routes/orders.ts");
const edit = read("apps/api/src/lib/orderEdit.ts");
import { editBody, formFromOrder, type EditableOrder } from "../src/lib/orderEditForm";

test("Actions is the last column and only exists for manage_orders, on desktop and on the phone cards", () => {
  const at = page.indexOf('key: "actions", label: "Actions"');
  assert.ok(at > page.indexOf("...EQUIPMENT_COLUMNS.map("), "after the equipment columns, at the end of the row");
  assert.match(page, /\.\.\.\(canManage \? \[\{ key: "actions"/);
  assert.match(page, /\{canManage && <div[^>]*>\{rowActions\(o\)\}<\/div>\}/);
});

test("Delete asks first and uses the existing guarded endpoint", () => {
  assert.match(page, /if \(!window\.confirm\(`Delete order \$\{o\.orderNumber\}\?[\s\S]{0,120}return;[\s\S]{0,120}method: "DELETE"/);
});

test("Edit endpoint requires manage_orders, applies the duplicate-PO rule and scopes units to the order", () => {
  const route = api.slice(api.indexOf('ordersRouter.patch("/:id"'), api.indexOf('ordersRouter.post("/:id/line-items"'));
  assert.match(route, /requirePermission\(PERMISSION_KEY\.MANAGE_ORDERS\)/);
  assert.match(route, /editOrder\(orderId, parsed\.data/);
  assert.match(edit, /resolveDuplicatePo\(tx,/);
  assert.match(edit, /where: \{ id, orderId \}/);
});

test("Edit covers customer, dates, items and serials; totals and unknown fields cannot be sent", () => {
  for (const ok of [{ customerId: "x" }, { poDate: null }, { orderDate: "2026-11-02T00:00:00.000Z" }, { items: [{ id: null, quantity: 2, unitRate: 10, gstPercent: 18 }] }]) assert.equal(updateOrderSchema.safeParse(ok).success, true);
  for (const extra of [{ value: 1 }, { quantity: 2 }, { orderNumber: "x" }, { items: [{ id: null, value: 5 }] }]) assert.equal(updateOrderSchema.safeParse(extra).success, false);
  const unit = { id: "u", recdUnitName: "", recdModelNo: "", dgMake: "", dgSerialNo: "", dgModelNo: "" };
  assert.equal(updateOrderSchema.safeParse({ units: [unit] }).success, true);
  assert.equal(updateOrderSchema.safeParse({ units: [{ ...unit, serialNo: "SN-1" }] }).success, true);
  assert.equal(updateOrderSchema.safeParse({ poNumber: "   " }).success, false);
});

test("Edit opens the New Order form itself: one modal, one form, no separate edit component", () => {
  assert.equal(page.includes("EditOrderModal"), false);
  assert.equal((page.match(/className="modal-panel"/g) ?? []).length, 1);
  assert.equal((page.match(/<form onSubmit=/g) ?? []).length, 1);
  assert.match(page, /onClick=\{\(\) => openEdit\(o\.id\)\}/);
  assert.match(page, /if \(editing\) \{[\s\S]{0,700}method: "PATCH"[\s\S]{0,120}return;/, "saving an edit patches the order and never reaches the POST");
});

const saved: EditableOrder = {
  id: "o1", orderNumber: "ORD-1", customerId: "c1", poNumber: "PO-1", poDate: null, orderDate: "2026-11-02T00:00:00.000Z", plannedExhaustHookupType: null,
  productId: "p1", quantity: 2, unitRate: "1000", gstPercent: "18", product: { id: "p1", name: "A", model: "A1" }, site: null,
  lineItems: [{ id: "li1", productId: "p2", quantity: 1, unitRate: "500", gstPercent: "5", product: { id: "p2", name: "B", model: "B1" } }],
  units: [
    { id: "u1", lineItemId: null, serialNo: "SN-1", kva: "250", recdModelNo: "M1", dgMake: "Cummins", dgSerialNo: null, dgModelNo: null },
    { id: "u2", lineItemId: null, serialNo: null, kva: null, recdModelNo: null, dgMake: null, dgSerialNo: null, dgModelNo: null },
    { id: "u3", lineItemId: "li1", serialNo: null, kva: "62.50", recdModelNo: null, dgMake: null, dgSerialNo: null, dgModelNo: null },
  ],
};

test("a saved order fills the form: items, rates and every unit's own values, KVA included", () => {
  const f = formFromOrder(saved);
  assert.deepEqual(f.items.map((r) => [r.savedId, r.productId, r.quantity, r.unitRate, r.gstPercent, r.units.map((u) => [u.id, u.serial, u.kva, u.dgMake])]), [
    [null, "p1", "2", "1000", "18", [["u1", "SN-1", "250", "Cummins"], ["u2", "", "", ""]]],
    ["li1", "p2", "1", "500", "5", [["u3", "", "62.5", ""]]],
  ]);
});

test("saving sends only what changed: nothing for an untouched form, one box for one box", () => {
  const f = formFromOrder(saved);
  assert.deepEqual(editBody(f, f.head, f.items, "p1", ""), {});
  const items = structuredClone(f.items);
  items[0].units[0].kva = "380";
  items[0].units[1].dgMake = "Kirloskar";
  assert.deepEqual(editBody(f, f.head, items, "p1", ""), { units: [{ id: "u1", kva: 380 }, { id: "u2", dgMake: "Kirloskar" }] });
  items[0].units[0].kva = "";
  assert.deepEqual((editBody(f, f.head, items, "p1", "").units as unknown[])[0], { id: "u1", kva: null });
  items[0].units[0].kva = "abc";
  assert.throws(() => editBody(f, f.head, items, "p1", ""), /KVA "abc" is not valid/);
});

test("adding and removing item rows in the form becomes addItems / removeItems on the same order", () => {
  const f = formFromOrder(saved);
  const added = { key: 9, productId: "p3", quantity: "1", unitRate: "10", gstPercent: "0", units: [{ serial: "", kva: "125", unitName: "", model: "", dgMake: "", dgSerial: "", dgModel: "" }] };
  const body = JSON.parse(JSON.stringify(editBody(f, f.head, [f.items[0], added], "p1", "")));
  assert.deepEqual(body, { addItems: [{ productId: "p3", quantity: 1, unitRate: 10, gstPercent: 0, newUnits: [{ kva: 125, serialNo: "" }] }], removeItems: ["li1"] });
  assert.equal(updateOrderSchema.safeParse(body).success, true);
  assert.throws(() => editBody(f, f.head, [f.items[0], f.items[1], { ...added, unitRate: "" }], "p1", ""), /^Error: Item 3: enter the unit rate/);
});
