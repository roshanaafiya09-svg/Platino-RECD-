// DG model shown per RECD unit on the unit screens (RECD Units list + detail, AMC unit picker) and the customer signing page's equipment block.
// The rule is the plain function in src/lib/unitDg.ts (tested directly); the screens are checked as source (the repo has no component-test runner).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { unitDgModel } from "../src/lib/unitDg";

const root = resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8").replace(/\r\n/g, "\n");

test("the unit's own DG Model No wins over a different site DG model", () => {
  assert.equal(unitDgModel({ dgModelNo: "Cummins C500" }, { dgModel: "Kirloskar 250" }), "Cummins C500");
});

test("an empty or blank unit DG model falls back to the site's", () => {
  assert.equal(unitDgModel({ dgModelNo: null }, { dgModel: "Kirloskar 250" }), "Kirloskar 250");
  assert.equal(unitDgModel({ dgModelNo: "   " }, { dgModel: "Kirloskar 250" }), "Kirloskar 250");
  assert.equal(unitDgModel({}, { dgModel: "Kirloskar 250" }), "Kirloskar 250");
});

test("two units of the same order/site each show their own value; one never picks up the other's", () => {
  const site = { dgModel: "Site DG" };
  const a = { dgModelNo: "Unit A DG" };
  const b = { dgModelNo: "Unit B DG" };
  const c = { dgModelNo: null };
  assert.equal(unitDgModel(a, site), "Unit A DG");
  assert.equal(unitDgModel(b, site), "Unit B DG");
  assert.equal(unitDgModel(c, site), "Site DG", "a unit with none shows the site's, not a sibling unit's");
  assert.equal(unitDgModel(c, null), null, "and with no site value it shows nothing, not a sibling's value");
});

test("nothing is invented when the unit and the site both have no value", () => {
  assert.equal(unitDgModel({ dgModelNo: null }, { dgModel: null }), null);
  assert.equal(unitDgModel({ dgModelNo: "" }, { dgModel: "  " }), null);
  assert.equal(unitDgModel(null, null), null);
  assert.equal(unitDgModel(undefined, undefined), null);
});

test("RECD Units list, RECD Unit detail and the AMC unit picker all use the unit-first rule", () => {
  for (const f of ["recd-units/page.tsx", "recd-units/[id]/page.tsx", "amc-orders/page.tsx"]) {
    const src = read(`apps/admin-web/src/app/${f}`);
    assert.match(src, /from "@\/lib\/unitDg"/, f);
    assert.match(src, /unitDgModel\(u(nit)?, u(nit)?\.site\)/, f);
    assert.match(src, /dgModelNo: string \| null/, `${f}: the unit's own value is part of the row type`);
    // the only remaining mention of the site's model is its type declaration (it is never printed directly)
    const reads = src.split("\n").filter((l) => /\.site\?\.dgModel\b/.test(l));
    assert.deepEqual(reads, [], `${f}: the site's DG model is not read directly for display`);
  }
});

test("the customer signing page shows the same six equipment details, with the same labels, as the staff report detail page", () => {
  const sign = read("apps/admin-web/src/app/service-reports/[id]/sign/page.tsx");
  const detail = read("apps/admin-web/src/app/service-reports/[id]/page.tsx");
  const rows = (src: string) =>
    [...src.matchAll(/\["(RECD Unit|RECD Model No|RECD Serial No)", report\.equipment\.(\w+), "(DG Make|DG Model No|DG Serial No)", report\.equipment\.(\w+)\]/g)].map((m) => m.slice(1).join("|"));
  assert.equal(rows(sign).length, 3);
  assert.deepEqual(rows(sign), rows(detail));
  assert.match(sign, /report\.equipment && \(/, "hidden when the report has no equipment details, like the detail page");
  assert.match(sign, /"Not recorded"/);
});
