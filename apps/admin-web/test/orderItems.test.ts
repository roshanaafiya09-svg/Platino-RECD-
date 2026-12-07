// New Order form: several item rows under ONE order and ONE PO. The row logic (total quantity, validation, the payload sent to the API) is plain functions in
// src/lib/orderItems.ts and is tested directly; the form and the order detail page are checked as source (the repo has no component-test runner), and the
// behaviour end to end is covered by apps/api/test/db/orderMultiItems.db.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createOrderSchema } from "@recd/shared";
import { itemRowsProblem, newItemRow, padTo, rowQty, toOrderItems, totalBaseValue, totalQuantity, type ItemRow } from "../src/lib/orderItems";

const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n");
const page = read("apps/admin-web/src/app/orders/page.tsx");
const detail = read("apps/admin-web/src/app/orders/[id]/page.tsx");

const row = (key: number, quantity: string, productId: string, serials: string[], over: Partial<ItemRow> = {}): ItemRow => ({
  ...newItemRow(key), value: "100", quantity, productId, serials, ...over,
});
// Three items with quantities 2, 1 and 3
const example = () => [row(1, "2", "p1", ["A-1", "A-2"]), row(2, "1", "p2", ["B-1"]), row(3, "3", "p3", ["C-1", "C-2", "C-3"])];

test("total quantity adds the quantities of all rows (2 + 1 + 3 = 6)", () => {
  assert.equal(totalQuantity(example()), 6);
  assert.equal(totalQuantity([newItemRow(1)]), 1, "a single default row is 1");
  assert.equal(totalQuantity([]), 0);
});

test("total quantity follows adding and removing rows before saving", () => {
  let rows = example();
  assert.equal(totalQuantity(rows), 6);
  rows = [...rows, row(4, "4", "p4", ["D-1", "D-2", "D-3", "D-4"])];
  assert.equal(totalQuantity(rows), 10, "after adding a row");
  rows = rows.filter((r) => r.key !== 2);
  assert.equal(totalQuantity(rows), 9, "after removing the second row");
  assert.equal(totalQuantity(rows.filter((r) => r.key === 1)), 2);
});

test("a row's quantity is a whole number from 1 to 50; blanks, zero, negatives and text count as 1, and the total never goes wrong", () => {
  assert.deepEqual(["", "0", "-3", "abc", "2.9", "7", "50", "51", "500"].map((q) => rowQty({ quantity: q })), [1, 1, 1, 1, 2, 7, 50, 50, 50]);
  assert.equal(totalQuantity([{ quantity: "" }, { quantity: "3" }]), 4);
});

test("padTo gives exactly one entry per unit (missing ones are empty, extra ones are dropped)", () => {
  assert.deepEqual(padTo(["a"], 3), ["a", "", ""]);
  assert.deepEqual(padTo(["a", "b", "c"], 2), ["a", "b"]);
});

test("valid rows produce no problem; the payload keeps row 1 as the order's own item and the others as extra rows, in order, with their own serials", () => {
  const rows = example();
  assert.equal(itemRowsProblem(rows, "p1"), null);
  const { first, rest } = toOrderItems(rows, "p1");
  assert.deepEqual([first.productId, first.quantity, first.recdSerials], ["p1", 2, ["A-1", "A-2"]]);
  assert.deepEqual(rest.map((r) => [r.productId, r.quantity, r.recdSerials]), [["p2", 1, ["B-1"]], ["p3", 3, ["C-1", "C-2", "C-3"]]]);
  assert.equal(first.quantity + rest.reduce((n, r) => n + r.quantity, 0), totalQuantity(rows), "the rows sent add up to the total shown");
  assert.equal(first.recdUnitDetails.length, 2);
  assert.equal(rest[1].recdUnitDetails.length, 3);
});

test("item 1 may use a just-created product: its id is passed in, and the other rows keep their own", () => {
  const rows = [row(1, "1", "", ["A-1"]), row(2, "1", "p2", ["B-1"])];
  assert.match(itemRowsProblem(rows, "") ?? "", /Item 1: please choose or create a product/);
  assert.equal(itemRowsProblem(rows, "new-id"), null);
  assert.equal(toOrderItems(rows, "new-id").first.productId, "new-id");
});

test("each problem is named by its row: no product, a missing serial, a repeated serial", () => {
  assert.match(itemRowsProblem([row(1, "1", "p1", ["A-1"]), row(2, "1", "", ["B-1"])], "p1") ?? "", /^Item 2: please choose a product$/);
  assert.match(itemRowsProblem([row(1, "2", "p1", ["A-1", " "])], "p1") ?? "", /^Item 1: enter the RECD serial number for each of the 2 unit\(s\)$/);
  assert.equal(itemRowsProblem([row(1, "1", "p1", ["A-1"]), row(2, "1", "p2", ["a-1"])], "p1"), "The same serial number is entered twice", "even across different rows, ignoring case");
});

test("a single-item order is still just one row, with the same payload shape as before plus its capacity", () => {
  const { first, rest } = toOrderItems([row(1, "1", "p1", ["S-1"])], "p1");
  assert.deepEqual(rest, []);
  assert.deepEqual([first.productId, first.quantity, first.recdSerials], ["p1", 1, ["S-1"]]);
});

