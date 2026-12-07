/**
 * Real-database tests for the per-item unit rate and GST % (orders router, real authentication and Prisma client).
 * SAFETY: these tests WRITE rows and refuse to run unless both connection URLs point at a disposable local database; they remove what they create.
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

describe("unit rate and GST % against the real test database", { skip }, () => {
  const PREFIX = `RG${Date.now().toString(36).toUpperCase()}`;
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

  before(async () => {
    console.log = () => {};
    console.error = () => {};
    ({ prisma } = await import("../../src/lib/prisma"));
    const [{ db }] = await prisma.$queryRaw`select current_database() as db`;
    assert.equal(db, expectedTestDatabase(ISOLATED.database), "connected to the wrong database - aborting");
    ({ signToken } = await import("../../src/lib/jwt"));
    const { ordersRouter } = await import("../../src/routes/orders");
    const { sitesRouter } = await import("../../src/routes/sites");
    const app = express();
    app.use(express.json());
    app.use("/orders", ordersRouter);
    app.use("/sites", sitesRouter);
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

  const money = (v: any) => (v === null ? null : Number(v));
  const newOrder = (over: object = {}) => ({ customerId: customer.id, productId: p1.id, quantity: 2, poNumber: po("R"), recdSerials: [sn("A"), sn("A")], ...over });

  test("create and reopen: rate and GST % are saved per item, the value is quantity x rate (the caller's figure is ignored)", async () => {
    const r = track(await call("POST", "/orders", newOrder({ itemValue: 1, value: 1, unitRate: 35000, gstPercent: 18, extraItems: [{ productId: p2.id, quantity: 3, recdSerials: [sn("B"), sn("B"), sn("B")], unitRate: 33.33, gstPercent: 5, value: 7 }] })));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const { body } = await call("GET", `/orders/${r.body.id}`);
    assert.deepEqual([body.unitRate, body.gstPercent, body.itemValue, body.value].map(money), [35000, 18, 70000, 70099.99]);
    assert.deepEqual([body.lineItems[0].unitRate, body.lineItems[0].gstPercent, body.lineItems[0].value].map(money), [33.33, 5, 99.99]);

    const added = await call("POST", `/orders/${r.body.id}/line-items`, { productId: p3.id, quantity: 1, recdSerials: [sn("C")], unitRate: 30000.75, gstPercent: 12 });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(money((await call("GET", `/orders/${r.body.id}`)).body.value), 100100.74);
    assert.equal((await call("DELETE", `/orders/${r.body.id}/line-items/${added.body.id}`)).status < 300, true);
    assert.equal(money((await call("GET", `/orders/${r.body.id}`)).body.value), 70099.99);
  });

  test("an older order keeps its recorded total and has no rate or GST %, even after an item is added", async () => {
    const r = track(await call("POST", "/orders", newOrder({ value: 125000 })));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await call("POST", `/orders/${r.body.id}/line-items`, { productId: p2.id, quantity: 1, recdSerials: [sn("D")], unitRate: 100, gstPercent: 18 })).status, 201);
    const { body } = await call("GET", `/orders/${r.body.id}`);
    assert.deepEqual([body.unitRate, body.gstPercent, body.itemValue, body.value].map(money), [null, null, null, 125000]);
  });

  test("invalid rate or GST % is refused and nothing is written", async () => {
    const before = await counts();
    for (const bad of [{ unitRate: 10 }, { gstPercent: 18 }, { unitRate: -1, gstPercent: 1 }, { unitRate: 1, gstPercent: 101 }]) assert.equal((await call("POST", "/orders", newOrder(bad))).status, 400, JSON.stringify(bad));
    assert.equal(await counts(), before);
  });

  test("site responses (read by customers and vendors) carry no unit rate, GST % or amounts", async () => {
    const r = track(await call("POST", "/orders", newOrder({ unitRate: 61728, gstPercent: 18, extraItems: [{ productId: p2.id, quantity: 1, recdSerials: [sn("E")], unitRate: 654321, gstPercent: 5 }] })));
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: r.body.id } });
    const got = await call("GET", `/sites/${site.id}`);
    assert.equal(got.status, 200, JSON.stringify(got.body));
    assert.equal(/61728|123456|654321|"unitRate"|"gstPercent"|"itemValue"/.test(JSON.stringify(got.body)), false);
  });
});
