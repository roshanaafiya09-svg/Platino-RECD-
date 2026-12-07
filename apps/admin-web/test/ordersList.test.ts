// Orders list: HSN/SAC, GST Amount and Total Net Amount. The arithmetic is shared with the order details page (src/lib/orderItems.ts) and tested directly;
// the list and the New Order Action column are checked as source (the repo has no component-test runner).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hsnSacLabel, newItemRow, recordedOrderTotals, totalGst, totalNet } from "../src/lib/orderItems";

const read = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const page = read("src/app/orders/page.tsx");
const detail = read("src/app/orders/[id]/page.tsx");

const order = (itemValue: string | null, gstPercent: string | null, lineItems: { value: string | null; gstPercent: string | null }[] = []) => ({ itemValue, gstPercent, lineItems });

test("saved totals add each row's GST, rounded per row, matching the New Order form", () => {
  const saved = recordedOrderTotals(order("70000", "18", [{ value: "99.99", gstPercent: "5" }, { value: "30000.75", gstPercent: "12" }]));
  assert.equal(saved.gst, 1260000n + 500n + 360009n);
  assert.equal(saved.net, 7000000n + 9999n + 3000075n + saved.gst!);
  const typed = [["2", "35000", "18"], ["3", "33.33", "5"], ["1", "30000.75", "12"]].map(([quantity, unitRate, gstPercent], i) => ({ ...newItemRow(i), quantity, unitRate, gstPercent }));
  assert.equal(Number(saved.gst) / 100, totalGst(typed));
  assert.equal(Number(saved.net) / 100, totalNet(typed));
});

test("an order missing any row's figure has no totals - never a partial sum or an invented zero", () => {
  assert.deepEqual(recordedOrderTotals(order(null, null)), { gst: null, net: null });
  assert.deepEqual(recordedOrderTotals(order("1000", null)), { gst: null, net: null });
  assert.deepEqual(recordedOrderTotals(order("1000", "18", [{ value: "500", gstPercent: null }])), { gst: null, net: null });
  assert.deepEqual(recordedOrderTotals(order("1000", "0")), { gst: 0n, net: 100000n }, "a typed 0% is a real figure");
});

test("HSN/SAC comes from the catalogue product", () => {
  assert.equal(hsnSacLabel({ hsnSacType: "HSN", hsnSacNo: "84213990" }), "HSN 84213990");
  assert.equal(hsnSacLabel({ hsnSacType: "SAC", hsnSacNo: null }), "");
  assert.equal(hsnSacLabel(undefined), "");
});

test("list and details page use the same calculation, and the list adds the three right columns", () => {
  assert.match(page, /recordedOrderTotals\(o\)/);
  assert.match(detail, /recordedOrderTotals\(order\)/);
  assert.doesNotMatch(page, /gstOnPaise/);
  assert.doesNotMatch(detail, /gstOnPaise/);
  for (const key of ["hsnSac", "gstAmount", "netAmount"]) assert.ok(page.includes(`key: "${key}"`), key);
});

test("the New Order Action column holds only the delete button, never on the last row", () => {
  const cell = page.slice(page.indexOf('<div className="flex justify-center pt-1.5">'), page.indexOf('<div className="flex flex-wrap items-center justify-between gap-3 border-t'));
  assert.equal(cell.match(/<button/g)?.length, 1);
  assert.match(cell, /items\.length > 1 &&/);
  assert.match(cell, /removeItem\(r\.key\)/);
});
