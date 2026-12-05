/**
 * Real-database tests for per-item values and the order's Total Base Value (orders router, real authentication and Prisma client).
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

describe("item values and Total Base Value against the real test database", { skip }, () => {
  const PREFIX = `IV${Date.now().toString(36).toUpperCase()}`;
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

  const body = (extra: object = {}) => ({ customerId: customer.id, poNumber: po("V"), productId: p1.id, quantity: 2, recdSerials: [sn("A"), sn("A")], ...extra });
  const item = (value?: number) => ({ productId: p2.id, quantity: 1, recdSerials: [sn("B")], ...(value === undefined ? {} : { value }) });
  const read = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { lineItems: { orderBy: { createdAt: "asc" } } } });
  const money = (o: any) => [String(o.value), o.itemValue === null ? null : String(o.itemValue), o.lineItems.map((l: any) => (l.value === null ? null : String(l.value)))];

  test("each item's value is stored on its own row, the order's value is their sum (not the caller's), and GET returns them", async () => {
    const r = track(await call("POST", "/orders", body({ value: 1, itemValue: 50000, extraItems: [item(30000), item(20000.5)] })));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const o = await read(r.body.id);
    assert.equal(String(o.value), "100000.5");
    assert.equal(String(o.itemValue), "50000");
    assert.deepEqual(o.lineItems.map((l: any) => String(l.value)).sort(), ["20000.5", "30000"]);
    const got = await call("GET", `/orders/${r.body.id}`);
    assert.deepEqual([got.body.value, got.body.itemValue, got.body.lineItems.length], ["100000.5", "50000", 2]);
  });

  test("adding and removing items updates the total; an add without a value is refused and saves nothing", async () => {
    const r = track(await call("POST", "/orders", body({ itemValue: 100 })));
    const id = r.body.id;
    const before = await counts();
    assert.equal((await call("POST", `/orders/${id}/line-items`, item())).status, 400);
    assert.equal(await counts(), before);
    const a = await call("POST", `/orders/${id}/line-items`, item(40));
    const b = await call("POST", `/orders/${id}/line-items`, item(2.25));
    assert.deepEqual([a.status, b.status], [201, 201], JSON.stringify([a.body, b.body]));
    assert.equal(String((await read(id)).value), "142.25");
    assert.equal((await call("DELETE", `/orders/${id}/line-items/${a.body.id}`)).status, 204);
    assert.equal(String((await read(id)).value), "102.25");
  });

  test("simultaneous adds both count towards the total", async () => {
    const id = track(await call("POST", "/orders", body({ itemValue: 100 }))).body.id;
    const results = await Promise.all([1, 2, 3, 4].map((v) => call("POST", `/orders/${id}/line-items`, item(v))));
    assert.deepEqual(results.map((x) => x.status), [201, 201, 201, 201]);
    assert.equal(String((await read(id)).value), "110");
  });

  test("an older order (a value, no item values) keeps its recorded value through adds and removes", async () => {
    const id = track(await call("POST", "/orders", body({ value: 75000 }))).body.id;
    assert.deepEqual(money(await read(id)), ["75000", null, []]);
    const withValue = await call("POST", `/orders/${id}/line-items`, item(500));
    const without = await call("POST", `/orders/${id}/line-items`, item());
    assert.deepEqual([withValue.status, without.status], [201, 201]);
    assert.equal(String((await read(id)).value), "75000");
    for (const x of [withValue, without]) assert.equal((await call("DELETE", `/orders/${id}/line-items/${x.body.id}`)).status, 204);
    assert.deepEqual(money(await read(id)), ["75000", null, []]);
  });

  test("a partial set of item values is refused with nothing saved", async () => {
    const before = await counts();
    assert.equal((await call("POST", "/orders", body({ itemValue: 10, extraItems: [item()] }))).status, 400);
    assert.equal(await counts(), before);
  });

  test("site responses (read by customers and vendors) carry no item or order values", async () => {
    const r = track(await call("POST", "/orders", body({ itemValue: 123456, extraItems: [item(654321)] })));
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: r.body.id } });
    const got = await call("GET", `/sites/${site.id}`);
    assert.equal(got.status, 200, JSON.stringify(got.body));
    assert.equal(got.body.order.lineItems.length, 1);
    assert.equal(/123456|654321|777777|"itemValue"/.test(JSON.stringify(got.body)), false);
  });
});
