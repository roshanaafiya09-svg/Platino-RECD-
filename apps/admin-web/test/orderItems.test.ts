// New Order form: several item rows under ONE order and ONE PO. The row logic (total quantity, validation, the payload sent to the API) is plain functions in
// src/lib/orderItems.ts and is tested directly; the form and the order detail page are checked as source (the repo has no component-test runner), and the
// behaviour end to end is covered by apps/api/test/db/orderMultiItems.db.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createOrderSchema } from "@recd/shared";
import { itemRowsProblem, newItemRow, newUnitRow, padTo, parseQuantity, resizeUnits, rowQty, toOrderItems, totalBaseValue, totalGst, totalNet, totalQuantity, rowAmounts, unitHasData, unitsLostByResize, type ItemRow, type UnitRow } from "../src/lib/orderItems";

const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n");
const page = read("apps/admin-web/src/app/orders/page.tsx");
const detail = read("apps/admin-web/src/app/orders/[id]/page.tsx");

/** A test row: `serials` fill its unit lines (one line per unit of the quantity); `over` may carry item fields and, for every unit, unit fields. */
const row = (key: number, quantity: string, productId: string, serials: string[], over: Partial<ItemRow> & Partial<UnitRow> = {}): ItemRow => {
  const { model, dgMake, dgSerial, dgModel, ...item } = over;
  const units = Array.from({ length: rowQty({ quantity }) }, (_, i) => ({ ...newUnitRow(), serial: serials[i] ?? "", ...(model !== undefined && { model }), ...(dgMake !== undefined && { dgMake }), ...(dgSerial !== undefined && { dgSerial }), ...(dgModel !== undefined && { dgModel }) }));
  return { ...newItemRow(key), unitRate: "100", gstPercent: "18", quantity, productId, units, ...item };
};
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

