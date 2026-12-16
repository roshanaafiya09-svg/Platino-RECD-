// Orders list: Edit and Delete on every row, for users with manage_orders only. Checked as source (the repo has no component-test runner).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { updateOrderSchema } from "@recd/shared";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8").replace(/\r\n/g, "\n");
const page = read("apps/admin-web/src/app/orders/page.tsx");
const api = read("apps/api/src/routes/orders.ts");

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
  assert.match(route, /resolveDuplicatePo\(tx,/);
  assert.match(route, /where: \{ id, orderId \}/);
});

test("Edit cannot change prices, quantities, serials or other fields", () => {
  for (const extra of [{ value: 1 }, { quantity: 2 }, { customerId: "x" }]) assert.equal(updateOrderSchema.safeParse(extra).success, false);
  const unit = { id: "u", recdUnitName: "", recdModelNo: "", dgMake: "", dgSerialNo: "", dgModelNo: "" };
  assert.equal(updateOrderSchema.safeParse({ units: [unit] }).success, true);
  assert.equal(updateOrderSchema.safeParse({ units: [{ ...unit, serialNo: "S1" }] }).success, false);
  assert.equal(updateOrderSchema.safeParse({ poNumber: "   " }).success, false);
});
