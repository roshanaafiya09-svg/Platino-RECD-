// createOrderSchema with several item rows (extraItems) under one order / PO: the rules the API enforces before anything is saved.
import test from "node:test";
import assert from "node:assert/strict";
import { createOrderSchema, MAX_ORDER_ITEM_QUANTITY } from "../src";

const single = { customerId: "c", productId: "p1", quantity: 2, poNumber: "PO-1", recdSerials: ["AAA-1", "AAA-2"] };
const example = {
  ...single, capacityKva: 82.5,
  extraItems: [
    { productId: "p2", quantity: 1, capacityKva: 100, recdSerials: ["BBB-1"] },
    { productId: "p3", quantity: 3, capacityKva: 125, recdSerials: ["CCC-1", "CCC-2", "CCC-3"] },
  ],
};

test("a single-item order (no capacity, no extra rows) is still valid exactly as before", () => {
  assert.ok(createOrderSchema.safeParse(single).success);
  assert.ok(createOrderSchema.safeParse({ ...single, extraItems: [] }).success);
});

test("the example order (82.5 kVA x 2, 100 kVA x 1, 125 kVA x 3) is one valid order", () => {
  const r = createOrderSchema.safeParse(example);
  assert.ok(r.success, JSON.stringify(r.success ? "" : r.error.issues));
  if (r.success) {
    assert.equal(r.data.extraItems?.length, 2);
    assert.equal(r.data.quantity + (r.data.extraItems ?? []).reduce((n, i) => n + i.quantity, 0), 6);
    assert.equal(r.data.capacityKva, 82.5);
  }
});

test("each extra row needs its own product, a positive whole quantity, one serial per unit, and a positive capacity when given", () => {
  const withRow = (row: Record<string, unknown>) => createOrderSchema.safeParse({ ...single, extraItems: [{ productId: "p2", quantity: 1, capacityKva: 100, recdSerials: ["BBB-1"], ...row }] }).success;
  assert.ok(withRow({}));
  assert.equal(withRow({ productId: "" }), false);
  assert.equal(withRow({ quantity: 0 }), false);
  assert.equal(withRow({ quantity: 1.5 }), false);
  assert.equal(withRow({ quantity: 51, recdSerials: Array.from({ length: 51 }, (_, i) => `ZZZ-${i}X`) }), false, "at most 50 units in a row");
  assert.equal(withRow({ quantity: 2 }), false, "one serial short");
  assert.equal(withRow({ capacityKva: 0 }), false);
  assert.equal(withRow({ capacityKva: -1 }), false);
  assert.ok(withRow({ capacityKva: undefined }), "capacity is optional for the API (the form asks for it)");
  assert.equal(createOrderSchema.safeParse({ ...single, capacityKva: 0 }).success, false);
});

test("a serial can belong to one unit only - repeated within a row, across rows, or between row 1 and another row is refused", () => {
  assert.equal(createOrderSchema.safeParse({ ...example, extraItems: [{ productId: "p2", quantity: 2, recdSerials: ["BBB-1", "BBB-1"] }] }).success, false);
  assert.equal(createOrderSchema.safeParse({ ...example, extraItems: [{ productId: "p2", quantity: 1, recdSerials: ["AAA-1"] }] }).success, false, "same as row 1");
  assert.equal(createOrderSchema.safeParse({ ...example, extraItems: [{ productId: "p2", quantity: 1, recdSerials: ["BBB-1"] }, { productId: "p3", quantity: 1, recdSerials: ["BBB-1"] }] }).success, false, "across extra rows");
});

test("serials are optional on a new order: blanks pass and are never duplicates, typed ones keep the same rules", () => {
  const blank = createOrderSchema.safeParse({ ...single, quantity: 2, recdSerials: ["", "  "], extraItems: [{ productId: "p2", quantity: 1, recdSerials: [""] }] });
  assert.ok(blank.success);
  assert.deepEqual(blank.data.recdSerials, ["", ""]);
  const mixed = createOrderSchema.safeParse({ ...single, quantity: 2, recdSerials: [" abc-9 ", ""] });
  assert.deepEqual(mixed.success && mixed.data.recdSerials, ["ABC-9", ""]);
  assert.equal(createOrderSchema.safeParse({ ...single, recdSerials: ["AB"] }).success, false, "too short");
  assert.equal(createOrderSchema.safeParse({ ...single, recdSerials: ["bad serial!"] }).success, false);
  assert.equal(createOrderSchema.safeParse({ ...single, recdSerials: [] }).success, false, "still one entry per unit");
});

test("per-unit RECD details must cover every unit of the row (or be omitted); at most 30 extra rows", () => {
  assert.equal(createOrderSchema.safeParse({ ...single, extraItems: [{ productId: "p2", quantity: 2, recdSerials: ["BBB-1", "BBB-2"], recdUnitDetails: [{ modelNo: "m" }] }] }).success, false);
  assert.ok(createOrderSchema.safeParse({ ...single, extraItems: [{ productId: "p2", quantity: 2, recdSerials: ["BBB-1", "BBB-2"], recdUnitDetails: [{ modelNo: "m" }, {}] }] }).success);
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ productId: "p2", quantity: 1, recdSerials: [`ROW-${i}X`] }));
  assert.ok(createOrderSchema.safeParse({ ...single, extraItems: many(30) }).success);
  assert.equal(createOrderSchema.safeParse({ ...single, extraItems: many(31) }).success, false);
});

test("the first item holds 1 to 50 whole units, the same limit as every extra item", () => {
  const withQty = (quantity: number) => ({ ...single, quantity, recdSerials: Array(Math.max(0, Math.trunc(quantity) || 0)).fill("") });
  assert.equal(MAX_ORDER_ITEM_QUANTITY, 50);
  for (const ok of [1, 2, 50]) assert.ok(createOrderSchema.safeParse(withQty(ok)).success, `quantity ${ok}`);
  for (const bad of [51, 100, 0, -1, 2.5]) assert.equal(createOrderSchema.safeParse(withQty(bad)).success, false, `quantity ${bad}`);
  assert.equal(createOrderSchema.safeParse({ ...single, quantity: "3" }).success, false, "text is not a quantity");
  assert.equal(createOrderSchema.safeParse({ ...single, quantity: null }).success, false);
  const extra = (quantity: number) => ({ ...single, extraItems: [{ productId: "p2", quantity, recdSerials: Array(quantity).fill("") }] });
  assert.ok(createOrderSchema.safeParse(extra(50)).success);
  assert.equal(createOrderSchema.safeParse(extra(51)).success, false, "an extra item is still capped at 50");
});