test("each problem is named by its row: no product, a repeated serial; blank serials are allowed", () => {
  assert.match(itemRowsProblem([row(1, "1", "p1", ["A-1"]), row(2, "1", "", ["B-1"])], "p1") ?? "", /^Item 2: please choose a product$/);
  assert.equal(itemRowsProblem([row(1, "2", "p1", ["A-1", " "])], "p1"), null, "a serial may be left blank");
  assert.equal(itemRowsProblem([row(1, "2", "p1", []), row(2, "1", "p2", [""])], "p1"), null, "several blank serials are not duplicates of each other");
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
  assert.match(page, />Amount \(Base Value\)</);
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

test("New Order form: one unit table per item, one line per unit of THAT item's quantity, in the approved column order", () => {
  assert.match(page, /\{items\.map\(\(r, ri\) => \{/);
  assert.match(page, /data-testid=\{`order-item-section-\$\{ri\}`\}/);
  assert.match(page, /\{r\.units\.map\(\(u, ui\) => \(/, "the lines come from the item's own units, never from the order total");
  const head = page.slice(page.indexOf("order-unit-table-"), page.indexOf("<tbody>", page.indexOf("order-unit-table-")));
  const at = [">KVA<", "cols.map(([, label])"].map((h) => head.indexOf(h));
  assert.ok(at.every((i) => i > 0) && [...at].sort((a, b) => a - b).join() === at.join(), "KVA, then the six detail columns");
  assert.equal(head.includes("S.No"), false, "no S.No column in the unit table");
  assert.equal(/\{ui \+ 1\}<\/td>/.test(page), false, "no row-number cell in the unit table");
  const cols = page.slice(page.indexOf("const cols = ["), page.indexOf("] as const;", page.indexOf("const cols = [")));
  const labels = ["RECD Serial No.", "RECD Unit", "RECD Model No.", "DG Make", "DG Serial No.", "DG Model No."].map((l) => cols.indexOf(`"${l}"`));
  assert.ok(labels.every((i) => i > 0) && [...labels].sort((a, b) => a - b).join() === labels.join(), "RECD Serial, RECD Unit, RECD Model, DG Make, DG Serial, DG Model");
  assert.match(page, /className="overflow-x-auto"[\s\S]*min-w-\[900px\]/, "scrolls inside the card on narrow screens");
  assert.match(page, /Number\(product\?\.capacityKva\)/, "KVA comes from the product's catalogue capacity");
  assert.match(page, /kva > 0 \? kva\.toLocaleString\("en-IN"\) : "—"/, "no capacity shows a dash");
  assert.equal(/capacityKva: /.test(page.slice(page.indexOf("api(\"/orders\", {"), page.indexOf("setOpen(false)"))), false, "the order request does not carry a second capacity");
});

test("every unit is sent with ITS OWN serial and details, in line order; items stay independent", () => {
  const a = row(1, "2", "p1", ["A-1", "A-2"]);
  a.units[0] = { serial: " a-1 ", unitName: " Unit-A ", model: " M1 ", dgMake: "MK1", dgSerial: "DS1", dgModel: "DM1" };
  a.units[1] = { ...newUnitRow(), dgModel: "DM-second" };
  const b = row(2, "3", "p2", ["B-1", "", "B-3"], { dgModel: "DM2" });
  const { first, rest } = toOrderItems([a, b], "p1");
  assert.deepEqual(first.recdSerials, ["a-1", ""]);
  assert.deepEqual(first.recdUnitDetails, [
    { unitName: "Unit-A", modelNo: "M1", dgSerialNo: "DS1", dgModelNo: "DM1", dgMake: "MK1" },
    { unitName: undefined, modelNo: undefined, dgSerialNo: undefined, dgModelNo: "DM-second", dgMake: undefined },
  ]);
  const two = { unitName: undefined, modelNo: undefined, dgSerialNo: undefined, dgModelNo: "DM2", dgMake: undefined };
  assert.deepEqual(rest[0].recdUnitDetails, [two, two, two]);
  assert.deepEqual(rest[0].recdSerials, ["B-1", "", "B-3"]);
  assert.equal(rest[0].recdUnitDetails.length, rest[0].quantity, "one entry per unit of the quantity");
});

test("quantity drives the unit lines of its own item: rows are kept, added blank, or dropped from the end", () => {
  assert.equal(parseQuantity("3"), 3);
  for (const bad of ["", "0", "51", "2.5", "-1", "abc"]) assert.equal(parseQuantity(bad), null, bad);
  const three = row(1, "3", "p1", ["A-1", "A-2", "A-3"]).units;
  const five = resizeUnits(three, 5);
  assert.equal(five.length, 5);
  assert.deepEqual(five.slice(0, 3), three, "existing lines keep what was typed");
  assert.deepEqual(five.slice(3), [newUnitRow(), newUnitRow()]);
  assert.deepEqual(resizeUnits(five, 2), three.slice(0, 2));
  assert.deepEqual(resizeUnits(three, 3), three);
  // example from the brief: quantities 3, 2 and 1 give 3 + 2 + 1 = 6 physical units
  const items = [row(1, "3", "p1", []), row(2, "2", "p2", []), row(3, "1", "p3", [])];
  assert.deepEqual(items.map((i) => i.units.length), [3, 2, 1]);
  assert.equal(items.reduce((n, i) => n + i.units.length, 0), 6);
  assert.equal(totalQuantity(items), 6);
});

test("a quantity decrease only counts lines that hold typed details - those need confirmation", () => {
  const units = [newUnitRow(), { ...newUnitRow(), serial: "A-2" }, newUnitRow(), { ...newUnitRow(), dgMake: "Cummins" }, { ...newUnitRow(), model: "   " }];
  assert.equal(unitHasData(units[4]), false, "spaces are not data");
  assert.equal(unitsLostByResize(units, 5), 0);
  assert.equal(unitsLostByResize(units, 4), 0, "line 5 is empty");
  assert.equal(unitsLostByResize(units, 3), 1, "line 4 has a DG make");
  assert.equal(unitsLostByResize(units, 1), 2);
  assert.match(page, /window\.confirm\(`Item \$\{idx \+ 1\}: reducing the quantity/, "the form asks before discarding");
  assert.match(page, /if \(lost > 0 && !window\.confirm/, "and only when something would be lost");
  assert.match(page, /n === null \? r\.units : resizeUnits\(r\.units, n\)/, "an empty or invalid quantity leaves the lines alone");
  assert.match(page, /hasUnitData\(items\[idx\]\) && !window\.confirm\(`Remove item/, "removing an item with typed details also asks");
});

test("New Order form: eleven columns in the approved order; Qty, Unit Rate and GST % are inputs, the rest is calculated", () => {
  const table = page.slice(page.indexOf('data-testid="order-items"'), page.indexOf('data-testid="order-add-item"'));
  const heads = ["S.No", "Item Code", "Item Name", "Qty", "Unit Rate", "Amount (Base Value)", "HSN/SAC", "GST %", "GST Amount", "Total Net Amount", "Action"].map((h) => table.indexOf(`>${h}</span>`));
  assert.ok(heads.every((i) => i > 0), `all headers: ${heads}`);
  assert.deepEqual([...heads].sort((a, b) => a - b), heads);
  const cells = ["order-item-code-", "order-item-product-", "order-item-qty-", "order-item-unit-rate-", "order-item-value-", "order-item-hsn-", "order-item-gst-percent-", "order-item-gst-amount-", "order-item-net-amount-", "order-item-remove-"].map((c) => table.indexOf(c));
  assert.deepEqual([...cells].sort((a, b) => a - b), cells, "row cells in the same order as the headers");
  for (const field of ["unitRate", "gstPercent"]) assert.ok(table.includes(`value={r.${field}} onChange={(e) => updateItem(r.key, { ${field}: e.target.value })}`), field);
  assert.ok(table.includes("value={r.quantity} onChange={(e) => changeQuantity(r.key, e.target.value)}"), "the quantity box resizes that item's unit lines");
  assert.equal(/Whole order|form\.value|r\.value\b/.test(page), false, "no hand-typed amount box");
  assert.match(page, /unitRate: first\.unitRate,\s*gstPercent: first\.gstPercent,/);
  for (const t of ["Total Amount: {formatTotalAmount(totalBaseValue(items))}", "Total GST: {formatTotalAmount(totalGst(items))}", "Total Net Amount: {formatTotalAmount(totalNet(items))}"]) assert.ok(page.includes(t), t);
  assert.ok(page.includes("minimumFractionDigits: 2, maximumFractionDigits: 2"));
  assert.ok(page.includes("title={picked ? `${picked.name} (${picked.model})` : undefined}"), "the full product name is the hover title of the item select");
  assert.equal(newItemRow(1).gstPercent, "", "GST % is never pre-filled");
  assert.equal(newItemRow(1).unitRate, "");
});

test("row amounts and footer totals: base = qty x rate, GST rounded half-up per row, net = base + GST", () => {
  const rows = [
    row(1, "2", "p1", ["A-1", "A-2"], { unitRate: "35000", gstPercent: "18" }),
    row(2, "3", "p2", ["B-1", "B-2", "B-3"], { unitRate: "33.33", gstPercent: "5" }),
    row(3, "1", "p3", ["C-1"], { unitRate: "30000.75", gstPercent: "12" }),
  ];
  assert.deepEqual(rows.map((r) => rowAmounts(r)), [
    { base: 7000000n, gst: 1260000n, net: 8260000n },
    { base: 9999n, gst: 500n, net: 10499n },
    { base: 3000075n, gst: 360009n, net: 3360084n },
  ]);
  assert.deepEqual([totalQuantity(rows), totalBaseValue(rows), totalGst(rows), totalNet(rows)], [6, 100100.74, 16205.09, 116305.83]);
  assert.deepEqual([totalBaseValue(rows.slice(1)), totalNet(rows.slice(1))], [30100.74, 33705.83], "removing a row updates the totals");
  const half = [row(1, "1", "p1", ["A-1"], { unitRate: "0.25", gstPercent: "18" }), row(2, "1", "p2", ["B-1"], { unitRate: "0.25", gstPercent: "18" })];
  assert.equal(totalGst(half), 0.1, "each row is rounded (0.045 -> 0.05) before adding");
  assert.deepEqual(rowAmounts(row(1, "2", "p1", [], { gstPercent: "" })), { base: 20000n, gst: null, net: null }, "no GST % means no GST amount, not a default one");
  assert.equal(rowAmounts(row(1, "-2", "p1", [])).base, null);
});

test("unit rate and GST % are required and validated, and the payload is accepted by the API schema", () => {
  const problem = (over: Partial<ItemRow>) => itemRowsProblem([row(1, "1", "p1", ["AAA-1"], over)], "p1") ?? "";
  for (const bad of ["", "-1", "abc", "1.234"]) assert.match(problem({ unitRate: bad }), /^Item 1: enter the unit rate/, bad);
  for (const bad of ["", "-1", "100.01", "5.555"]) assert.match(problem({ gstPercent: bad }), /^Item 1: enter the GST %/, bad);
  for (const bad of ["", "-1", "0", "1.5", "51"]) assert.match(problem({ quantity: bad }), /^Item 1: enter a whole quantity/, bad);
  assert.equal(problem({ unitRate: "0", gstPercent: "0" }), "");
  assert.equal(problem({ gstPercent: "100" }), "");
  const { first, rest } = toOrderItems([row(1, "2", "p1", ["AAA-1", "AAA-2"], { unitRate: "25000.25" }), row(2, "1", "p2", ["BBB-1"], { gstPercent: "5" })], "p1");
  assert.deepEqual([first.value, first.unitRate, first.gstPercent, rest[0].gstPercent], [50000.5, 25000.25, 18, 5]);
  const { value, ...firstRest } = first;
  const parsed = createOrderSchema.safeParse({ customerId: "c1", ...firstRest, itemValue: value, poNumber: "PO-1", extraItems: rest });
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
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
  assert.match(detail, /\{ id: "primary", quantity: order\.quantity, value: order\.itemValue, unitRate: order\.unitRate, gstPercent: order\.gstPercent, product: order\.product \},\s*\.\.\.order\.lineItems,/, "the order's own item first, then its other rows");
  for (const id of ["order-detail-item-unit-rate-", "order-detail-item-gst-percent-", "order-detail-item-gst-amount-", "order-detail-item-net-amount-", "order-detail-total-gst", "order-detail-total-net"]) assert.ok(detail.includes(id), id);
  assert.match(detail, /order\.quantity \+ order\.lineItems\.reduce\(\(sum, li\) => sum \+ li\.quantity, 0\)/);
  assert.match(detail, /data-testid="order-detail-total-quantity"/);
  assert.match(detail, /<span className="label">Total Amount<\/span>\s*<span className="value font-semibold" data-testid="order-detail-total-base-value">/, "the details page labels the order total Total Amount");
  assert.equal(/>Total Base Value</.test(detail), false, "no Total Base Value label is left on the details page");
  assert.match(detail, /Customer PO/, "the PO number is still shown on the order");
});

test("RECD Unit is its own box and column: sent as unitName, never merged into the model", () => {
  const u = { ...newUnitRow(), unitName: " Unit-X ", model: "MODEL-9" };
  const item = { ...newItemRow(1), productId: "p1", unitRate: "10", gstPercent: "5", units: [u] };
  const d = toOrderItems([item], "p1").first.recdUnitDetails[0];
  assert.equal(d.unitName, "Unit-X");
  assert.equal(d.modelNo, "MODEL-9");
  assert.equal(unitHasData({ ...newUnitRow(), unitName: "x" }), true, "typing only a RECD Unit counts as entered data (the shrink confirmation protects it)");
  const details = readFileSync(new URL("../src/app/orders/[id]/page.tsx", import.meta.url), "utf8");
  assert.match(details, /data-testid="order-unit-name">\{u\.recdUnitName \|\| "—"\}/);
  assert.match(details, /data-testid="order-unit-model">\{u\.recdModelNo \|\| "—"\}/);
  assert.equal(details.includes("Unit: {u.recdUnitName}"), false, "no longer folded into the model cell");
  const head = details.slice(details.indexOf(">RECD Serial No.<"), details.indexOf(">DG Make<"));
  assert.ok(head.indexOf(">RECD Unit<") > 0 && head.indexOf(">RECD Unit<") < head.indexOf(">RECD Model No.<"), "RECD Unit sits between RECD Serial No. and RECD Model No.");
});

test("Order Details: one table per item in the approved column order, grouped by the item relationship (never by product), every item listed", () => {
  const details = readFileSync(new URL("../src/app/orders/[id]/page.tsx", import.meta.url), "utf8");
  const head = details.slice(details.indexOf("<thead>", details.indexOf("order-unit-group-")), details.indexOf("</thead>", details.indexOf("order-unit-group-")));
  const cols = ["KVA", "RECD Serial No.", "RECD Unit", "RECD Model No.", "DG Make", "DG Serial No.", "DG Model No."].map((c) => head.indexOf(`>${c}<`));
  assert.ok(cols.every((i) => i > 0) && [...cols].sort((a, b) => a - b).join() === cols.join(), "KVA, RECD Serial, RECD Unit, RECD Model, DG Make, DG Serial, DG Model");
  assert.match(details, /units: order\.units\.filter\(\(u\) => !u\.lineItemId\)/, "item 1 = the units with no line item");
  assert.match(details, /units: order\.units\.filter\(\(u\) => u\.lineItemId === li\.id\)/, "later items = their own line item id");
  const grouping = details.slice(details.indexOf("const unitGroups = ["), details.indexOf("];", details.indexOf("const unitGroups = [")));
  assert.equal(/productId|product\.id|product\.name|product\.model/.test(grouping.replace(/product: (order|li)\.product/g, "")), false, "never grouped by product");
  assert.equal(details.includes("filter((g) => g.units.length > 0)"), false, "an item with no unit records is still listed");
  assert.equal(head.includes("S.No"), false, "no S.No column on the details table");
  assert.equal(/\{ui \+ 1\}<\/td>/.test(details), false, "no row-number cell on the details table");
  assert.match(details, /data-testid=\{`order-unit-table-\$\{gi\}`\}/, "the table is always rendered");
  assert.equal(/g\.units\.length > 0 && <div className="overflow-x-auto"/.test(details), false, "the table is never hidden when an item has no unit records");
  assert.match(details, /data-testid="order-unit-missing"/, "missing unit records still show as empty rows up to the quantity");
  assert.match(details, /data-testid="order-unit-group-empty"/);
  const itemsAt = details.indexOf('data-testid="order-detail-items"');
  const itemRowAt = details.indexOf("data-testid={`order-detail-item-${i}`}");
  const tableAt = details.indexOf("data-testid={`order-unit-table-${gi}`}");
  const itemsEnd = details.indexOf("</table>", tableAt + 4000);
  assert.ok(itemsAt > 0 && itemRowAt > itemsAt && tableAt > itemRowAt, "each equipment table sits inside the items table, right under its own item row");
  assert.match(details, /const g = unitGroups\[i\]/, "item i shows the units of item i");
  assert.equal(details.includes('data-testid="order-units"'), false, "no separate bottom card duplicating the tables");
  assert.ok(details.indexOf('<h2 className="text-sm font-semibold">Dates</h2>') > tableAt, "the tables come before Dates, not after the other sections");
  assert.ok(itemsEnd > 0);
  assert.match(details, /Item \{gi \+ 1\}/);
  assert.match(details, /Number\(g\.product\.capacityKva\)/, "KVA from the item's product capacity");
  assert.match(details, /overflow-x-auto/, "scrolls inside the card on narrow screens");
});
