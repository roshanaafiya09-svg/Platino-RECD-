/**
 * Real-database tests for orders with SEVERAL item rows under one PO: through the real orders router, real authentication and the real Prisma client.
 *
 * Covers: the example order (82.5 kVA x 2, 100 kVA x 1, 125 kVA x 3 = 6 units) is ONE order with one PO number and one site; row 1 is the order's own item and
 * the other rows are its line items, each with its own capacity, quantity and product; every unit has its own serial and belongs to the right row; the order
 * is read back with all rows; single-item orders (with or without a capacity) still work exactly as before; and bad input (a serial repeated across rows or
 * already registered, a wrong serial count, an unknown product, a bad capacity) is refused with NOTHING saved (no order, site, row or unit left behind).
 *
 * SAFETY: these tests WRITE rows. They refuse to run unless BOTH DATABASE_URL and DIRECT_URL point at a disposable local database (localhost:5434/platino_test,
 * or the explicit throw-away override in test/helpers/isolatedDb.ts) and they only touch rows they create themselves (unique run prefix, removed in `after`).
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

describe("orders with several item rows under one PO against the real test database", { skip }, () => {
  const PREFIX = `MI${Date.now().toString(36).toUpperCase()}`;
  const ids = { users: new Set<string>(), customers: new Set<string>(), products: new Set<string>(), orders: new Set<string>() };
  let seq = 0;
  const realConsole = { log: console.log, error: console.error };

  let prisma: any;
  let server: Server;
  let base = "";
  let signToken: (p: any) => string;
  let mgmt: any;
  let customer: any;
  let p1: any, p2: any, p3: any;

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${signToken({ userId: mgmt.id, roleKey: "x", customerId: null })}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, body: json };
  };
  const sn = (tag: string) => `${PREFIX}-${tag}-${++seq}`;
  const po = (tag: string) => `${PREFIX}-PO-${tag}-${++seq}`;
  const track = (r: { status: number; body: any }) => { if (r.status === 201) ids.orders.add(r.body.id); return r; };
  const counts = async () => JSON.stringify({ o: await prisma.order.count(), s: await prisma.site.count(), li: await prisma.orderLineItem.count(), u: await prisma.recdUnit.count() });

  /** The example from the requirement. */
  const exampleBody = (poNumber: string, serials = [sn("A"), sn("A"), sn("B"), sn("C"), sn("C"), sn("C")]) => ({
    customerId: customer.id, poNumber, value: 5000,
    productId: p1.id, quantity: 2, capacityKva: 82.5, recdSerials: [serials[0], serials[1]],
    extraItems: [
      { productId: p2.id, quantity: 1, capacityKva: 100, recdSerials: [serials[2]] },
      { productId: p3.id, quantity: 3, capacityKva: 125, recdSerials: [serials[3], serials[4], serials[5]] },
    ],
  });

  before(async () => {
    console.log = () => {};
    console.error = () => {};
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
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "management" } });
    mgmt = await prisma.user.create({ data: { name: `${PREFIX} manager`, roleId: role.id, isActive: true, mustChangePassword: false } });
    ids.users.add(mgmt.id);
    customer = await prisma.customer.create({ data: { name: `${PREFIX} Test Customer` } });
    ids.customers.add(customer.id);
    for (const [k, cap] of [["p1", 82.5], ["p2", 100], ["p3", 125]] as const) {
      const p = await prisma.product.create({ data: { name: `${PREFIX} ${k} RECD`, model: `${PREFIX}-${k}`, capacityKva: cap } });
      ids.products.add(p.id);
      if (k === "p1") p1 = p; else if (k === "p2") p2 = p; else p3 = p;
    }
  });

  after(async () => {
    server?.close();
    try {
      if (prisma) {
        const orderIds = [...ids.orders];
        await prisma.recdUnit.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.site.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.order.deleteMany({ where: { id: { in: orderIds } } }); // its line items cascade
        await prisma.customer.deleteMany({ where: { id: { in: [...ids.customers] } } });
        await prisma.product.deleteMany({ where: { id: { in: [...ids.products] } } });
        await prisma.user.deleteMany({ where: { id: { in: [...ids.users] } } });
      }
    } finally {
      await prisma?.$disconnect();
      console.log = realConsole.log;
      console.error = realConsole.error;
    }
  });

  test("migration: capacityKva is a NEW nullable decimal column on Order and on OrderLineItem; nothing else about them changed", async () => {
    const cols: Array<{ table_name: string; column_name: string; is_nullable: string; data_type: string }> = await prisma.$queryRaw`
      select table_name, column_name, is_nullable, data_type from information_schema.columns where table_schema='public' and table_name in ('Order','OrderLineItem') and column_name='capacityKva'`;
    assert.equal(cols.length, 2);
    for (const c of cols) { assert.equal(c.is_nullable, "YES"); assert.equal(c.data_type, "numeric"); }
  });

  test("the example order: ONE order, ONE PO, ONE site, three item rows (82.5 kVA x 2, 100 kVA x 1, 125 kVA x 3), total quantity 6", async () => {
    const poNumber = po("EX");
    const body = exampleBody(poNumber);
    const r = track(await call("POST", "/orders", body));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(await prisma.order.count({ where: { customerId: customer.id, poNumber } }), 1, "one order against this PO - not three");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: r.body.id }, include: { lineItems: { orderBy: { createdAt: "asc" } }, units: true, site: true } });
    assert.equal(order.poNumber, poNumber);
    // row 1 is the order's own item; rows 2 and 3 are its line items - all under THIS order id
    assert.deepEqual([order.productId, order.quantity, Number(order.capacityKva)], [p1.id, 2, 82.5]);
    assert.equal(order.lineItems.length, 2);
    assert.ok(order.lineItems.every((li: any) => li.orderId === order.id), "every extra row belongs to the same order id (and so to the same PO number)");
    assert.deepEqual(order.lineItems.map((li: any) => [li.productId, li.quantity, Number(li.capacityKva)]), [[p2.id, 1, 100], [p3.id, 3, 125]]);
    const total = order.quantity + order.lineItems.reduce((n: number, li: any) => n + li.quantity, 0);
    assert.equal(total, 6, "Total Quantity: 6");
    assert.ok(order.site, "one site for the order");
    assert.equal(await prisma.site.count({ where: { orderId: order.id } }), 1);
    // units: 6, one per quantity, each with its own serial and the right row
    assert.equal(order.units.length, 6);
    assert.equal(new Set(order.units.map((u: any) => u.serialNo)).size, 6, "six different serials");
    assert.ok(order.units.every((u: any) => u.orderId === order.id && u.siteId === order.site.id));
    const own = order.units.filter((u: any) => u.lineItemId === null).map((u: any) => u.serialNo).sort();
    assert.deepEqual(own, [...body.recdSerials].sort(), "row 1's units are the order's own");
    for (const [i, li] of order.lineItems.entries()) {
      const mine = order.units.filter((u: any) => u.lineItemId === li.id);
      assert.deepEqual(mine.map((u: any) => u.serialNo).sort(), [...body.extraItems[i].recdSerials].sort(), `row ${i + 2}'s units belong to that row`);
      assert.ok(mine.every((u: any) => u.productId === li.productId), "a unit carries its row's product");
    }
  });

  test("the order is read back with ALL its rows under the same order and PO (GET /orders/:id and the list)", async () => {
    const poNumber = po("RB");
    const r = track(await call("POST", "/orders", exampleBody(poNumber)));
    assert.equal(r.status, 201);
    const d = await call("GET", `/orders/${r.body.id}`);
    assert.equal(d.status, 200);
    assert.equal(d.body.poNumber, poNumber);
    assert.deepEqual([d.body.product.id, d.body.quantity, parseFloat(d.body.capacityKva)], [p1.id, 2, 82.5]);
    assert.deepEqual(d.body.lineItems.map((li: any) => [li.product.id, li.quantity, parseFloat(li.capacityKva)]), [[p2.id, 1, 100], [p3.id, 3, 125]]);
    assert.equal(d.body.units.length, 6);
    const list = (await call("GET", "/orders")).body as any[];
    const inList = list.filter((o) => o.poNumber === poNumber);
    assert.equal(inList.length, 1, "listed once, as one order");
    assert.equal(inList[0].lineItems.length, 2);
  });

  test("rows are independent: a different mix of rows (one extra row, many extra rows, the same product twice) all save under the one order", async () => {
    const two = track(await call("POST", "/orders", { customerId: customer.id, poNumber: po("TWO"), productId: p1.id, quantity: 1, capacityKva: 82.5, recdSerials: [sn("T")], extraItems: [{ productId: p1.id, quantity: 2, capacityKva: 100, recdSerials: [sn("T"), sn("T")] }] }));
    assert.equal(two.status, 201, JSON.stringify(two.body));
    const o2 = await prisma.order.findUniqueOrThrow({ where: { id: two.body.id }, include: { lineItems: true } });
    assert.deepEqual(o2.lineItems.map((li: any) => [li.productId, li.quantity, Number(li.capacityKva)]), [[p1.id, 2, 100]], "the same product on two rows with different capacities is fine");
    const many = track(await call("POST", "/orders", {
      customerId: customer.id, poNumber: po("MANY"), productId: p1.id, quantity: 1, recdSerials: [sn("M")],
      extraItems: Array.from({ length: 5 }, (_, i) => ({ productId: [p1, p2, p3][i % 3].id, quantity: 1, capacityKva: 50 + i, recdSerials: [sn("M")] })),
    }));
    assert.equal(many.status, 201, JSON.stringify(many.body));
    assert.equal(await prisma.orderLineItem.count({ where: { orderId: many.body.id } }), 5);
    assert.equal(await prisma.recdUnit.count({ where: { orderId: many.body.id } }), 6);
  });

  test("a single-item order still works exactly as before (with or without a capacity); no line items are created", async () => {
    const plain = track(await call("POST", "/orders", { customerId: customer.id, poNumber: po("ONE"), productId: p1.id, quantity: 2, recdSerials: [sn("P"), sn("P")] }));
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    const o = await prisma.order.findUniqueOrThrow({ where: { id: plain.body.id }, include: { lineItems: true, units: true } });
    assert.deepEqual([o.quantity, o.capacityKva, o.lineItems.length, o.units.length], [2, null, 0, 2]);
    const withCap = track(await call("POST", "/orders", { customerId: customer.id, poNumber: po("ONECAP"), productId: p2.id, quantity: 1, capacityKva: 100, recdSerials: [sn("Q")], extraItems: [] }));
    assert.equal(withCap.status, 201, JSON.stringify(withCap.body));
    const o2 = await prisma.order.findUniqueOrThrow({ where: { id: withCap.body.id }, include: { lineItems: true } });
    assert.deepEqual([Number(o2.capacityKva), o2.lineItems.length], [100, 0], "an empty extraItems list is a single-item order");
  });

  test("the order's PO rules apply to the whole order: a second order with the same PO is refused unless knowingly allowed, and nothing is left behind", async () => {
    const poNumber = po("DUP");
    assert.equal(track(await call("POST", "/orders", exampleBody(poNumber))).status, 201);
    const before = await counts();
    const dup = await call("POST", "/orders", exampleBody(poNumber));
    assert.ok(dup.status >= 400 && dup.status < 500, JSON.stringify(dup));
    assert.equal(await counts(), before, "the refused order saved no order, site, item row or unit");
  });

  test("bad input is refused and saves NOTHING: repeated serial across rows, a serial already registered, wrong serial count, unknown product, bad capacity, too many rows", async () => {
    const taken = sn("TAKEN");
    assert.equal(track(await call("POST", "/orders", { customerId: customer.id, poNumber: po("T"), productId: p1.id, quantity: 1, recdSerials: [taken] })).status, 201);
    const before = await counts();
    const same = sn("SAME");
    const cases: Array<[string, any, number[]]> = [
      ["the same serial on two different rows", { ...exampleBody(po("B1")), extraItems: [{ productId: p2.id, quantity: 1, capacityKva: 100, recdSerials: [same] }, { productId: p3.id, quantity: 1, capacityKva: 125, recdSerials: [same] }], quantity: 1, recdSerials: [sn("X")] }, [400]],
      ["the same serial on row 1 and an extra row", { ...exampleBody(po("B2")), quantity: 1, recdSerials: [same], extraItems: [{ productId: p2.id, quantity: 1, capacityKva: 100, recdSerials: [same] }] }, [400]],
      ["a serial already registered, on an extra row", { ...exampleBody(po("B3")), quantity: 1, recdSerials: [sn("Y")], extraItems: [{ productId: p2.id, quantity: 1, capacityKva: 100, recdSerials: [taken] }] }, [409]],
      ["too few serials on an extra row", { ...exampleBody(po("B4")), quantity: 1, recdSerials: [sn("Z")], extraItems: [{ productId: p2.id, quantity: 2, capacityKva: 100, recdSerials: [sn("Z")] }] }, [400]],
      ["an unknown product on an extra row", { ...exampleBody(po("B5")), quantity: 1, recdSerials: [sn("W")], extraItems: [{ productId: "no-such-product", quantity: 1, capacityKva: 100, recdSerials: [sn("W")] }] }, [400]],
      ["a capacity of zero", { ...exampleBody(po("B6")), capacityKva: 0 }, [400]],
      ["a negative capacity on an extra row", { ...exampleBody(po("B7")), quantity: 1, recdSerials: [sn("V")], extraItems: [{ productId: p2.id, quantity: 1, capacityKva: -5, recdSerials: [sn("V")] }] }, [400]],
      ["quantity 0 on an extra row", { ...exampleBody(po("B8")), quantity: 1, recdSerials: [sn("U")], extraItems: [{ productId: p2.id, quantity: 0, capacityKva: 100, recdSerials: [] }] }, [400]],
      ["more than 30 extra rows", { ...exampleBody(po("B9")), quantity: 1, recdSerials: [sn("S")], extraItems: Array.from({ length: 31 }, () => ({ productId: p2.id, quantity: 1, capacityKva: 100, recdSerials: [sn("S")] })) }, [400]],
    ];
    for (const [label, body, statuses] of cases) {
      const r = await call("POST", "/orders", body);
      assert.ok(statuses.includes(r.status), `${label}: got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.equal(await counts(), before, `${label}: nothing was saved`);
    }
  });
});
