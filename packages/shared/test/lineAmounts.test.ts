import test from "node:test";
import assert from "node:assert/strict";
import { addOrderLineItemSchema, createOrderSchema, lineAmounts, MAX_ORDER_VALUE, paiseToRupees, toHundredths } from "../src";

test("amounts are exact in paise and GST is rounded half-up", () => {
  assert.equal(toHundredths("1234.5"), 123450n);
  for (const bad of ["", "-1", "1.234", "abc", null, undefined]) assert.equal(toHundredths(bad), null);
  assert.deepEqual(lineAmounts(3, 33.33, 18), { base: 9999n, gst: 1800n, net: 11799n });
  assert.deepEqual(lineAmounts(1, "0.25", "18"), { base: 25n, gst: 5n, net: 30n });
  assert.equal(lineAmounts(1, 100, 100.01).gst, null);
  assert.equal(paiseToRupees(lineAmounts(1, MAX_ORDER_VALUE, 100).net!), 19999999999.98);
});

const order = (over: object = {}) => ({ customerId: "c", productId: "p", quantity: 1, poNumber: "PO", recdSerials: ["SER-1"], ...over });

test("order schema: rate and GST % come as a pair, for every row or for none, within limits", () => {
  const ok = (v: object) => createOrderSchema.safeParse(v).success;
  assert.equal(ok(order()), true, "callers that send neither still work");
  assert.equal(ok(order({ unitRate: 10, gstPercent: 0 })), true);
  assert.equal(ok(order({ unitRate: 10 })), false);
  assert.equal(ok(order({ gstPercent: 18 })), false);
  for (const bad of [{ unitRate: -1, gstPercent: 18 }, { unitRate: 1.234, gstPercent: 18 }, { unitRate: 1, gstPercent: -1 }, { unitRate: 1, gstPercent: 101 }, { unitRate: 1, gstPercent: 5.555 }]) assert.equal(ok(order(bad)), false, JSON.stringify(bad));
  const extra = { productId: "p", quantity: 1, recdSerials: ["SER-2"] };
  assert.equal(ok(order({ unitRate: 10, gstPercent: 5, extraItems: [{ ...extra, unitRate: 1, gstPercent: 12 }] })), true);
  assert.equal(ok(order({ unitRate: 10, gstPercent: 5, extraItems: [{ ...extra, value: 100 }] })), false, "a row without a rate next to a rated one");
  assert.equal(ok(order({ quantity: 2, recdSerials: ["SER-1", "SER-3"], unitRate: MAX_ORDER_VALUE, gstPercent: 0 })), false, "qty x rate too large");
  assert.equal(addOrderLineItemSchema.safeParse({ productId: "p", quantity: 1, recdSerials: ["SER-9"], unitRate: 5 }).success, false);
});
