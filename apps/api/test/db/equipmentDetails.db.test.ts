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
    for (const u of bUnits) assert.ok(!JSON.stringify(u.equipment).includes("A-"), "no Alpha value appears for Beta");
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
    assert.deepEqual(d1.equipment, { recdUnit: "PDF-UNIT-ONE", recdModelNo: "PDF-MODEL-ONE", recdSerialNo: s1, dgMake: "PDF-DGMAKE", dgModelNo: "PDF-DGMODEL", dgSerialNo: "PDF-DGSN" });
    assert.deepEqual(d2.equipment, { recdUnit: "PDF-UNIT-TWO", recdModelNo: "PDF-MODEL-TWO", recdSerialNo: s2, dgMake: "PDF-DGMAKE", dgModelNo: "PDF-DGMODEL", dgSerialNo: "PDF-DGSN" });
    const t1 = await pdfText(rep1), t2 = await pdfText(rep2);
    for (const line of ["RECD Unit: PDF-UNIT-ONE", "RECD Model No: PDF-MODEL-ONE", `RECD Serial No: ${s1}`, "DG Make: PDF-DGMAKE", "DG Model No: PDF-DGMODEL", "DG Serial No: PDF-DGSN"]) assert.ok(t1.includes(line), `PDF 1 has "${line}"`);
    for (const line of ["RECD Unit: PDF-UNIT-TWO", "RECD Model No: PDF-MODEL-TWO", `RECD Serial No: ${s2}`]) assert.ok(t2.includes(line), `PDF 2 has "${line}"`);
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
    for (const absent of ["RECD Unit:", "RECD Model No:", "RECD Serial No:", "DG Make:", "DG Model No:", "DG Serial No:"]) assert.ok(!text.includes(absent), `no "${absent}" row on an older report`);
    assert.ok(text.includes(`RECD serial number: ${serial}`), "the existing serial row is unchanged");
  });
});
