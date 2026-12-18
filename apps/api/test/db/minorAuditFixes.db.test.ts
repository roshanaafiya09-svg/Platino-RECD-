/**
 * Real-database regression tests for the minor audit fixes: item capacity cannot be negative, an item model is unique ignoring letter case, an AMC PO number
 * is unique per customer, and PUT /settings validates what it is given.
 *
 * SAFETY: they WRITE rows and refuse to run unless DATABASE_URL and DIRECT_URL both point at the disposable local test database. They only touch rows they
 * create (unique run prefix, removed in `after`); the company-settings row is read first and put back exactly as it was.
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

describe("minor audit fixes against the real test database", { skip }, () => {
  const PREFIX = `MF${Date.now().toString(36).toUpperCase()}`;
  const ids = { users: new Set<string>(), customers: new Set<string>(), products: new Set<string>(), orders: new Set<string>(), amc: new Set<string>() };
  const realConsole = { log: console.log, error: console.error };
  let prisma: any; let server: Server; let base = ""; let signToken: (p: any) => string; let mgmt: any; let admin: any;
  let settingsBefore: any = null;

  const call = async (as: any, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${signToken({ userId: as.id, roleKey: "x", customerId: null })}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, body: json };
  };

  before(async () => {
    console.log = () => {}; console.error = () => {};
    ({ prisma } = await import("../../src/lib/prisma"));
    const [{ db }] = await prisma.$queryRaw`select current_database() as db`;
    assert.equal(db, expectedTestDatabase(ISOLATED.database), "connected to the wrong database - aborting");
    ({ signToken } = await import("../../src/lib/jwt"));
    const { productsRouter } = await import("../../src/routes/products");
    const { ordersRouter } = await import("../../src/routes/orders");
    const { amcOrdersRouter } = await import("../../src/routes/amcOrders");
    const { settingsRouter } = await import("../../src/routes/settings");
    const app = express();
    app.use(express.json());
    app.use("/products", productsRouter);
    app.use("/orders", ordersRouter);
    app.use("/amc-orders", amcOrdersRouter);
    app.use("/settings", settingsRouter);
    app.use((_e: unknown, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ error: "Internal server error" }); });
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const mk = async (roleKey: string, tag: string) => {
      const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
      const u = await prisma.user.create({ data: { name: `${PREFIX} ${tag}`, roleId: role.id, isActive: true, mustChangePassword: false } });
      ids.users.add(u.id);
      return u;
    };
    mgmt = await mk("management", "manager");
    admin = await mk("super_admin", "admin");
    settingsBefore = await prisma.companySettings.findUnique({ where: { id: "singleton" } });
  });

  after(async () => {
    server?.close();
    try {
      if (prisma) {
        if (settingsBefore) {
          const { id: _id, updatedAt: _u, ...rest } = settingsBefore;
          const { Prisma } = await import("@prisma/client");
          await prisma.companySettings.update({ where: { id: "singleton" }, data: { ...rest, customColors: rest.customColors === null ? Prisma.DbNull : rest.customColors } });
        } else {
          await prisma.companySettings.deleteMany({ where: { id: "singleton" } });
        }
        const orderIds = [...ids.orders];
        await prisma.amcOrderUnit.deleteMany({ where: { amcOrder: { customerId: { in: [...ids.customers] } } } });
        await prisma.amcOrder.deleteMany({ where: { customerId: { in: [...ids.customers] } } });
        await prisma.recdUnit.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.site.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
        await prisma.customer.deleteMany({ where: { id: { in: [...ids.customers] } } });
        await prisma.product.deleteMany({ where: { id: { in: [...ids.products] } } });
        await prisma.user.deleteMany({ where: { id: { in: [...ids.users] } } });
      }
    } finally {
      await prisma?.$disconnect();
      console.log = realConsole.log; console.error = realConsole.error;
    }
  });

  test("items: a negative capacity is refused (create and edit); zero and a normal value are accepted", async () => {
    const neg = await call(mgmt, "POST", "/products", { name: `${PREFIX} neg`, model: `${PREFIX}-NEG`, capacityKva: -5 });
    assert.equal(neg.status, 400);
    const ok = await call(mgmt, "POST", "/products", { name: `${PREFIX} ok`, model: `${PREFIX}-OK`, capacityKva: 125 });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    ids.products.add(ok.body.id);
    assert.equal((await call(mgmt, "PUT", `/products/${ok.body.id}`, { capacityKva: -1 })).status, 400);
    assert.equal((await call(mgmt, "PUT", `/products/${ok.body.id}`, { capacityKva: 250 })).status, 200);
    assert.equal(String((await prisma.product.findUniqueOrThrow({ where: { id: ok.body.id } })).capacityKva), "250");
  });

  test("items: a model is unique ignoring letter case and spaces, on create and on edit; changing only the case of an item's own model is allowed", async () => {
    const a = await call(mgmt, "POST", "/products", { name: `${PREFIX} A`, model: `${PREFIX}-Case-1` });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    ids.products.add(a.body.id);
    assert.equal((await call(mgmt, "POST", "/products", { name: `${PREFIX} dup`, model: `${PREFIX}-CASE-1` })).status, 400);
    const b = await call(mgmt, "POST", "/products", { name: `${PREFIX} B`, model: `${PREFIX}-Case-2` });
    assert.equal(b.status, 201);
    ids.products.add(b.body.id);
    assert.equal((await call(mgmt, "PUT", `/products/${b.body.id}`, { model: `${PREFIX}-case-1` })).status, 400, "editing onto another item's model in a different case");
    assert.equal((await call(mgmt, "PUT", `/products/${a.body.id}`, { model: `${PREFIX}-CASE-1` })).status, 200, "its own model in a different case");
  });

  test("AMC: the same customer cannot have two AMC orders with one PO number (any case); another customer can", async () => {
    const c1 = await prisma.customer.create({ data: { name: `${PREFIX} AMC one` } });
    const c2 = await prisma.customer.create({ data: { name: `${PREFIX} AMC two` } });
    ids.customers.add(c1.id).add(c2.id);
    const body = (customerId: string, poNo: string) => ({ poNo, poDate: "2026-12-01T00:00:00.000Z", customerId, location: "Plant", item: "RECD", qty: 1, amcFrequencyPerYear: 2, amcType: "camc", unitIds: [] });
    const first = await call(mgmt, "POST", "/amc-orders", body(c1.id, `${PREFIX}-po-9`));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const dup = await call(mgmt, "POST", "/amc-orders", body(c1.id, ` ${PREFIX}-PO-9 `));
    assert.equal(dup.status, 400);
    assert.match(dup.body.error, /already has an AMC order with that PO number/);
    assert.equal((await call(mgmt, "POST", "/amc-orders", body(c2.id, `${PREFIX}-po-9`))).status, 201, "a different customer may use the same PO number");
    assert.equal(await prisma.amcOrder.count({ where: { customerId: c1.id } }), 1, "nothing was stored for the refused one");
  });

  test("settings: wrong types, a bad e-mail, a javascript: website and an unknown theme are refused and change nothing; valid values are saved", async () => {
    const before = JSON.stringify(await prisma.companySettings.findUnique({ where: { id: "singleton" } }));
    for (const bad of [{ legalName: 123 }, { email: "not-an-email" }, { website: "javascript:alert(1)" }, { themeKey: "bogus" }, { agentVisibleRoleKeys: "x" }, { customColors: "red" }]) {
      const r = await call(admin, "PUT", "/settings", bad);
      assert.equal(r.status, 400, JSON.stringify(bad) + " -> " + r.status);
    }
    assert.equal(JSON.stringify(await prisma.companySettings.findUnique({ where: { id: "singleton" } })), before, "a refused request changes nothing");
    const ok = await call(admin, "PUT", "/settings", { legalName: `${PREFIX} Ltd`, email: "info@example.com", website: "https://example.com", themeKey: "emerald", phone: "" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.legalName, `${PREFIX} Ltd`);
    assert.equal((await call(admin, "PUT", "/settings", { themeKey: "slate", customColors: null })).status, 200, "the theme picker's own request shape");
    assert.equal((await call(mgmt, "PUT", "/settings", { legalName: "x" })).status, 403, "permission rules unchanged");
  });
});
