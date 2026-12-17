/**
 * Real-database tests for editing an order from the Orders list (PATCH /orders/:id): customer, PO, dates, each item's product / quantity / price / GST
 * and each unit's serial and details, including what an edit must refuse.
 *
 * SAFETY: these tests WRITE rows. They refuse to run unless BOTH DATABASE_URL and DIRECT_URL point at the disposable local database, and they only touch
 * rows they create themselves (unique run prefix, removed in `after`).
 */
import "dotenv/config";
import { allowedByTestOverride, expectedTestDatabase } from "../helpers/isolatedDb";
import test, { describe, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";

const ISOLATED = { hosts: ["localhost", "127.0.0.1"], port: "5434", database: "platino_test" };

function pointsAtIsolatedDb(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return ISOLATED.hosts.includes(u.hostname) && u.port === ISOLATED.port && u.pathname === `/${ISOLATED.database}`;
  } catch {
    return false;
  }
}

const isolated = (pointsAtIsolatedDb(process.env.DATABASE_URL) || allowedByTestOverride(process.env.DATABASE_URL)) && (pointsAtIsolatedDb(process.env.DIRECT_URL) || allowedByTestOverride(process.env.DIRECT_URL)) && !!process.env.JWT_SECRET;
const skip = isolated
  ? false
  : "DATABASE_URL / DIRECT_URL are not both the isolated local test database (localhost:5434/platino_test), or JWT_SECRET is missing - refusing to touch any database";

