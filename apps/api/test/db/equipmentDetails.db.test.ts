/**
 * Real-database tests for the equipment details typed on the New Order form (RECD Serial / RECD Model No / RECD Unit and DG Serial No / DG Model No /
 * DG Make) and shown read-only in the direct Service Report form: through the real orders and service-reports routers, real authentication and the
 * real Prisma client.
 *
 * Covers: the four new columns are additive and nullable; every typed value is stored with the RIGHT unit (RECD details, per unit) or the right site
 * (DG details, once per order); orders without the new fields (older callers, the AI assistant) still work; a customer with several orders / units gets
 * each unit's OWN details from the Service Report options (never another unit's, never another customer's); a unit with no details shows empty values;
 * saving a Service Report keeps the chosen customer / site / unit / serial and changes no equipment value or any other customer's rows; the saved report's
 * detail and its signed PDF show the six details of the report's own unit and site, and an older report (no details) is shown exactly as before.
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
import { makePng, pngDataUrl } from "../helpers/png";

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

describe("equipment details (New Order form -> Service Report form) against the real test database", { skip }, () => {
  const PREFIX = `EQ${Date.now().toString(36).toUpperCase()}`;
  const ids = { users: new Set<string>(), customers: new Set<string>(), products: new Set<string>(), orders: new Set<string>(), reports: new Set<string>() };
  let seq = 0;
  const realConsole = { log: console.log, error: console.error };

  let prisma: any;
  let server: Server;
  let base = "";
  let signToken: (p: any) => string;
  let mgmt: any;
  let productId = "";
  let custA: any;
  let custB: any;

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
  const sn = (tag: string) => `${PREFIX}-${tag}-${++seq}`;
  async function order(customer: any, over: Record<string, unknown> = {}) {
    const r = await call(mgmt, "POST", "/orders", { customerId: customer.id, productId, quantity: 1, value: 1000, poNumber: sn("PO"), recdSerials: [sn("S")], ...over });
    if (r.status === 201) ids.orders.add(r.body.id);
    return r;
  }
  const unitsOf = (orderId: string) => prisma.recdUnit.findMany({ where: { orderId }, orderBy: { serialNo: "asc" } });
  const options = async (customer: any) => (await call(mgmt, "GET", `/service-reports/direct-options?customerId=${customer.id}`)).body.units as any[];
  /** A digest of every row the tests must not disturb, so "nothing else changed" is a real check. */
  async function digest(customerId: string, exceptUnitIds: string[] = []) {
    const units = await prisma.recdUnit.findMany({ where: { order: { customerId }, id: { notIn: exceptUnitIds } }, orderBy: { id: "asc" } });
    const sites = await prisma.site.findMany({ where: { order: { customerId } }, orderBy: { id: "asc" } });
    return JSON.stringify({ units, sites });
  }

  before(async () => {
    console.log = () => {};
    console.error = () => {};
    ({ prisma } = await import("../../src/lib/prisma"));
    const [{ db }] = await prisma.$queryRaw`select current_database() as db`;
    assert.equal(db, expectedTestDatabase(ISOLATED.database), "connected to the wrong database - aborting");
    ({ signToken } = await import("../../src/lib/jwt"));
    const { ordersRouter } = await import("../../src/routes/orders");
    const { serviceReportsRouter } = await import("../../src/routes/serviceReports");
    const app = express();
    app.use(express.json());
    app.use("/orders", ordersRouter);
    app.use("/service-reports", serviceReportsRouter);
    app.use((_e: unknown, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ error: "Internal server error" }); });
    await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const role = await prisma.role.findUniqueOrThrow({ where: { key: "management" } });
    mgmt = await prisma.user.create({ data: { name: `${PREFIX} manager`, roleId: role.id, isActive: true, mustChangePassword: false } });
    ids.users.add(mgmt.id);
    const product = await prisma.product.create({ data: { name: `${PREFIX} RECD`, model: `${PREFIX}-MODEL` } });
    productId = product.id;
    ids.products.add(product.id);
    custA = await prisma.customer.create({ data: { name: `${PREFIX} Alpha Industries` } });
    custB = await prisma.customer.create({ data: { name: `${PREFIX} Beta Industries` } });
    ids.customers.add(custA.id).add(custB.id);
  });

  after(async () => {
    server?.close();
    try {
      if (prisma) {
        const orderIds = [...ids.orders];
        const reports = await prisma.serviceReport.findMany({ where: { customerId: { in: [...ids.customers] } }, select: { id: true } });
        const reportIds = reports.map((r: any) => r.id);
        const files = await prisma.serviceReport.findMany({ where: { id: { in: reportIds } }, select: { signatureFileId: true, pdfFileId: true } });
        await prisma.$executeRawUnsafe('ALTER TABLE "ServiceReport" DISABLE TRIGGER "ServiceReport_final_no_delete"');
        try { await prisma.serviceReport.deleteMany({ where: { id: { in: reportIds } } }); } finally { await prisma.$executeRawUnsafe('ALTER TABLE "ServiceReport" ENABLE TRIGGER "ServiceReport_final_no_delete"'); }
        await prisma.reportFile.deleteMany({ where: { id: { in: files.flatMap((f: any) => [f.signatureFileId, f.pdfFileId]).filter(Boolean) } } });
        await prisma.recdUnit.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.site.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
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

  test("migration: four NEW nullable text columns (RecdUnit.recdModelNo / recdUnitName, Site.dgMake / dgSerialNo); the serial and DG model keep their existing columns", async () => {
    const cols: Array<{ table_name: string; column_name: string; is_nullable: string; data_type: string }> = await prisma.$queryRaw`
      select table_name, column_name, is_nullable, data_type from information_schema.columns where table_schema='public' and table_name in ('RecdUnit','Site')`;
    for (const [t, c] of [["RecdUnit", "recdModelNo"], ["RecdUnit", "recdUnitName"], ["Site", "dgMake"], ["Site", "dgSerialNo"]]) {
      const col = cols.find((x) => x.table_name === t && x.column_name === c);
      assert.ok(col, `${t}.${c} exists`);
      assert.equal(col!.is_nullable, "YES");
      assert.equal(col!.data_type, "text");
    }
    assert.ok(cols.some((x) => x.table_name === "RecdUnit" && x.column_name === "serialNo"), "RECD serial is still RecdUnit.serialNo");
    assert.ok(cols.some((x) => x.table_name === "Site" && x.column_name === "dgModel"), "DG model is still Site.dgModel");
  });

  test("one unit: all six values are saved - RECD details on the unit, DG details on the site - trimmed, and the serial exists once", async () => {
    const serial = sn("ONE");
    const r = await order(custA, { recdSerials: [serial], recdUnitDetails: [{ modelNo: "  RECD-250X ", unitName: " Unit Alpha " }], dgSerialNo: " DG-SN-77 ", dgModel: " KG1-250 ", dgMake: " Kirloskar " });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [unit] = await unitsOf(r.body.id);
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: r.body.id } });
    assert.deepEqual([unit.serialNo, unit.recdModelNo, unit.recdUnitName], [serial, "RECD-250X", "Unit Alpha"]);
    assert.deepEqual([site.dgSerialNo, site.dgModel, site.dgMake], ["DG-SN-77", "KG1-250", "Kirloskar"]);
    assert.equal(unit.siteId, site.id, "the unit is linked to that order's site");
    assert.equal((await unitsOf(r.body.id)).length, 1);
  });

  test("several units: each unit keeps its OWN model / unit text with its own serial; the DG details are saved once on the site", async () => {
    const [s1, s2] = [sn("MU1"), sn("MU2")];
    const r = await order(custA, { quantity: 2, recdSerials: [s1, s2], recdUnitDetails: [{ modelNo: "M-ONE", unitName: "U-ONE" }, { modelNo: "M-TWO" }], dgMake: "Cummins" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const units = await unitsOf(r.body.id);
    const by = Object.fromEntries(units.map((u: any) => [u.serialNo, u]));
    assert.deepEqual([by[s1].recdModelNo, by[s1].recdUnitName], ["M-ONE", "U-ONE"]);
    assert.deepEqual([by[s2].recdModelNo, by[s2].recdUnitName], ["M-TWO", null], "a box left empty is simply not saved");
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: r.body.id } });
    assert.equal(site.dgMake, "Cummins");
    assert.equal(site.dgSerialNo, null);
  });

  test("orders created WITHOUT the new fields (older callers, the AI assistant) still work and store nothing for them; blank boxes are not saved", async () => {
    const plain = await order(custA);
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    const [u] = await unitsOf(plain.body.id);
    assert.deepEqual([u.recdModelNo, u.recdUnitName], [null, null]);
    const blanks = await order(custA, { recdUnitDetails: [{ modelNo: "   ", unitName: "" }], dgSerialNo: "  ", dgModel: "", dgMake: " " });
    assert.equal(blanks.status, 201, JSON.stringify(blanks.body));
    const [u2] = await unitsOf(blanks.body.id);
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: blanks.body.id } });
    assert.deepEqual([u2.recdModelNo, u2.recdUnitName, site.dgSerialNo, site.dgModel, site.dgMake], [null, null, null, null, null]);
  });

  test("all six fields may be left blank: units are saved serial-pending, and typed values stay with their own item row", async () => {
    const typed = sn("OPT");
    const r = await order(custA, {
      quantity: 2, recdSerials: ["", ""],
      extraItems: [
        { productId, quantity: 1, recdSerials: [typed], recdUnitDetails: [{ modelNo: "ROW2-MODEL", dgMake: "ROW2-MAKE" }] },
        { productId, quantity: 1, recdSerials: [""], recdUnitDetails: [{ dgSerialNo: "ROW3-DG" }] },
      ],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const units = await unitsOf(r.body.id);
    const rows = await prisma.orderLineItem.findMany({ where: { orderId: r.body.id }, orderBy: { createdAt: "asc" } });
    const of = (lineItemId: string | null) => units.filter((u: any) => u.lineItemId === lineItemId).map((u: any) => [u.serialNo, u.recdModelNo, u.recdUnitName, u.dgSerialNo, u.dgModelNo, u.dgMake]);
    const empty = [null, null, null, null, null, null];
    assert.deepEqual(of(null), [empty, empty]);
    assert.deepEqual(of(rows[0].id), [[typed, "ROW2-MODEL", null, null, null, "ROW2-MAKE"]]);
    assert.deepEqual(of(rows[1].id), [[null, null, null, "ROW3-DG", null, null]]);
    assert.equal((await order(custA, { recdSerials: [""] })).status, 201, "a second pending unit is not a duplicate");
  });

  test("a unit line for every physical unit: items of 3, 2 and 1 units save 6 separate units, each with its own details, under the right item", async () => {
    const unit = (tag: string, i: number) => ({ modelNo: `${tag}-M${i}`, dgMake: `${tag}-MK${i}`, dgSerialNo: `${tag}-DS${i}`, dgModelNo: `${tag}-DM${i}` });
    const [a, b, c] = [["A1", "A2", "A3"].map(sn), ["B1", "B2"].map(sn), [sn("C1")]];
    const r = await order(custA, {
      quantity: 3, recdSerials: a, recdUnitDetails: [0, 1, 2].map((i) => unit("A", i)),
      extraItems: [
        { productId, quantity: 2, recdSerials: [b[0], ""], recdUnitDetails: [unit("B", 0), { modelNo: "B-only-model" }] },
        { productId, quantity: 1, recdSerials: c, recdUnitDetails: [unit("C", 0)] },
      ],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const units = await unitsOf(r.body.id);
    const rows = await prisma.orderLineItem.findMany({ where: { orderId: r.body.id }, orderBy: { createdAt: "asc" } });
    assert.equal(units.length, 6);
    const line = (lineItemId: string | null) => units.filter((u: any) => u.lineItemId === lineItemId).sort((x: any, y: any) => String(x.recdModelNo).localeCompare(String(y.recdModelNo)));
    const shape = (u: any) => [u.serialNo, u.recdModelNo, u.dgMake, u.dgSerialNo, u.dgModelNo];
    assert.deepEqual(line(null).map(shape), [0, 1, 2].map((i) => [a[i], `A-M${i}`, `A-MK${i}`, `A-DS${i}`, `A-DM${i}`]), "item 1: three units, each with its own values");
    assert.deepEqual(line(rows[0].id).map(shape), [[b[0], "B-M0", "B-MK0", "B-DS0", "B-DM0"], [null, "B-only-model", null, null, null]], "item 2: two units; the blank serial is pending, the partial line keeps what was typed");
    assert.deepEqual(line(rows[1].id).map(shape), [[c[0], "C-M0", "C-MK0", "C-DS0", "C-DM0"]], "item 3: one unit");
    // what the order page shows for the same order: the units of each item, grouped by line item
    const detail = await call(mgmt, "GET", `/orders/${r.body.id}`);
    assert.equal(detail.status, 200);
    assert.deepEqual([null, ...rows.map((x: any) => x.id)].map((id) => detail.body.units.filter((u: any) => u.lineItemId === id).length), [3, 2, 1]);
  });

  test("RECD Unit is stored in its own column, apart from RECD Model No; item and unit order are exactly as entered and survive a re-read", async () => {
    const ser = (n: number) => Array.from({ length: n }, (_, i) => sn(`ORD${n}${i}`));
    const [a, b, c, d] = [ser(3), ser(2), ser(1), ser(4)];
    const r = await order(custA, {
      quantity: 3, recdSerials: a, recdUnitDetails: [0, 1, 2].map((i) => ({ unitName: `UN-A${i}`, modelNo: `MD-A${i}` })),
      extraItems: [
        { productId, quantity: 2, recdSerials: b, recdUnitDetails: [{ unitName: "UN-B0" }, { modelNo: "MD-B1" }] },
        { productId, quantity: 1, recdSerials: c, recdUnitDetails: [{ unitName: "UN-C0", modelNo: "MD-C0" }] },
        { productId, quantity: 4, recdSerials: d },
      ],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    for (let pass = 0; pass < 3; pass++) {
      const detail = await call(mgmt, "GET", `/orders/${r.body.id}`);
      assert.equal(detail.status, 200);
      const items: (string | null)[] = [null, ...detail.body.lineItems.map((x: any) => x.id)];
      assert.deepEqual(detail.body.lineItems.map((x: any) => x.quantity), [2, 1, 4], "items keep the order they were entered in");
      const rows = items.map((id) => detail.body.units.filter((u: any) => u.lineItemId === id).map((u: any) => [u.serialNo, u.recdUnitName, u.recdModelNo]));
      assert.deepEqual(rows, [
        [0, 1, 2].map((i) => [a[i], `UN-A${i}`, `MD-A${i}`]),
        [[b[0], "UN-B0", null], [b[1], null, "MD-B1"]],
        [[c[0], "UN-C0", "MD-C0"]],
        [0, 1, 2, 3].map((i) => [d[i], null, null]),
      ], "units are in entered order inside their own item, with RECD Unit and RECD Model No kept apart");
    }
  });

  test("an item holds 1 to 50 units: 1 and 50 are saved, 51 (first or extra item), 0, negative, decimal and text are refused with nothing written", async () => {
    const tables = async () => JSON.stringify(await Promise.all([prisma.order.count(), prisma.site.count(), prisma.orderLineItem.count(), prisma.recdUnit.count()]));
    const blanks = (n: number) => Array.from({ length: Math.max(0, Math.trunc(n) || 0) }, () => "");
    const [okOne, okFifty] = [await order(custA, { quantity: 1, recdSerials: [""] }), await order(custA, { quantity: 50, recdSerials: blanks(50) })];
    assert.equal(okOne.status, 201, "quantity 1");
    assert.equal(okFifty.status, 201, "quantity 50");
    assert.equal((await unitsOf(okFifty.body.id)).length, 50);
    const before = await tables();
    const bad: [string, any][] = [
      ["51 on the first item", { quantity: 51, recdSerials: blanks(51) }],
      ["51 on an extra item", { quantity: 1, recdSerials: [""], extraItems: [{ productId, quantity: 51, recdSerials: blanks(51) }] }],
      ["zero", { quantity: 0, recdSerials: [] }],
      ["negative", { quantity: -1, recdSerials: [] }],
      ["decimal", { quantity: 2.5, recdSerials: ["", ""] }],
      ["text", { quantity: "3", recdSerials: ["", "", ""] }],
    ];
    for (const [name, body] of bad) assert.equal((await order(custA, body)).status, 400, name);
    assert.equal(await tables(), before, "no order, site, line item or unit was created by any refused request");
  });

  test("the server, not the form, fixes the unit count: 2 or 4 entries for a quantity of 3 are refused and nothing is saved", async () => {
    const before = await prisma.order.count({ where: { customerId: custA.id } });
    const sx = (n: number) => Array.from({ length: n }, (_, i) => sn(`CNT${n}${i}`));
    const bad = [
      ["two serials for 3 units", { quantity: 3, recdSerials: sx(2) }],
      ["four serials for 3 units", { quantity: 3, recdSerials: sx(4) }],
      ["two detail lines for 3 units", { quantity: 3, recdSerials: ["", "", ""], recdUnitDetails: [{}, {}] }],
      ["four detail lines for 3 units", { quantity: 3, recdSerials: ["", "", ""], recdUnitDetails: [{}, {}, {}, {}] }],
      ["an extra item with the wrong count", { quantity: 1, recdSerials: [""], extraItems: [{ productId, quantity: 3, recdSerials: ["", ""], recdUnitDetails: [{}, {}, {}] }] }],
    ] as const;
    for (const [name, body] of bad) assert.equal((await order(custA, body as any)).status, 400, name);
    assert.equal(await prisma.order.count({ where: { customerId: custA.id } }), before, "nothing was created");
    const dup = sn("TWICE");
    assert.equal((await order(custA, { quantity: 2, recdSerials: [dup, dup.toLowerCase()] })).status, 400, "the same serial on two unit lines is refused");
  });

  test("bad input is refused and creates nothing: wrong number of per-unit details, too-long text, a duplicate serial", async () => {
    const before = await prisma.order.count({ where: { customerId: custA.id } });
    assert.equal((await order(custA, { quantity: 2, recdSerials: [sn("X1"), sn("X2")], recdUnitDetails: [{ modelNo: "only one" }] })).status, 400);
    assert.equal((await order(custA, { dgMake: "x".repeat(121) })).status, 400);
    const taken = sn("DUP");
    assert.equal((await order(custA, { recdSerials: [taken] })).status, 201);
    assert.equal((await order(custB, { recdSerials: [taken], dgMake: "Other" })).status, 409, "a serial can still never be reused");
    assert.equal(await prisma.order.count({ where: { customerId: custA.id } }), before + 1, "only the one valid order was created");
    assert.equal(await prisma.order.count({ where: { customerId: custB.id } }), 0);
  });

  test("Service Report options: each unit carries ITS OWN equipment (RECD from the unit, DG from the unit's site) - a customer with several orders never gets another unit's values", async () => {
    const [a1, a2, b1] = [sn("OA1"), sn("OA2"), sn("OB1")];
    const o1 = await order(custA, { recdSerials: [a1], recdUnitDetails: [{ modelNo: "A-MODEL-1", unitName: "A-UNIT-1" }], dgSerialNo: "A-DG-1", dgModel: "A-DGM-1", dgMake: "A-MAKE-1" });
    const o2 = await order(custA, { recdSerials: [a2], recdUnitDetails: [{ modelNo: "A-MODEL-2", unitName: "A-UNIT-2" }], dgSerialNo: "A-DG-2", dgModel: "A-DGM-2", dgMake: "A-MAKE-2" });
    const o3 = await order(custB, { recdSerials: [b1], recdUnitDetails: [{ modelNo: "B-MODEL", unitName: "B-UNIT" }], dgSerialNo: "B-DG", dgModel: "B-DGM", dgMake: "B-MAKE" });
    assert.ok(o1.status === 201 && o2.status === 201 && o3.status === 201);
    const aUnits = await options(custA);
    const find = (list: any[], serial: string) => list.find((u) => u.serialNo === serial);
    assert.deepEqual(find(aUnits, a1).equipment, { recdUnit: "A-UNIT-1", recdModelNo: "A-MODEL-1", recdSerialNo: a1, dgMake: "A-MAKE-1", dgModelNo: "A-DGM-1", dgSerialNo: "A-DG-1" });
    assert.deepEqual(find(aUnits, a2).equipment, { recdUnit: "A-UNIT-2", recdModelNo: "A-MODEL-2", recdSerialNo: a2, dgMake: "A-MAKE-2", dgModelNo: "A-DGM-2", dgSerialNo: "A-DG-2" });
    assert.equal(find(aUnits, b1), undefined, "another customer's unit is not offered");
    const bUnits = await options(custB);
    assert.deepEqual(find(bUnits, b1).equipment, { recdUnit: "B-UNIT", recdModelNo: "B-MODEL", recdSerialNo: b1, dgMake: "B-MAKE", dgModelNo: "B-DGM", dgSerialNo: "B-DG" });
    for (const u of bUnits) assert.ok(!/(^|[^A-Z0-9])A-(MODEL|UNIT|DG|DGM|MAKE)-\d/.test(JSON.stringify(u.equipment)), "no Alpha value appears for Beta");
    // the two-units-one-order case: one site, two units, different RECD details but the same DG
    const [m1, m2] = [sn("MO1"), sn("MO2")];
    const multi = await order(custB, { quantity: 2, recdSerials: [m1, m2], recdUnitDetails: [{ modelNo: "B-M1", unitName: "B-U1" }, { modelNo: "B-M2", unitName: "B-U2" }], dgMake: "B-MULTI" });
    assert.equal(multi.status, 201);
    const refreshed = await options(custB);
    assert.equal(find(refreshed, m1).equipment.recdModelNo, "B-M1");
    assert.equal(find(refreshed, m2).equipment.recdModelNo, "B-M2");
    assert.equal(find(refreshed, m1).equipment.dgMake, "B-MULTI");
    assert.equal(find(refreshed, m2).equipment.dgMake, "B-MULTI");
  });

  test("a unit with no saved equipment (an older unit) shows empty values - nothing is invented", async () => {
    const legacy = await order(custA, { recdSerials: [sn("LEG")] });
    assert.equal(legacy.status, 201);
    const [u] = await unitsOf(legacy.body.id);
    const entry = (await options(custA)).find((x) => x.id === u.id);
    assert.deepEqual(entry.equipment, { recdUnit: null, recdModelNo: null, recdSerialNo: u.serialNo, dgMake: null, dgModelNo: null, dgSerialNo: null });
  });

  test("Service Report options: KVA comes from the unit's item, else its order row, else its site; none saved = null", async () => {
    const o = await order(custA);
    assert.equal(o.status, 201);
    const [u] = await unitsOf(o.body.id);
    const kva = async () => (await options(custA)).find((x) => x.id === u.id).kva;
    assert.equal(await kva(), null);
    await prisma.site.update({ where: { orderId: o.body.id }, data: { dgCapacityKva: 125 } });
    assert.equal(await kva(), 125);
    await prisma.order.update({ where: { id: o.body.id }, data: { capacityKva: 82.5 } });
    assert.equal(await kva(), 82.5);
    await prisma.product.update({ where: { id: productId }, data: { capacityKva: 250 } });
    try {
      assert.equal(await kva(), 250);
    } finally {
      await prisma.product.update({ where: { id: productId }, data: { capacityKva: null } });
    }
  });

  test("saving a Service Report keeps the chosen customer / site / unit / serial and changes no equipment value or any other customer's rows", async () => {
    const [serial] = [sn("RPT")];
    const o = await order(custA, { recdSerials: [serial], recdUnitDetails: [{ modelNo: "R-MODEL", unitName: "R-UNIT" }], dgSerialNo: "R-DG", dgModel: "R-DGM", dgMake: "R-MAKE" });
    assert.equal(o.status, 201);
    const [unit] = await unitsOf(o.body.id);
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: o.body.id } });
    const otherBefore = await digest(custB.id);
    const sameCustomerBefore = await digest(custA.id, [unit.id]);
    const unitBefore = JSON.stringify(await prisma.recdUnit.findUniqueOrThrow({ where: { id: unit.id } }));
    const siteBefore = JSON.stringify(await prisma.site.findUniqueOrThrow({ where: { id: site.id } }));

    const created = await call(mgmt, "POST", "/service-reports", { customerId: custA.id, unitId: unit.id, visitDate: "2026-10-14", workPerformed: "Checked.", findings: "OK.", resolution: "None needed." });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    ids.reports.add(created.body.id);
    const row = await prisma.serviceReport.findUniqueOrThrow({ where: { id: created.body.id } });
    assert.deepEqual([row.customerId, row.siteId, row.unitId, row.unitSerialNo, row.status, row.kind], [custA.id, site.id, unit.id, serial, "draft", "direct"]);

    assert.equal(JSON.stringify(await prisma.recdUnit.findUniqueOrThrow({ where: { id: unit.id } })), unitBefore, "the unit row is unchanged");
    assert.equal(JSON.stringify(await prisma.site.findUniqueOrThrow({ where: { id: site.id } })), siteBefore, "the site row is unchanged");
    assert.equal(await digest(custB.id), otherBefore, "the other customer's units and sites are unchanged");
    assert.equal(await digest(custA.id, [unit.id]), sameCustomerBefore, "the same customer's other units and sites are unchanged");

    // the report cannot be attached to another customer's unit
    const [bUnit] = await prisma.recdUnit.findMany({ where: { order: { customerId: custB.id } }, take: 1 });
    if (bUnit) assert.notEqual((await call(mgmt, "POST", "/service-reports", { customerId: custA.id, unitId: bUnit.id, visitDate: "2026-10-14", workPerformed: "x", findings: "x", resolution: "x" })).status, 201, "a mismatched customer / unit is refused");
  });

  /** Create a report for the unit, submit it and sign it in person; returns the final report id. */
  async function signedReport(customer: any, unit: any) {
    const c = await call(mgmt, "POST", "/service-reports", { customerId: customer.id, unitId: unit.id, visitDate: "2026-11-20", workPerformed: "Checked.", findings: "OK.", resolution: "None needed." });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    ids.reports.add(c.body.id);
    const sub = await call(mgmt, "POST", `/service-reports/${c.body.id}/submit`, { expectedVersion: c.body.version });
    assert.equal(sub.status, 200, JSON.stringify(sub.body));
    const ss = await call(mgmt, "POST", `/service-reports/${c.body.id}/signing-session`, { expectedVersion: sub.body.version, handoffConfirmed: true });
    assert.equal(ss.status, 200, JSON.stringify(ss.body));
    const signed = await call(mgmt, "POST", `/service-reports/${c.body.id}/sign`, { signerName: "Asha Rao", signatureImage: pngDataUrl(makePng()), version: sub.body.version, confirm: true, signingSession: ss.body.signingSession });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    return c.body.id as string;
  }
  async function pdfText(reportId: string) {
    const res = await fetch(`${base}/service-reports/${reportId}/pdf`, { headers: { authorization: `Bearer ${signToken({ userId: mgmt.id, roleKey: "x", customerId: null })}` } });
    assert.equal(res.status, 200);
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: new Uint8Array(Buffer.from(await res.arrayBuffer())) });
    try { return (await parser.getText()).text as string; } finally { await parser.destroy(); }
  }

  test("saved report: the detail and the signed PDF show the six details of the report's OWN unit and site (two units, two reports, nothing crosses)", async () => {
    const [s1, s2] = [sn("PD1"), sn("PD2")];
    const o = await order(custA, { quantity: 2, recdSerials: [s1, s2], recdUnitDetails: [{ modelNo: "PDF-MODEL-ONE", unitName: "PDF-UNIT-ONE" }, { modelNo: "PDF-MODEL-TWO", unitName: "PDF-UNIT-TWO" }], dgMake: "PDF-DGMAKE", dgModel: "PDF-DGMODEL", dgSerialNo: "PDF-DGSN" });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [a, b] = await unitsOf(o.body.id);
    const [first, second] = a.serialNo === s1 ? [a, b] : [b, a];
    const rep1 = await signedReport(custA, first);
    const rep2 = await signedReport(custA, second);
    const d1 = (await call(mgmt, "GET", `/service-reports/${rep1}`)).body;
    const d2 = (await call(mgmt, "GET", `/service-reports/${rep2}`)).body;
    assert.deepEqual(d1.equipment, { kva: null, recdModelNo: "PDF-MODEL-ONE", recdSerialNo: s1, dgMake: "PDF-DGMAKE", dgModelNo: "PDF-DGMODEL", dgSerialNo: "PDF-DGSN" });
    assert.deepEqual(d2.equipment, { kva: null, recdModelNo: "PDF-MODEL-TWO", recdSerialNo: s2, dgMake: "PDF-DGMAKE", dgModelNo: "PDF-DGMODEL", dgSerialNo: "PDF-DGSN" });
    const t1 = await pdfText(rep1), t2 = await pdfText(rep2);
    for (const line of ["KVA: Not recorded", "RECD Model No: PDF-MODEL-ONE", `RECD Serial No: ${s1}`, "DG Make: PDF-DGMAKE", "DG Model No: PDF-DGMODEL", "DG Serial No: PDF-DGSN"]) assert.ok(t1.includes(line), `PDF 1 has "${line}"`);
    for (const line of ["KVA: Not recorded", "RECD Model No: PDF-MODEL-TWO", `RECD Serial No: ${s2}`]) assert.ok(t2.includes(line), `PDF 2 has "${line}"`);
    assert.ok(!t1.includes("PDF-UNIT-TWO") && !t1.includes("PDF-MODEL-TWO") && !t1.includes(s2), "report 1 never shows unit 2's RECD details");
    assert.ok(!t2.includes("PDF-UNIT-ONE") && !t2.includes("PDF-MODEL-ONE") && !t2.includes(s1), "report 2 never shows unit 1's RECD details");
  });

  test("older report (unit and site without the new details): detail and PDF are exactly as before - no equipment block, nothing invented", async () => {
    const serial = sn("OLDPDF");
    const o = await order(custB, { recdSerials: [serial] });
    assert.equal(o.status, 201);
    const [unit] = await unitsOf(o.body.id);
    const rep = await signedReport(custB, unit);
    assert.equal((await call(mgmt, "GET", `/service-reports/${rep}`)).body.equipment, null);
    const text = await pdfText(rep);
    for (const absent of ["KVA:", "RECD Unit:", "RECD Model No:", "RECD Serial No:", "DG Make:", "DG Model No:", "DG Serial No:"]) assert.ok(!text.includes(absent), `no "${absent}" row on an older report`);
    assert.ok(text.includes(`RECD serial number: ${serial}`), "the existing serial row is unchanged");
  });

  // ---- DG details PER UNIT (every unit has its own RECD and DG details) ----
  const six = (e: any) => [e.kva ?? null, e.recdModelNo, e.recdSerialNo, e.dgMake, e.dgModelNo, e.dgSerialNo];

  test("migration: the three per-unit DG columns exist on RecdUnit, nullable text (additive)", async () => {
    const cols: Array<{ column_name: string; is_nullable: string; data_type: string }> = await prisma.$queryRaw`
      select column_name, is_nullable, data_type from information_schema.columns where table_schema='public' and table_name='RecdUnit' and column_name in ('dgSerialNo','dgModelNo','dgMake')`;
    assert.equal(cols.length, 3);
    for (const c of cols) { assert.equal(c.is_nullable, "YES"); assert.equal(c.data_type, "text"); }
  });

  test("three units over two item rows: every unit keeps its OWN six values, independent of the others; all stay on the same order and site", async () => {
    const [s1, s2, s3] = [sn("PU1"), sn("PU2"), sn("PU3")];
    const r = await order(custA, {
      quantity: 1, recdSerials: [s1],
      recdUnitDetails: [{ modelNo: "PU-RM-1", unitName: "PU-RU-1", dgSerialNo: "PU-DGS-1", dgModelNo: "PU-DGM-1", dgMake: "PU-MAKE-1" }],
      extraItems: [{ productId, quantity: 2, capacityKva: 82.5, recdSerials: [s2, s3], recdUnitDetails: [
        { modelNo: "PU-RM-2", unitName: "PU-RU-2", dgSerialNo: "PU-DGS-2", dgModelNo: "PU-DGM-2", dgMake: "PU-MAKE-2" },
        { modelNo: "PU-RM-3", unitName: "PU-RU-3", dgSerialNo: "PU-DGS-3", dgModelNo: "PU-DGM-3", dgMake: "PU-MAKE-3" },
      ] }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const units = await unitsOf(r.body.id);
    assert.equal(units.length, 3);
    const by = Object.fromEntries(units.map((u: any) => [u.serialNo, u]));
    for (const [serial, n] of [[s1, 1], [s2, 2], [s3, 3]] as const) {
      const u = by[serial];
      assert.deepEqual([u.recdModelNo, u.recdUnitName, u.dgSerialNo, u.dgModelNo, u.dgMake], [`PU-RM-${n}`, `PU-RU-${n}`, `PU-DGS-${n}`, `PU-DGM-${n}`, `PU-MAKE-${n}`], `unit ${n}`);
      assert.equal(u.orderId, r.body.id, "linked to the same order");
    }
    const site = await prisma.site.findUniqueOrThrow({ where: { orderId: r.body.id } });
    assert.ok(units.every((u: any) => u.siteId === site.id), "all on the order's one site");
    assert.deepEqual([site.dgSerialNo, site.dgModel, site.dgMake], [null, null, null], "no unit's DG is copied onto the shared site");
    assert.equal(by[s1].lineItemId, null, "item 1 is the order's own item");
    assert.ok(by[s2].lineItemId && by[s2].lineItemId === by[s3].lineItemId, "items 2 and 3 are one extra item of the same order");
    // reopening the order returns every unit's six values
    const detail = (await call(mgmt, "GET", `/orders/${r.body.id}`)).body;
    const dby = Object.fromEntries(detail.units.map((u: any) => [u.serialNo, u]));
    assert.equal(dby[s3].dgMake, "PU-MAKE-3");
    assert.equal(dby[s1].dgSerialNo, "PU-DGS-1");
    assert.equal(dby[s2].recdUnitName, "PU-RU-2");
  });

  test("a unit that leaves its DG boxes empty never shows another unit's DG values (no sharing between units or sites)", async () => {
    const [s1, s2] = [sn("EM1"), sn("EM2")];
    const r = await order(custA, { quantity: 2, recdSerials: [s1, s2], recdUnitDetails: [{ modelNo: "EM-RM-1", dgMake: "EM-MAKE-1", dgSerialNo: "EM-DGS-1" }, { modelNo: "EM-RM-2" }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const opts = await options(custA);
    const e1 = opts.find((u) => u.serialNo === s1).equipment, e2 = opts.find((u) => u.serialNo === s2).equipment;
    assert.deepEqual(six(e1), [null, "EM-RM-1", s1, "EM-MAKE-1", null, "EM-DGS-1"]);
    assert.deepEqual(six(e2), [null, "EM-RM-2", s2, null, null, null], "unit 2 has no DG of its own and the site has none to fall back to");
  });

  test("backward compatible: an older order with ONE DG on its site still shows that DG for its units; a unit's own DG wins when it has one", async () => {
    const [s1] = [sn("LG1")];
    const legacy = await order(custB, { recdSerials: [s1], recdUnitDetails: [{ modelNo: "LG-RM", unitName: "LG-RU" }], dgSerialNo: "LG-SITE-DGS", dgModel: "LG-SITE-DGM", dgMake: "LG-SITE-MAKE" });
    assert.equal(legacy.status, 201, JSON.stringify(legacy.body));
    const e = (await options(custB)).find((u) => u.serialNo === s1).equipment;
    assert.deepEqual(six(e), [null, "LG-RM", s1, "LG-SITE-MAKE", "LG-SITE-DGM", "LG-SITE-DGS"], "the site's single DG values are used for the unit");
    const [unit] = await unitsOf(legacy.body.id);
    await prisma.recdUnit.update({ where: { id: unit.id }, data: { dgMake: "LG-OWN-MAKE" } });
    const e2 = (await options(custB)).find((u) => u.serialNo === s1).equipment;
    assert.equal(e2.dgMake, "LG-OWN-MAKE");
    assert.equal(e2.dgModelNo, "LG-SITE-DGM", "a field the unit has no value for still falls back to the site");
  });

  test("saved reports: each unit's report (detail and signed PDF) shows ITS OWN six values, including its own DG", async () => {
    const [s1, s2] = [sn("RD1"), sn("RD2")];
    const r = await order(custA, { quantity: 2, recdSerials: [s1, s2], recdUnitDetails: [
      { modelNo: "RD-RM-1", unitName: "RD-RU-1", dgSerialNo: "RD-DGS-1", dgModelNo: "RD-DGM-1", dgMake: "RD-MAKE-1" },
      { modelNo: "RD-RM-2", unitName: "RD-RU-2", dgSerialNo: "RD-DGS-2", dgModelNo: "RD-DGM-2", dgMake: "RD-MAKE-2" },
    ] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const units = await unitsOf(r.body.id);
    const u1 = units.find((u: any) => u.serialNo === s1), u2 = units.find((u: any) => u.serialNo === s2);
    const rep1 = await signedReport(custA, u1), rep2 = await signedReport(custA, u2);
    const d1 = (await call(mgmt, "GET", `/service-reports/${rep1}`)).body.equipment, d2 = (await call(mgmt, "GET", `/service-reports/${rep2}`)).body.equipment;
    assert.deepEqual(six(d1), [null, "RD-RM-1", s1, "RD-MAKE-1", "RD-DGM-1", "RD-DGS-1"]);
    assert.deepEqual(six(d2), [null, "RD-RM-2", s2, "RD-MAKE-2", "RD-DGM-2", "RD-DGS-2"]);
    const t1 = await pdfText(rep1), t2 = await pdfText(rep2);
    for (const line of ["DG Make: RD-MAKE-1", "DG Model No: RD-DGM-1", "DG Serial No: RD-DGS-1", "KVA: Not recorded"]) assert.ok(t1.includes(line), line);
    for (const line of ["DG Make: RD-MAKE-2", "DG Model No: RD-DGM-2", "DG Serial No: RD-DGS-2", "KVA: Not recorded"]) assert.ok(t2.includes(line), line);
    assert.ok(!t1.includes("RD-MAKE-2") && !t1.includes("RD-DGS-2") && !t2.includes("RD-MAKE-1") && !t2.includes("RD-DGS-1"), "no DG value crosses between the two reports");
  });

  test("invalid per-unit input is refused and creates nothing: over-long DG text, a details list of the wrong length in an extra item", async () => {
    const before = await prisma.order.count({ where: { customerId: custA.id } });
    const units0 = await prisma.recdUnit.count();
    assert.equal((await order(custA, { recdUnitDetails: [{ dgMake: "x".repeat(121) }] })).status, 400);
    assert.equal((await order(custA, { extraItems: [{ productId, quantity: 2, recdSerials: [sn("W1"), sn("W2")], recdUnitDetails: [{ dgMake: "only one" }] }] })).status, 400);
    assert.equal(await prisma.order.count({ where: { customerId: custA.id } }), before, "no order was created");
    assert.equal(await prisma.recdUnit.count(), units0, "no unit was created");
  });

  // ---- ONE DG model per unit on a report: the unit's own DG Model No first, else the site's, never both ----
  const detailOf = async (reportId: string) => (await call(mgmt, "GET", `/service-reports/${reportId}`)).body;
  /** The value printed on the PDF's "DG:" row (the line starts with "DG: " and is not one of the DG Make / Model No / Serial No lines). */
  // The PDF summary no longer has a separate "DG" row when the equipment block exists; the DG model is the block's "DG Model No" line.
  const pdfDgRow = (text: string) => (text.match(/^DG Model No: (.*)$/m) ?? text.match(/^DG: (.*)$/m) ?? [])[1] ?? null; // a report without the block keeps the summary "DG" row

  test("DG model 1/5 - the unit's DG Model No differs from the site's: the UNIT's value is the only DG model shown (detail 'DG' row, equipment block, PDF 'DG' row and block, report form options)", async () => {
    const serial = sn("DM1");
    const o = await order(custA, { recdSerials: [serial], recdUnitDetails: [{ dgModelNo: "UNIT-DGM-1" }], dgModel: "SITE-DGM-1" });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [unit] = await unitsOf(o.body.id);
    const rep = await signedReport(custA, unit);
    const d = await detailOf(rep);
    assert.equal(d.site.dgModel, "UNIT-DGM-1", "the detail page's DG row");
    assert.equal(d.equipment.dgModelNo, "UNIT-DGM-1", "the equipment block");
    const text = await pdfText(rep);
    assert.equal(pdfDgRow(text), "UNIT-DGM-1", "the PDF's DG Model No line");
    assert.ok(text.includes("DG Model No: UNIT-DGM-1"));
    assert.ok(!text.includes("SITE-DGM-1"), "the site's different DG model is not printed anywhere on the report");
    const opt = (await options(custA)).find((u) => u.id === unit.id);
    assert.equal(opt.equipment.dgModelNo, "UNIT-DGM-1");
    assert.equal(opt.site.dgModel, "UNIT-DGM-1");
  });

  test("DG model 2/5 - the unit has no DG Model No: the site's DG model appears, and it is the same value in the DG row and the equipment block", async () => {
    const serial = sn("DM2");
    const o = await order(custA, { recdSerials: [serial], recdUnitDetails: [{ modelNo: "DM2-RM" }], dgModel: "SITE-DGM-2" });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [unit] = await unitsOf(o.body.id);
    const rep = await signedReport(custA, unit);
    const d = await detailOf(rep);
    assert.equal(d.site.dgModel, "SITE-DGM-2");
    assert.equal(d.equipment.dgModelNo, "SITE-DGM-2");
    const text = await pdfText(rep);
    assert.equal(pdfDgRow(text), "SITE-DGM-2");
    assert.ok(text.includes("DG Model No: SITE-DGM-2"));
  });

  test("DG model 3/5 - both are empty: no DG model is shown anywhere (the DG row stays empty, the block says 'Not recorded') - nothing is invented", async () => {
    const serial = sn("DM3");
    const o = await order(custA, { recdSerials: [serial], recdUnitDetails: [{ modelNo: "DM3-RM", unitName: "DM3-RU" }] });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [unit] = await unitsOf(o.body.id);
    const rep = await signedReport(custA, unit);
    const d = await detailOf(rep);
    assert.equal(d.site.dgModel, null);
    assert.equal(d.equipment.dgModelNo, null);
    const text = await pdfText(rep);
    assert.equal(pdfDgRow(text), "Not recorded", "the PDF's DG Model No line has no model");
    assert.ok(text.includes("DG Model No: Not recorded"));
  });

  test("DG model 4/5 - units of the SAME order with different DG models: each unit's report shows its own, never the other's; a third unit with none shows the order's site value", async () => {
    const [s1, s2, s3] = [sn("DM4A"), sn("DM4B"), sn("DM4C")];
    const o = await order(custA, { quantity: 3, recdSerials: [s1, s2, s3], dgModel: "ORDER-SITE-DGM", recdUnitDetails: [{ dgModelNo: "UNIT-A-DGM" }, { dgModelNo: "UNIT-B-DGM" }, {}] });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const units = await unitsOf(o.body.id);
    const by = (serial: string) => units.find((u: any) => u.serialNo === serial);
    const [ra, rb, rc] = [await signedReport(custA, by(s1)), await signedReport(custA, by(s2)), await signedReport(custA, by(s3))];
    const [da, db, dc] = [await detailOf(ra), await detailOf(rb), await detailOf(rc)];
    assert.deepEqual([da.site.dgModel, da.equipment.dgModelNo], ["UNIT-A-DGM", "UNIT-A-DGM"]);
    assert.deepEqual([db.site.dgModel, db.equipment.dgModelNo], ["UNIT-B-DGM", "UNIT-B-DGM"]);
    assert.equal(dc.site.dgModel, "ORDER-SITE-DGM", "a unit with no DG model of its own falls back to the site's");
    assert.equal(dc.equipment, null, "and, with nothing typed for it, shows no equipment block (as for any older unit)");
    const [ta, tb] = [await pdfText(ra), await pdfText(rb)];
    assert.equal(pdfDgRow(ta), "UNIT-A-DGM");
    assert.equal(pdfDgRow(tb), "UNIT-B-DGM");
    assert.ok(!ta.includes("UNIT-B-DGM") && !ta.includes("ORDER-SITE-DGM"), "report A shows no other DG model");
    assert.ok(!tb.includes("UNIT-A-DGM") && !tb.includes("ORDER-SITE-DGM"), "report B shows no other DG model");
  });

  test("DG model 5/5 - an older order (site-level DG model only, no unit DG, edited later in the customer portal's site field) still reports the site's value, and a site edit does not touch a unit's own value", async () => {
    const serial = sn("DM5");
    const o = await order(custB, { recdSerials: [serial], dgModel: "OLD-SITE-DGM" });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [unit] = await unitsOf(o.body.id);
    const rep = await signedReport(custB, unit);
    assert.equal((await detailOf(rep)).site.dgModel, "OLD-SITE-DGM");
    assert.equal(pdfDgRow(await pdfText(rep)), "OLD-SITE-DGM");
    // the customer portal edits the SITE's DG model (PATCH /sites/:id/company-details) - simulated here at the data level: the site value changes, the unit's own value stays
    const ownSerial = sn("DM5B");
    const o2 = await order(custB, { recdSerials: [ownSerial], recdUnitDetails: [{ dgModelNo: "KEEP-UNIT-DGM" }], dgModel: "BEFORE-PORTAL" });
    assert.equal(o2.status, 201);
    await prisma.site.update({ where: { orderId: o2.body.id }, data: { dgModel: "AFTER-PORTAL-EDIT" } });
    const [u2] = await unitsOf(o2.body.id);
    const d2 = await detailOf(await signedReport(custB, u2));
    assert.equal(d2.site.dgModel, "KEEP-UNIT-DGM", "the unit's own DG Model No keeps priority after the site value changes");
    assert.equal(d2.equipment.dgModelNo, "KEEP-UNIT-DGM");
    assert.equal((await prisma.site.findUniqueOrThrow({ where: { orderId: o2.body.id } })).dgModel, "AFTER-PORTAL-EDIT", "the site-level value itself is untouched");
  });
  test("KVA 1/2 - the New Service Report options and the saved report show the physical unit's OWN KVA (380), never the item's catalogue capacity (320)", async () => {
    const product = await prisma.product.create({ data: { name: `${PREFIX} KVA320`, model: `${PREFIX}-KVA320`, capacityKva: 320 } });
    ids.products.add(product.id);
    const o = await order(custB, { productId: product.id, recdSerials: [sn("KVA")], recdUnitDetails: [{ kva: 380 }] });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [unit] = await unitsOf(o.body.id);
    const opt = (await options(custB)).find((u: any) => u.id === unit.id);
    assert.equal(opt.kva, 380, "the form shows the unit's KVA");
    const detail = await detailOf(await signedReport(custB, unit));
    assert.equal(detail.equipment.kva, "380");
    // an older unit with no KVA of its own still falls back to the item's capacity
    const o2 = await order(custB, { productId: product.id, recdSerials: [sn("KVAOLD")] });
    const [old] = await unitsOf(o2.body.id);
    assert.equal(old.kva, null);
    assert.equal((await options(custB)).find((u: any) => u.id === old.id).kva, 320);
  });

  test("KVA 2/2 - a unit whose ONLY equipment value is its KVA (62.5) still gets the equipment block, on screen and in the PDF; a unit with nothing has none", async () => {
    const o = await order(custB, { recdSerials: [sn("KVAONLY")], recdUnitDetails: [{ kva: 62.5 }] });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const [unit] = await unitsOf(o.body.id);
    const rep = await signedReport(custB, unit);
    const detail = await detailOf(rep);
    assert.ok(detail.equipment, "equipment block present");
    assert.equal(detail.equipment.kva, "62.5");
    assert.match(await pdfText(rep), /62\.5/, "KVA is printed in the PDF");
  });
});
