// New Order form + Service Report form equipment fields. No component-test runner in the repo, so these are source-level checks; the behaviour itself was
// checked in the running app and against a real test database (apps/api/test/db/equipmentDetails.db.test.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n");
const orders = read("apps/admin-web/src/app/orders/page.tsx");
const orderItemsLib = read("apps/admin-web/src/lib/orderItems.ts");

const report = read("apps/admin-web/src/app/service-reports/DirectReportForm.tsx");
const block = orders.slice(orders.indexOf('data-testid="order-equipment"'), orders.indexOf("Planned exhaust hookup"));

test("New Order: every unit has ONE complete section with all six fields - RECD (serial, model no, unit) on the left, its own DG (serial no, model no, make) on the right", () => {
  const at = ["RECD serial number", "RECD Model No", "RECD Unit", "DG Serial No", "DG Model No", "DG Make"].map((l) => block.indexOf(`>${l}</label>`));
  assert.ok(at.every((i) => i > 0), `all six labels found: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, "left column top to bottom, then the right column top to bottom");
  assert.match(orders, /\{unitBlocks\.map\(\(\{ r, ri, ui \}, flat\) => \(/, "the section is rendered once per unit, so every unit (and so every item) gets all six fields");
  assert.match(block, /grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3/, "two columns from the small breakpoint up, one column on a phone (no horizontal overflow)");
  // all six boxes are inside the per-unit section and read THAT unit's values (position ui of the row), never one shared value
  for (const v of ["r.serials[ui]", "r.models[ui]", "r.names[ui]", "r.dgSerials[ui]", "r.dgModels[ui]", "r.dgMakes[ui]"]) assert.ok(block.includes(v), v);
  assert.equal(/form\.dg(Serial|Model|Make)/.test(orders), false, "no order-wide DG state: DG details are not shared between items");
});

test("New Order: RECD serial number appears once; RECD Unit and DG Make are plain text boxes (no dropdowns); the exhaust dropdown is unchanged", () => {
  assert.equal((orders.match(/>RECD serial number<\/label>/g) ?? []).length, 1);
  assert.equal((block.match(/<select\b/g) ?? []).length, 0, "no dropdown among the equipment fields");
  assert.equal((block.match(/<input type="text"/g) ?? []).length, 5, "Model No, Unit, DG Serial, DG Model, DG Make are typed text; the serial input is the existing one");
  for (const id of ["order-recd-unit-", "order-dg-make", "order-serial-"]) assert.ok(block.includes(id), id);
  assert.match(orders, /Planned exhaust hookup<\/label>\s*<select className="field w-full" value=\{form\.plannedExhaustHookupType\}/);
});

test("New Order: every unit's six values are sent together (RECD and its own DG), in the order of the serials, and cleared after saving", () => {
  assert.match(orderItemsLib, /recdUnitDetails: Array\.from\(\{ length: n \}/, "details are sent per unit, in the order of the serials");
  assert.match(orderItemsLib, /recdSerials: padTo\(r\.serials, n\)\.map\(\(v\) => v\.trim\(\)\)/, "the serials are sent trimmed, one per unit");
  for (const f of ["dgSerialNo: (r.dgSerials[i] ?? \"\").trim() || undefined", "dgModelNo: (r.dgModels[i] ?? \"\").trim() || undefined", "dgMake: (r.dgMakes[i] ?? \"\").trim() || undefined"]) assert.ok(orderItemsLib.includes(f), f);
  assert.match(orders, /recdUnitDetails: first\.recdUnitDetails,/);
  assert.match(orders, /extraItems: rest\.length \? rest : undefined,/, "the other items travel in the same request, under the same order and PO");
  assert.match(orders, /setItems\(\[newItemRow\(1\)\]\);/);
});

test("Service Report form: Customer | Address first, then the six equipment details in one row, then the visit date and the remaining fields", () => {
  const at = (needle: string) => report.indexOf(needle);
  const order = [
    'data-testid="direct-customer-select"', 'data-testid="direct-address-select"', 'data-testid="direct-equipment"',
    ">Service visit date<", "\"Work performed\"", "Findings / observations", "Resolution / outcome", "Parts used (optional)", "Remarks (optional)", 'data-testid="direct-report-save"',
  ].map(at);
  assert.ok(order.every((i) => i > 0), `all found: ${order}`);
  assert.deepEqual([...order].sort((x, y) => x - y), order, "Customer, Address, equipment, visit date, then the existing fields, then Save draft");
  assert.ok(at('data-testid="direct-address-select"') < at('data-testid="direct-equipment"'), "the equipment is never above Customer / Address");
});

test("Service Report form: the six details, in the reference order, as read-only boxes with the reference placeholders (no inputs, nothing to type)", () => {
  const eq = report.slice(report.indexOf('data-testid="direct-equipment"'), report.indexOf("{unit?.openTicket"));
  const labels = ['"RECD Unit"', '"RECD Model No"', '"RECD Serial No"', '"DG Make"', '"DG Serial No"', '"DG Model No"'].map((l) => eq.indexOf(l));
  assert.ok(labels.every((i) => i > 0), `labels: ${labels}`);
  assert.deepEqual([...labels].sort((x, y) => x - y), labels, "RECD Unit, RECD Model No, RECD Serial No, DG Make, DG Serial No, DG Model No");
  for (const ph of ["Select RECD Unit", "Enter RECD Model No", "Enter RECD Serial No", "Select DG Make", "Enter DG Serial No", "Enter DG Model No"]) assert.ok(eq.includes(ph), ph);
  assert.equal((eq.match(/<(input|select|textarea)\b/g) ?? []).length, 0, "read-only");
  assert.match(report, /grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 xl:grid-cols-6" role="group" aria-label="Equipment details"/, "one row of six on a wide screen");
  assert.ok(report.includes("grid grid-cols-2 gap-x-3"), "two columns on a phone, so nothing overflows");
  assert.match(eq, /h-10 flex items-center[^"]*overflow-hidden/, "every box is as tall as the dropdowns and never wraps");
  assert.ok(eq.includes("truncate"), "a long placeholder or value ends in an ellipsis instead of wrapping");
  assert.ok(eq.includes("unit?.equipment.recdUnit") && eq.includes("unit?.equipment.dgModelNo"), "the values come from the selected unit, not hardcoded");
});

test("Service Report form: the Address is a dropdown of the customer's own sites; the unit follows from it and is only asked when the site has several", () => {
  assert.match(report, /Select \/ Enter Address/);
  assert.match(report, /\{siteGroups\.map\(\(g\) => <option key=\{g\.siteId\} value=\{g\.siteId\}>\{g\.label\}<\/option>\)\}/);
  assert.match(report, /setUnitId\(here\.length === 1 \? here\[0\]\.id : ""\)/, "one unit at the site selects it; several leave it empty until the user chooses");
  assert.match(report, /\{siteId && siteUnits\.length > 1 && \(/, "the unit picker only appears for a site with several units");
  assert.match(report, /const unit = units\?\.find\(\(u\) => u\.id === unitId && u\.site\?\.id === siteId\) \?\? null;/, "a unit of another site can never be shown");
  assert.match(report, /setSiteId\(""\);\s*setUnitId\(""\);/, "changing the customer clears the address and the unit");
  assert.match(report, /JSON\.stringify\(\{ customerId, unitId, \.\.\.form \}\)/, "saving still sends the customer and the unit; the server derives the site and serial");
  assert.match(report, /Choose the customer and one DG \(RECD unit\)\. The data is filled in from the unit\./, "the reference wording");
});

test("saved Service Report detail page: the six details in a RECD | DG grid, shown only when the report has them (older reports render as before)", () => {
  const detail = read("apps/admin-web/src/app/service-reports/[id]/page.tsx");
  assert.match(detail, /\{report\.equipment && \(/, "no block at all for an older report (equipment is null)");
  const block = detail.slice(detail.indexOf('data-testid="report-equipment"'), detail.indexOf("Service visit date</dt>"));
  const order = ['"RECD Unit"', '"DG Make"', '"RECD Model No"', '"DG Model No"', '"RECD Serial No"', '"DG Serial No"'].map((l) => block.indexOf(l));
  assert.ok(order.every((i) => i > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(block, /sm:grid-cols-2/);
  assert.match(detail, /\["RECD serial number", report\.unit\?\.serialNo/, "the existing facts are unchanged");
});