describe("editing an order against the real test database", { skip }, () => {
  const PREFIX = `OE${Date.now().toString(36).toUpperCase()}`;
  const ids = { users: [] as string[], customers: [] as string[], products: [] as string[], orders: [] as string[] };
  let seq = 0;
  let prisma: any;
  let server: Server;
  let base = "";
  let signToken: (p: any) => string;
  let admin: any, sales: any, productId = "", otherProductId = "", custA: any, custB: any;

  const call = async (as: any, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${signToken({ userId: as.id, roleKey: "x", customerId: null })}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const sn = (tag: string) => `${PREFIX}-${tag}-${++seq}`;
  async function order(serials: string[]) {
    const r = await call(admin, "POST", "/orders", { customerId: custA.id, productId, quantity: serials.length, unitRate: 100, gstPercent: 18, poNumber: sn("PO"), recdSerials: serials });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids.orders.push(r.body.id);
    return r.body.id as string;
  }
  const load = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { units: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
  const edit = (id: string, body: unknown, as: any = admin) => call(as, "PATCH", `/orders/${id}`, body);
  const blank = (id: string) => ({ id, recdUnitName: "", recdModelNo: "", dgMake: "", dgSerialNo: "", dgModelNo: "" });

  before(async () => {
    ({ prisma } = await import("../../src/lib/prisma"));
    const [{ db }] = await prisma.$queryRaw`select current_database() as db`;
    assert.equal(db, expectedTestDatabase(ISOLATED.database), "connected to the wrong database - aborting");
    ({ signToken } = await import("../../src/lib/jwt"));
    const { ordersRouter } = await import("../../src/routes/orders");
    const app = express();
    app.use(express.json());
    app.use("/orders", ordersRouter);
    app.use((_e: unknown, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ error: "Internal server error" }); });
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const user = async (key: string) => {
      const role = await prisma.role.findUniqueOrThrow({ where: { key } });
      const u = await prisma.user.create({ data: { name: `${PREFIX} ${key}`, roleId: role.id, isActive: true, mustChangePassword: false } });
      ids.users.push(u.id);
      return u;
    };
    admin = await user("super_admin");
    sales = await user("sales");
    for (const tag of ["ONE", "TWO"]) {
      const p = await prisma.product.create({ data: { name: `${PREFIX} ${tag}`, model: `${PREFIX}-${tag}` } });
      ids.products.push(p.id);
    }
    [productId, otherProductId] = ids.products;
    custA = await prisma.customer.create({ data: { name: `${PREFIX} Alpha` } });
    custB = await prisma.customer.create({ data: { name: `${PREFIX} Beta` } });
    ids.customers.push(custA.id, custB.id);
  });

  after(async () => {
    server?.close();
    if (!prisma) return;
    const where = { orderId: { in: ids.orders } };
    await prisma.recdUnitSerialHistory.deleteMany({ where: { unit: where } });
    await prisma.complaint.deleteMany({ where: { customerId: { in: ids.customers } } });
    await prisma.recdUnit.deleteMany({ where });
    await prisma.site.deleteMany({ where });
    await prisma.orderLineItem.deleteMany({ where });
    await prisma.order.deleteMany({ where: { id: { in: ids.orders } } });
    await prisma.customer.deleteMany({ where: { id: { in: ids.customers } } });
    await prisma.product.deleteMany({ where: { id: { in: ids.products } } });
    await prisma.userAuditLog.deleteMany({ where: { actorId: { in: ids.users } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  test("customer, PO, dates and exhaust hookup are saved; a date can be cleared", async () => {
    const id = await order([sn("S")]);
    const po = sn("NEWPO");
    assert.equal((await edit(id, { customerId: custB.id, poNumber: po, orderDate: "2026-11-02T00:00:00.000Z", poDate: "2026-11-01T00:00:00.000Z", plannedExhaustHookupType: "add_after_existing_exhaust" })).status, 204);
    let o = await load(id);
    assert.deepEqual([o.customerId, o.poNumber, o.orderDate.toISOString(), o.poDate.toISOString(), o.plannedExhaustHookupType], [custB.id, po, "2026-11-02T00:00:00.000Z", "2026-11-01T00:00:00.000Z", "add_after_existing_exhaust"]);
    assert.equal((await edit(id, { poDate: null })).status, 204);
    o = await load(id);
    assert.deepEqual([o.poDate, o.poNumber], [null, po]);
  });

  test("moving an order to a customer that already has its PO number is refused", async () => {
    const po = sn("SAME");
    const first = await order([sn("S")]);
    const second = await order([sn("S")]);
    assert.equal((await edit(first, { customerId: custB.id, poNumber: po })).status, 204);
    const r = await edit(second, { customerId: custB.id, poNumber: po });
    assert.deepEqual([r.status, r.body.code], [409, "DUPLICATE_PO"]);
    assert.equal((await load(second)).customerId, custA.id);
  });

  test("price, GST and quantity: the item value and the order total follow", async () => {
    const id = await order([sn("S")]);
    assert.equal((await edit(id, { items: [{ id: null, unitRate: 250.5, gstPercent: 12 }] })).status, 204);
    let o = await load(id);
    assert.deepEqual([Number(o.unitRate), Number(o.gstPercent), Number(o.itemValue), Number(o.value)], [250.5, 12, 250.5, 250.5]);
    assert.equal((await edit(id, { items: [{ id: null, quantity: 3 }] })).status, 204);
    o = await load(id);
    assert.deepEqual([o.quantity, o.units.length, Number(o.itemValue), Number(o.value)], [3, 3, 751.5, 751.5]);
    assert.equal(o.units.filter((u: any) => !u.serialNo).length, 2);
  });

  test("a second item's price and product are edited on that item only", async () => {
    const id = await order([sn("S")]);
    const li = await prisma.orderLineItem.create({ data: { orderId: id, productId, quantity: 2, unitRate: 10, gstPercent: 5, value: 20 } });
    assert.equal((await edit(id, { items: [{ id: li.id, productId: otherProductId, unitRate: 40, gstPercent: 5 }] })).status, 204);
    const after = await prisma.orderLineItem.findUniqueOrThrow({ where: { id: li.id } });
    const o = await load(id);
    assert.deepEqual([after.productId, Number(after.value), o.productId, Number(o.itemValue), Number(o.value)], [otherProductId, 80, productId, 100, 180]);
  });

  test("lowering the quantity removes only units without a serial number", async () => {
    const serial = sn("S");
    const id = await order([serial, "", ""]);
    assert.equal((await edit(id, { items: [{ id: null, quantity: 1 }] })).status, 204);
    assert.deepEqual((await load(id)).units.map((u: any) => u.serialNo), [serial.toUpperCase()]);
    const two = await order([sn("S"), sn("S")]);
    const r = await edit(two, { items: [{ id: null, quantity: 1 }] });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /cannot go below 2/);
    assert.equal((await load(two)).units.length, 2);
  });

  test("raising the quantity saves each added unit's own serial and equipment details; rows left out are pending", async () => {
    const first = sn("S");
    const id = await order([first]);
    const before = (await load(id)).units[0];
    const added = sn("ADD").toUpperCase();
    assert.equal((await edit(id, { items: [{ id: null, quantity: 3, newUnits: [{ serialNo: added, modelNo: "M-2", dgMake: "Cummins", dgSerialNo: "DGS-2", dgModelNo: "DGM-2" }] }] })).status, 204);
    const o = await load(id);
    assert.deepEqual(o.units.map((u: any) => [u.serialNo, u.recdModelNo, u.dgMake, u.dgSerialNo, u.dgModelNo]), [[first.toUpperCase(), null, null, null, null], [added, "M-2", "Cummins", "DGS-2", "DGM-2"], [null, null, null, null, null]]);
    assert.equal(o.units[0].id, before.id);
  });

  test("added units: more rows than the quantity, or a serial already in use, save nothing", async () => {
    const taken = sn("S");
    await order([taken]);
    const id = await order([sn("S")]);
    assert.equal((await edit(id, { items: [{ id: null, newUnits: [{ dgMake: "x" }] }] })).status, 400);
    assert.equal((await edit(id, { items: [{ id: null, quantity: 2, newUnits: [{ serialNo: taken }] }] })).status, 409);
    const o = await load(id);
    assert.deepEqual([o.quantity, o.units.length], [1, 1]);
  });

  test("only the equipment boxes that are sent change; the unit's other saved values stay", async () => {
    const id = await order([sn("S")]);
    const unit = (await load(id)).units[0];
    await prisma.recdUnit.update({ where: { id: unit.id }, data: { recdUnitName: "Old name", recdModelNo: "M-1", dgMake: "Kirloskar" } });
    assert.equal((await edit(id, { units: [{ id: unit.id, dgMake: "Cummins" }] })).status, 204);
    const u = (await load(id)).units[0];
    assert.deepEqual([u.recdUnitName, u.recdModelNo, u.dgMake, u.serialNo], ["Old name", "M-1", "Cummins", unit.serialNo]);
  });

  test("KVA is saved per unit, on create-by-edit and on update, and can be cleared", async () => {
    const id = await order([sn("S")]);
    const unit = (await load(id)).units[0];
    assert.equal(unit.kva, null);
    assert.equal((await edit(id, { units: [{ id: unit.id, kva: 125.5 }], items: [{ id: null, quantity: 2, newUnits: [{ kva: 380 }] }] })).status, 204);
    let o = await load(id);
    assert.deepEqual(o.units.map((u: any) => u.kva === null ? null : Number(u.kva)), [125.5, 380]);
    assert.equal((await edit(id, { units: [{ id: unit.id, kva: null }] })).status, 204);
    o = await load(id);
    assert.deepEqual(o.units.map((u: any) => u.kva === null ? null : Number(u.kva)), [null, 380]);
    assert.equal((await edit(id, { units: [{ id: unit.id, kva: -1 }] })).status, 400);
  });

  test("an item row can be added to the order, with its units, and removed again", async () => {
    const id = await order([sn("S")]);
    const productId = (await load(id)).productId;
    assert.equal((await edit(id, { addItems: [{ productId, quantity: 2, unitRate: 500, gstPercent: 18, newUnits: [{ kva: 62.5, dgMake: "Cummins" }] }] })).status, 204);
    let o = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lineItems: true, units: true } });
    assert.equal(o.lineItems.length, 1);
    assert.equal(Number(o.lineItems[0].value), 1000);
    assert.equal(o.units.filter((u) => u.lineItemId === o.lineItems[0].id).length, 2);
    assert.equal((await edit(id, { removeItems: [o.lineItems[0].id] })).status, 204);
    o = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lineItems: true, units: true } });
    assert.deepEqual([o.lineItems.length, o.units.length], [0, 1]);
  });

  test("removing the first item moves the next one up; an item with a serial, or the only item, is not removed", async () => {
    const withSerial = await order([sn("S")]);
    const productId = (await load(withSerial)).productId;
    assert.equal((await edit(withSerial, { removeItems: [null], addItems: [{ productId, quantity: 1, unitRate: 10, gstPercent: 0 }] })).status, 409);
    assert.equal(await prisma.orderLineItem.count({ where: { orderId: withSerial } }), 0, "nothing was saved");

    const id = await order([sn("S")]);
    await prisma.recdUnit.updateMany({ where: { orderId: id }, data: { serialNo: null } });
    assert.equal((await edit(id, { removeItems: [null] })).status, 400);
    assert.equal((await edit(id, { removeItems: [null], addItems: [{ productId, quantity: 3, unitRate: 200, gstPercent: 5, newUnits: [{ dgMake: "Kept" }] }] })).status, 204);
    const o = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lineItems: true, units: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
    assert.deepEqual([o.quantity, Number(o.unitRate), Number(o.itemValue), o.lineItems.length], [3, 200, 600, 0]);
    assert.deepEqual(o.units.map((u) => [u.lineItemId, u.dgMake]), [[null, "Kept"], [null, null], [null, null]]);
  });

  test("serials: a pending one is filled in; a saved one needs an administrator and a reason, and the change is logged", async () => {
    const id = await order([""]);
    const unit = (await load(id)).units[0];
    const first = sn("FIRST").toUpperCase();
    assert.equal((await edit(id, { units: [{ ...blank(unit.id), serialNo: first }] }, sales)).status, 204);
    const fixed = sn("FIXED").toUpperCase();
    const change = { units: [{ ...blank(unit.id), serialNo: fixed, expectedSerialNo: first }] };
    assert.equal((await edit(id, { ...change, serialReason: "typo" }, sales)).status, 403);
    assert.equal((await edit(id, change)).status, 400);
    assert.equal((await load(id)).units[0].serialNo, first);
    assert.equal((await edit(id, { ...change, serialReason: "typed wrongly" })).status, 204);
    const history = await prisma.recdUnitSerialHistory.findMany({ where: { unitId: unit.id } });
    assert.deepEqual(history.map((h: any) => [h.previousSerialNo, h.newSerialNo, h.reason, h.actorId]), [[first, fixed, "typed wrongly", admin.id]]);
  });

  test("a serial already used by another unit is refused and nothing else from that edit is saved", async () => {
    const taken = sn("S");
    await order([taken]);
    const id = await order([""]);
    const unit = (await load(id)).units[0];
    const r = await edit(id, { orderDate: "2026-11-02T00:00:00.000Z", units: [{ ...blank(unit.id), serialNo: taken }] });
    assert.equal(r.status, 409);
    const o = await load(id);
    assert.deepEqual([o.orderDate, o.units[0].serialNo], [null, null]);
  });

  test("an order with a service ticket keeps its customer", async () => {
    const id = await order([sn("S")]);
    const o = await load(id);
    await prisma.complaint.create({ data: { ticketNumber: sn("T"), customerId: custA.id, siteId: o.units[0].siteId, unitId: o.units[0].id, category: "non_performance", description: "test", severity: "medium" } });
    const r = await edit(id, { customerId: custB.id });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /customer of this order cannot be changed/);
    assert.equal((await load(id)).customerId, custA.id);
  });
});
