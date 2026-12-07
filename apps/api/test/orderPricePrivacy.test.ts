// The assistant's order detail spreads the whole order row, so every per-item price column must be removed there for customers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(resolve(__dirname, "../src/agent/tools/appDetailTool.ts"), "utf8");
const safe = readFileSync(resolve(__dirname, "../src/lib/safeSelect.ts"), "utf8");

test("customers get no item value, unit rate or GST % from the assistant's order detail", () => {
  assert.match(src, /const hidden = \{ value: undefined, unitRate: undefined, gstPercent: undefined \};/);
  assert.match(src, /itemValue: undefined, unitRate: undefined, gstPercent: undefined, lineItems: order\.lineItems\?\.map\(\(li\) => \(\{ \.\.\.li, \.\.\.hidden \}\)\)/);
});

test("the field lists behind site responses do not include the price columns", () => {
  assert.equal(/\b(unitRate|gstPercent|itemValue)\s*:\s*true/.test(safe), false);
});
