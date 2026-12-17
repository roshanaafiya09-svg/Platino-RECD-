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
const modal = read("apps/admin-web/src/components/EditOrderModal.tsx");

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
  for (const field of ["order-edit-customer", "order-edit-po-date", "order-edit-order-date", "order-edit-exhaust", "-product", "-quantity", "-rate", "-gst", "<UnitEquipmentTable", "order-edit-serial-reason"]) assert.ok(modal.includes(field), field);
  const unit = { id: "u", recdUnitName: "", recdModelNo: "", dgMake: "", dgSerialNo: "", dgModelNo: "" };
  assert.equal(updateOrderSchema.safeParse({ units: [unit] }).success, true);
  assert.equal(updateOrderSchema.safeParse({ units: [{ ...unit, serialNo: "SN-1" }] }).success, true);
  assert.equal(updateOrderSchema.safeParse({ poNumber: "   " }).success, false);
});
