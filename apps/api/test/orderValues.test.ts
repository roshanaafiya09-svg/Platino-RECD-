// Item values and Total Base Value: the sum rule and what the request schema accepts. The database behaviour is in test/db/orderItemValues.db.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { addOrderLineItemSchema, createOrderSchema } from "@recd/shared";
import { totalBaseValue } from "../src/lib/orderValues";

test("the total is the exact sum, and null as soon as one item has no value", () => {
  assert.equal(totalBaseValue([50000, 30000, 20000])!.toString(), "100000");
  assert.equal(totalBaseValue([0.1, 0.2])!.toString(), "0.3");
  assert.equal(totalBaseValue([50000, null]), null);
  assert.equal(totalBaseValue([undefined]), null);
});

const base = { customerId: "c", productId: "p", quantity: 1, recdSerials: ["AAA-1"], poNumber: "PO" };
const extra = { productId: "p", quantity: 1, recdSerials: ["BBB-1"] };
const ok = (body: unknown) => createOrderSchema.safeParse(body).success;

test("item values are all or none, non-negative, at most two decimals, and the total must fit", () => {
  assert.equal(ok(base), true, "no item values (AI assistant, older callers)");
  assert.equal(ok({ ...base, itemValue: 10, extraItems: [{ ...extra, value: 20.55 }] }), true);
  assert.equal(ok({ ...base, itemValue: 10, extraItems: [extra] }), false, "a row without a value");
  assert.equal(ok({ ...base, extraItems: [{ ...extra, value: 20 }] }), false, "the first row without a value");
  for (const bad of [-1, 1.234, 1e11]) assert.equal(ok({ ...base, itemValue: bad }), false, String(bad));
  assert.equal(ok({ ...base, itemValue: 9999999999, extraItems: [{ ...extra, value: 9999999999 }] }), false);
  assert.equal(addOrderLineItemSchema.safeParse({ ...extra, value: -5 }).success, false);
});
