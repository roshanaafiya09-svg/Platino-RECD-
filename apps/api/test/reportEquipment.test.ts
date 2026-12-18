// The six equipment details of a report (staff detail, customer signing view, PDF) and the single DG model shown for a unit: the unit's own value first, the
// site's as the fallback, never a sibling unit's, never an invented value. The customer signing view must build its block exactly like the detail view and the PDF.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { effectiveDgModel, reportEquipment } from "../src/lib/reportEquipment";

const site = { dgMake: "Site Make", dgSerialNo: "SITE-SN", dgModel: "Site Model" };
const unitA = { recdModelNo: "R-100", recdUnitName: "RECD A", dgSerialNo: "A-SN", dgModelNo: "A-Model", dgMake: "A-Make" };
const unitB = { recdModelNo: "R-200", recdUnitName: "RECD B", dgSerialNo: "B-SN", dgModelNo: "B-Model", dgMake: "B-Make" };

test("unit DG values take priority over different site values", () => {
  assert.equal(effectiveDgModel(unitA, site), "A-Model");
  assert.deepEqual(reportEquipment({ serialNo: "S1", unit: unitA, site }), {
    kva: null, recdModelNo: "R-100", recdSerialNo: "S1", dgMake: "A-Make", dgModelNo: "A-Model", dgSerialNo: "A-SN",
  });
});

test("empty unit DG values fall back to the site's, field by field", () => {
  const bare = { recdModelNo: "R-1", recdUnitName: "U", dgSerialNo: null, dgModelNo: "", dgMake: "  " };
  assert.equal(effectiveDgModel(bare, site), "Site Model");
  const eq = reportEquipment({ serialNo: "S1", unit: bare, site })!;
  assert.deepEqual([eq.dgMake, eq.dgModelNo, eq.dgSerialNo], ["Site Make", "Site Model", "SITE-SN"]);
});

test("two units of the same site are independent", () => {
  const a = reportEquipment({ serialNo: "S1", unit: unitA, site })!;
  const b = reportEquipment({ serialNo: "S2", unit: unitB, site })!;
  assert.deepEqual([a.dgMake, a.dgModelNo, a.dgSerialNo, a.recdSerialNo], ["A-Make", "A-Model", "A-SN", "S1"]);
  assert.deepEqual([b.dgMake, b.dgModelNo, b.dgSerialNo, b.recdSerialNo], ["B-Make", "B-Model", "B-SN", "S2"]);
  // a unit with only some values keeps just its own and never takes a sibling's
  const partial = reportEquipment({ serialNo: "S3", unit: { recdModelNo: "R-3", recdUnitName: null, dgModelNo: "C-Model" }, site: null })!;
  assert.deepEqual([partial.dgMake, partial.dgModelNo, partial.dgSerialNo], [null, "C-Model", null]);
});

test("KVA: the item's capacity first, then the unit's order row, then the site's DG capacity", () => {
  const kva = (product: number | null, row: number | null, dg: number | null) =>
    reportEquipment({ serialNo: "S1", unit: { ...unitA, product: { capacityKva: product }, lineItem: null, order: { capacityKva: row } }, site: { ...site, dgCapacityKva: dg } })!.kva;
  assert.deepEqual([kva(250, 82.5, 125), kva(null, 82.5, 125), kva(null, null, 125), kva(null, null, null)], ["250", "82.5", "125", null]);
  // a unit of an additional item row takes that row's capacity, not the first row's
  assert.equal(reportEquipment({ serialNo: "S1", unit: { ...unitA, lineItem: { capacityKva: 100 }, order: { capacityKva: 82.5 } }, site })!.kva, "100");
});

test("no unit and no site value: nothing is invented", () => {
  assert.equal(effectiveDgModel({ dgModelNo: null }, { dgModel: null }), null);
  assert.equal(effectiveDgModel(null, null), null);
  assert.equal(reportEquipment({ serialNo: "S1", unit: { recdModelNo: null, recdUnitName: null }, site: { dgMake: null, dgSerialNo: null, dgModel: null } }), null);
});

test("the signing view builds its equipment block like the report detail and the PDF: same function, same unit and site, same serial rule", () => {
  const src = readFileSync(resolve(__dirname, "../src/routes/serviceReports.ts"), "utf8").replace(/\r\n/g, "\n");
  const calls = src.match(/reportEquipment\(\{ serialNo: report\.unitSerialNo \?\? unit\?\.serialNo \?\? null, unit, site \}\)/g) ?? [];
  assert.equal(calls.length, 3, "detail view, PDF context and signing view each call it with the report's own unit and site");
  const view = src.slice(src.indexOf("async function signingView"), src.indexOf('serviceReportsRouter.get("/:id/signing-view"'));
  assert.match(view, /equipment: reportEquipment\(/);
  for (const col of ["dgSerialNo: true", "dgModelNo: true", "dgMake: true", "recdModelNo: true", "recdUnitName: true"]) assert.ok(view.includes(col), `signing view reads the unit's ${col}`);
  assert.match(view, /dgMake: true, dgSerialNo: true/, "and the site's DG make / serial for the fallback");
});

test("equipment block (M2): KVA alone, KVA + RECD model, all six fields, and nothing at all", () => {
  const bare = { recdModelNo: null, recdUnitName: null, dgSerialNo: null, dgModelNo: null, dgMake: null };
  // 1. only KVA entered: the block exists and shows the KVA
  const onlyKva = reportEquipment({ serialNo: null, unit: { ...bare, kva: 62.5, product: { capacityKva: 320 } }, site: null });
  assert.deepEqual(onlyKva, { kva: "62.5", recdModelNo: null, recdSerialNo: null, dgMake: null, dgModelNo: null, dgSerialNo: null });
  // 2. KVA + RECD model
  assert.deepEqual(reportEquipment({ serialNo: null, unit: { ...bare, kva: 125, recdModelNo: "R-9" }, site: null }), { kva: "125", recdModelNo: "R-9", recdSerialNo: null, dgMake: null, dgModelNo: null, dgSerialNo: null });
  // 3. all six
  assert.deepEqual(reportEquipment({ serialNo: "S-1", unit: { recdModelNo: "R-9", recdUnitName: null, dgSerialNo: "D-1", dgModelNo: "D-M", dgMake: "D-Make", kva: 380 }, site: null }), { kva: "380", recdModelNo: "R-9", recdSerialNo: "S-1", dgMake: "D-Make", dgModelNo: "D-M", dgSerialNo: "D-1" });
  // 4. nothing entered: no block (an older unit); the item's catalogue capacity alone does not create one
  assert.equal(reportEquipment({ serialNo: null, unit: { ...bare, kva: null }, site: null }), null);
  assert.equal(reportEquipment({ serialNo: null, unit: { ...bare, kva: null, product: { capacityKva: 320 } }, site: null }), null);
});

test("KVA (M1): the unit's own KVA beats the catalogue capacity; without one the old fallbacks apply; the direct-options query selects it", () => {
  const eq = (unitKva: number | null) => reportEquipment({ serialNo: "S", unit: { recdModelNo: "R", recdUnitName: null, kva: unitKva, product: { capacityKva: 320 } }, site: null })!.kva;
  assert.equal(eq(380), "380");
  assert.equal(eq(null), "320");
  const src = readFileSync(resolve(__dirname, "../src/routes/serviceReports.ts"), "utf8");
  const query = src.slice(src.indexOf('get("/direct-options"'), src.indexOf('get("/:id"'));
  assert.match(query, /dgMake: true, kva: true,/, "direct-options selects the unit's kva");
});