test("New Order form: an item table with + Add Item, a remove control, and the live total quantity", () => {
  assert.match(page, /data-testid="order-items"/);
  for (const h of ["S.No", "Item Code", "Item Name", "Qty", "Unit Rate", "Amount", "HSN/SAC", "Net Amount", "Action"]) assert.ok(page.includes(h), h);
  assert.match(page, /onClick=\{addItem\}[^>]*data-testid="order-add-item">\+ Add Item<\/button>/);
  assert.match(page, /data-testid=\{`order-item-remove-\$\{idx\}`\}/);
  assert.match(page, /\{items\.length > 1 && \(/, "the last remaining row cannot be removed");
  assert.match(page, /data-testid="order-total-quantity">Total Qty: \{totalQty\}</);
  assert.match(page, /const totalQty = totalQuantity\(items\);/);
  for (const id of ["order-item-qty-", "order-item-product-"]) assert.ok(page.includes(id), id);
});

test("New Order form: every row has product and quantity; PO number, value, date and exhaust hookup are unchanged", () => {
  const rowJsx = page.slice(page.indexOf("{items.map((r, idx) => {"), page.indexOf('data-testid="order-add-item"'));
  assert.ok(rowJsx.includes("required min={1} max={50}"), "quantity is a whole number");
  assert.ok(rowJsx.includes("<select required"), "the item is chosen per row");
  assert.match(page, /data-testid="order-po-number"/);
  assert.match(page, />Amount</);
  assert.match(page, />Order date</);
  assert.match(page, />Planned exhaust hookup</);
  assert.ok(page.includes("allowDuplicatePo: (canOverridePo && form.allowDuplicatePo) || undefined"), "the duplicate-PO rule is untouched");
});

test("New Order form: saving sends ONE request - row 1 as the order's own item and the rest as extraItems under the same order and PO", () => {
  assert.equal((page.match(/api\("\/orders", \{/g) ?? []).length, 1, "a single order request, not one per row");
  assert.match(page, /const \{ first, rest \} = toOrderItems\(items, firstProductId\);/);
  assert.match(page, /productId: first\.productId,\s*quantity: first\.quantity,/);
  assert.match(page, /recdSerials: first\.recdSerials,/);
  assert.match(page, /extraItems: rest\.length \? rest : undefined,/);
  assert.match(page, /poNumber: form\.poNumber\.trim\(\),/);
  assert.match(page, /const problem = itemRowsProblem\(items, firstProductId\);\s*if \(problem\) throw new Error\(problem\);/);
  assert.match(page, /setItems\(\[newItemRow\(1\)\]\);/, "the form is reset to one empty row after saving");
});

test("New Order form: one equipment section per item whatever its quantity, with one serial box per unit", () => {
  assert.match(page, /\{items\.map\(\(r, ri\) => \{/);
  assert.match(page, /data-testid=\{`order-item-section-\$\{ri\}`\}/);
  assert.match(page, /\{padTo\(r\.serials, qty\)\.map\(\(serial, ui\) => \(/);
  assert.equal(/unitBlocks|unit \$\{ui \+ 1\} of/.test(page), false, "no repeated unit-by-unit sections");
  assert.equal((page.match(/>DG Serial No</g) ?? []).length, 1);
});

test("an item's one set of details is saved on each of its units; items stay independent", () => {
  const rows = [
    row(1, "2", "p1", ["A-1", "A-2"], { model: " M1 ", unitName: "U1", dgSerial: "DS1", dgModel: "DM1", dgMake: "MK1" }),
    row(2, "3", "p2", ["B-1", "B-2", "B-3"], { dgModel: "DM2" }),
  ];
  const { first, rest } = toOrderItems(rows, "p1");
  const one = { modelNo: "M1", unitName: "U1", dgSerialNo: "DS1", dgModelNo: "DM1", dgMake: "MK1" };
  assert.deepEqual(first.recdUnitDetails, [one, one]);
  const two = { modelNo: undefined, unitName: undefined, dgSerialNo: undefined, dgModelNo: "DM2", dgMake: undefined };
  assert.deepEqual(rest[0].recdUnitDetails, [two, two, two]);
  assert.deepEqual(rest[0].recdSerials, ["B-1", "B-2", "B-3"]);
});

test("New Order form: nine columns S.No, Item Code, Item Name, Qty, Unit Rate, Amount, HSN/SAC, Net Amount, Action; EVERY row has its own Amount box", () => {
  const table = page.slice(page.indexOf('data-testid="order-items"'), page.indexOf('data-testid="order-add-item"'));
  const heads = ["S.No", "Item Code", "Item Name", "Qty", "Unit Rate", "Amount", "HSN/SAC", "Net Amount", "Action"].map((h) => table.indexOf(`>${h}</span>`));
  assert.ok(heads.every((i) => i > 0), `all headers: ${heads}`);
  assert.deepEqual([...heads].sort((a, b) => a - b), heads);
  assert.equal(/Disc Per|GST|tax/i.test(table), false, "no invented discount or tax column");
  assert.match(table, /data-testid=\{`order-item-unit-rate-\$\{idx\}`\}>—<\/span>/, "Unit Rate shows a dash: no stored value");
  assert.match(table, /data-testid=\{`order-item-net-amount-\$\{idx\}`\}>—<\/span>/, "Net Amount shows a dash: no stored value");
  const cells = ["order-item-code-", "order-item-product-", "order-item-qty-", "order-item-unit-rate-", "order-item-value-", "order-item-hsn-", "order-item-net-amount-", "order-item-remove-"].map((c) => table.indexOf(c));
  assert.deepEqual([...cells].sort((a, b) => a - b), cells, "row cells in the same order as the headers");
  assert.match(table, /value=\{r\.value\} onChange=\{\(e\) => updateItem\(r\.key, \{ value: e\.target\.value \}\)\}/);
  assert.equal(/Whole order|form\.value/.test(page), false, "no order-wide value box");
  assert.match(page, /itemValue: first\.value,/);
  assert.match(page, /Total Amount: \{formatTotalAmount\(totalBaseValue\(items\)\)\}/);
  assert.ok(page.includes("minimumFractionDigits: 2, maximumFractionDigits: 2"), "the footer total always shows two decimals");
  assert.ok(page.includes("title={picked ? `${picked.name} (${picked.model})` : undefined}"), "the full product name is the hover title of the item select");
  assert.equal(/Total Base Value:/.test(page), false, "the New Order footer says Total Amount");
  assert.equal(/Net Value/i.test(page + detail), false, "net value is not shown until its rule is confirmed");
});

test("Total Base Value adds the row values (not multiplied by quantity), exactly, and follows adding / removing rows", () => {
  const rows = [row(1, "2", "p1", ["A-1", "A-2"], { value: "50000" }), row(2, "1", "p2", ["B-1"], { value: "30000" }), row(3, "3", "p3", ["C-1", "C-2", "C-3"], { value: "20000" })];
  assert.equal(totalBaseValue(rows), 100000);
  assert.equal(totalBaseValue(rows.slice(0, 2)), 80000);
  assert.equal(totalBaseValue([...rows, newItemRow(4)]), 100000, "a new empty row adds nothing yet");
  assert.equal(totalBaseValue([{ value: "0.1" }, { value: "0.2" }]), 0.3);
});

test("each row's value is required, sent with its own row, and accepted by the API schema", () => {
  for (const bad of ["", "-1", "abc", "1.234"]) assert.match(itemRowsProblem([row(1, "1", "p1", ["AAA-1"], { value: bad })], "p1") ?? "", /^Item 1: enter the value/, bad);
  assert.equal(itemRowsProblem([row(1, "1", "p1", ["AAA-1"], { value: "0" })], "p1"), null);
  const { first, rest } = toOrderItems([row(1, "2", "p1", ["AAA-1", "AAA-2"], { value: "50000.50" }), row(2, "1", "p2", ["BBB-1"], { value: "30000" })], "p1");
  assert.deepEqual([first.value, rest[0].value], [50000.5, 30000]);
  const { value, ...firstRest } = first;
  assert.equal(createOrderSchema.safeParse({ customerId: "c1", ...firstRest, itemValue: value, poNumber: "PO-1", extraItems: rest }).success, true);
});

test("capacity is gone: no capacityKva key in what is sent (a NaN would reach the API as null and be refused), and the API schema accepts it", () => {
  const { first, rest } = toOrderItems([row(1, "2", "p1", ["AAA-1", "AAA-2"]), row(2, "1", "p2", ["BBB-1"])], "p1");
  for (const item of [first, ...rest]) assert.equal("capacityKva" in item, false);
  const body = JSON.parse(JSON.stringify({ customerId: "c1", ...first, itemValue: first.value, poNumber: "PO-1", extraItems: rest }));
  const parsed = createOrderSchema.safeParse(body);
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
  for (const src of [page, detail, read("apps/admin-web/src/lib/orderItems.ts")]) assert.equal(/DG \/ RECD Capacity|r\.capacity\b|capacityKva: (first|order|row|parseFloat)/.test(src), false);
});

test("order detail page: every item row (quantity, item) and the total quantity", () => {
  assert.match(detail, /data-testid="order-detail-items"/);
  for (const h of ["Quantity (Nos.)", "Item / Product details"]) assert.ok(detail.includes(h), h);
  assert.match(detail, /\{ id: "primary", quantity: order\.quantity, value: order\.itemValue, product: order\.product \},\s*\.\.\.order\.lineItems,/, "the order's own item first, then its other rows");
  assert.match(detail, /order\.quantity \+ order\.lineItems\.reduce\(\(sum, li\) => sum \+ li\.quantity, 0\)/);
  assert.match(detail, /data-testid="order-detail-total-quantity"/);
  assert.match(detail, /<span className="label">Total Amount<\/span>\s*<span className="value font-semibold" data-testid="order-detail-total-base-value">/, "the details page labels the order total Total Amount");
  assert.equal(/>Total Base Value</.test(detail), false, "no Total Base Value label is left on the details page");
  assert.match(detail, /Customer PO/, "the PO number is still shown on the order");
});
