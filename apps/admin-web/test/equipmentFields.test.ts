// New Order form + Service Report form equipment fields. No component-test runner in the repo, so these are source-level checks; the behaviour itself was
// checked in the running app and against a real test database (apps/api/test/db/equipmentDetails.db.test.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n");
const orders = read("apps/admin-web/src/app/orders/page.tsx");
const report = read("apps/admin-web/src/app/service-reports/DirectReportForm.tsx");
const block = orders.slice(orders.indexOf('data-testid="order-equipment"'), orders.indexOf("Planned exhaust hookup"));

test("New Order: the six equipment fields, RECD on the left then DG on the right, in the requested order", () => {
  const at = ["RECD serial number", "RECD Model No", "RECD Unit", "DG Serial No", "DG Model No", "DG Make"].map((l) => block.indexOf(`>${l}</label>`));
  assert.ok(at.every((i) => i > 0), `all six labels found: ${at}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, "left column top to bottom, then the right column top to bottom");
  assert.match(orders, /grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3" data-testid="order-equipment"/, "two columns from the small breakpoint up, one column on a phone (no horizontal overflow)");
});

test("New Order: RECD serial number appears once; RECD Unit and DG Make are plain text boxes (no dropdowns); the exhaust dropdown is unchanged", () => {
  assert.equal((orders.match(/>RECD serial number<\/label>/g) ?? []).length, 1);
  assert.equal((block.match(/<select\b/g) ?? []).length, 0, "no dropdown among the equipment fields");
  assert.equal((block.match(/<input type="text"/g) ?? []).length, 5, "Model No, Unit, DG Serial, DG Model, DG Make are typed text; the serial input is the existing one");
  for (const id of ["order-recd-unit-", "order-dg-make", "order-serial-"]) assert.ok(block.includes(id), id);
  assert.match(orders, /Planned exhaust hookup<\/label>\s*<select className="field w-full" value=\{form\.plannedExhaustHookupType\}/);
});

test("New Order: the values are sent with the order (RECD details per unit, DG details once) and cleared after saving", () => {
  assert.match(orders, /recdUnitDetails: serialInputs\.map\(/);
  for (const f of ["dgSerialNo: form.dgSerialNo.trim() || undefined", "dgModel: form.dgModel.trim() || undefined", "dgMake: form.dgMake.trim() || undefined"]) assert.ok(orders.includes(f), f);
  assert.match(orders, /recdSerials: serialInputs\.map\(\(v\) => v\.trim\(\)\)/, "the serials are sent exactly as before");
  assert.match(orders, /setUnitModels\(\[""\]\);\s*setUnitNames\(\[""\]\);/);
});

test("Service Report form: equipment shown read-only (no inputs) under the customer / unit / site, before the visit date, RECD left and DG right", () => {
  const eq = report.slice(report.indexOf('data-testid="direct-equipment"'), report.indexOf("{unit?.openTicket"));
  assert.ok(report.indexOf('data-testid="direct-site-card"') < report.indexOf('data-testid="direct-equipment"'), "after the customer / unit / site block");
  assert.ok(report.indexOf('data-testid="direct-equipment"') < report.indexOf("Service visit date"), "before the service visit date");
  assert.equal((eq.match(/<(input|select|textarea)\b/g) ?? []).length, 0, "read-only: nothing to type");
  const order = ['"RECD Unit"', '"DG Make"', '"RECD Model No"', '"DG Model No"', '"RECD Serial No"', '"DG Serial No"'].map((l) => eq.indexOf(l));
  assert.ok(order.every((i) => i > 0));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "RECD Unit | DG Make, RECD Model No | DG Model No, RECD Serial No | DG Serial No");
  assert.match(eq, /sm:grid-cols-2/);
});

test("Service Report form: empty states, and the equipment comes from the selected unit (not hardcoded)", () => {
  assert.match(report, /Choose a customer and a unit to see its equipment details\./);
  assert.match(report, /No equipment details were saved for this unit\./);
  assert.match(report, /\{lVal \|\| "Not recorded"\}/);
  assert.match(report, /unit\.equipment\.recdUnit/);
  assert.match(report, /const unit = units\?\.find\(\(u\) => u\.id === unitId\) \?\? null;/, "the unit is still chosen explicitly - the form never guesses one");
  // saving still sends only the customer and the unit (plus the typed report fields) - the server derives site and serial
  assert.match(report, /JSON\.stringify\(\{ customerId, unitId, \.\.\.form \}\)/);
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
