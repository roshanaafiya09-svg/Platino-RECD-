import { Router } from "express";
import { addOrderLineItemSchema, createOrderSchema, PERMISSION_KEY, updateOrderSchema } from "@recd/shared";
import { prisma } from "../lib/prisma";
import { authenticate, requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { asString } from "../lib/params";
import { findTakenSerials, takenSerialsMessage } from "../lib/serials";
import { isSerialConflict, SERIAL_RACE_MESSAGE } from "../lib/uniqueViolations";
import { assertOrderReferences, createNewOrder, OrderCreationError, resolveDuplicatePo } from "../lib/orderCreation";
import { isUnitHistoryViolation, unitHistoryBlockedMessage, unitHistoryBlockers } from "../lib/unitRetention";
import { SITE_PEOPLE_INCLUDE } from "../lib/safeSelect";
import { lockedItemValues, rowValue, totalBaseValue } from "../lib/orderValues";

export const ordersRouter = Router();
ordersRouter.use(authenticate);


ordersRouter.get("/", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const where = req.auth!.customerId ? { customerId: req.auth!.customerId } : {};
  const orders = await prisma.order.findMany({
    where,
    include: { customer: true, product: true, site: { include: { currentStage: true } }, lineItems: { include: { product: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }, units: { select: { id: true, serialNo: true, lineItemId: true, recdUnitName: true, recdModelNo: true, dgMake: true, dgSerialNo: true, dgModelNo: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    orderBy: { createdAt: "desc" },
  });
  res.json(orders);
});

ordersRouter.get("/:id", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const orderId = asString(req.params.id);
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      customer: { include: { contacts: { select: { id: true, name: true, phone: true, email: true } } } },
      product: true,
      salesEngineer: { select: { id: true, name: true } },
      site: { include: SITE_PEOPLE_INCLUDE },
      lineItems: { include: { product: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      units: { include: { product: { select: { id: true, name: true, model: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.auth!.customerId && order.customerId !== req.auth!.customerId) {
    return res.status(403).json({ error: "Forbidden" });
  }

  // A customer can have multiple orders, each with its own site - surface the sibling
  // sites here so an order's page shows the customer's full site footprint, not just this one.
  const otherSites = await prisma.site.findMany({
    where: { order: { customerId: order.customerId }, NOT: { id: order.site?.id } },
    include: { currentStage: true, order: { select: { orderNumber: true } } },
    orderBy: { createdAt: "desc" },
  });

  res.json({ ...order, otherCustomerSites: otherSites });
});

ordersRouter.post("/", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const data = parsed.data;

  try {
    // Unknown customer / product is a clean 400 (see lib/orderCreation.ts for the shared creation rules).
    await assertOrderReferences(prisma, data.customerId, [data.productId]);

    const taken = await findTakenSerials([...data.recdSerials, ...(data.extraItems ?? []).flatMap((i) => i.recdSerials)].filter(Boolean));
    if (taken.length) {
      return res.status(409).json({ error: takenSerialsMessage(taken) });
    }

    // Duplicate-PO guard (same customer, case-insensitive, trimmed), checked INSIDE the creating transaction under a
    // per-customer+PO lock so two simultaneous requests cannot both pass. Admins may knowingly override, in which case
    // the order is flagged so it shows up in review. Order, site and units are saved together: if a request racing us
    // registers one of the serials first, the unique index rejects ours and the whole transaction rolls back.
    const order = await createNewOrder({
      customerId: data.customerId,
      productId: data.productId,
      quantity: data.quantity,
      value: data.value,
      itemValue: data.itemValue,
      unitRate: data.unitRate,
      gstPercent: data.gstPercent,
      orderDate: data.orderDate,
      promisedDeliveryDate: data.promisedDeliveryDate,
      plannedExhaustHookupType: data.plannedExhaustHookupType,
      poNumber: data.poNumber,
      poDate: data.poDate,
      serials: data.recdSerials,
      capacityKva: data.capacityKva,
      extraItems: data.extraItems?.map((i) => ({ productId: i.productId, quantity: i.quantity, capacityKva: i.capacityKva, value: i.value, unitRate: i.unitRate, gstPercent: i.gstPercent, serials: i.recdSerials, unitDetails: i.recdUnitDetails })),
      unitDetails: data.recdUnitDetails,
      dg: { serialNo: data.dgSerialNo, model: data.dgModel, make: data.dgMake },
      salesEngineerId: req.auth!.userId,
      allowDuplicatePo: data.allowDuplicatePo,
      roleKey: req.auth!.roleKey,
    });
    res.status(201).json(order);
  } catch (err) {
    // Say which constraint actually fired; anything else is a real failure, not a validation error.
    if (err instanceof OrderCreationError) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    if (isSerialConflict(err)) return res.status(409).json({ error: SERIAL_RACE_MESSAGE });
    throw err;
  }
});

/** Edits an order's PO number and the equipment details of its units, all or nothing. */
ordersRouter.patch("/:id", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const parsed = updateOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { poNumber, units = [] } = parsed.data;

  const orderId = asString(req.params.id);
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, customerId: true, poNumber: true } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.auth!.customerId && order.customerId !== req.auth!.customerId) {
    return res.status(403).json({ error: "Forbidden" });
  }

  try {
    await prisma.$transaction(async (tx) => {
      if (poNumber !== undefined && poNumber !== order.poNumber) {
        // A change of letter case only is the same PO; anything else goes through the same duplicate rule as a new order (no override from here).
        if (poNumber.toLowerCase() !== order.poNumber?.trim().toLowerCase()) {
          await resolveDuplicatePo(tx, { customerId: order.customerId, poNumber, roleKey: req.auth!.roleKey });
          await tx.order.update({ where: { id: orderId }, data: { poNumber, poDuplicateFlag: false } });
        } else {
          await tx.order.update({ where: { id: orderId }, data: { poNumber } });
        }
      }
      for (const { id, ...fields } of units) {
        const data = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v || null]));
        // Scoped to this order: a unit id from another order matches nothing and the whole edit is rolled back.
        const { count } = await tx.recdUnit.updateMany({ where: { id, orderId }, data });
        if (count === 0) throw new OrderCreationError(400, "One of the units does not belong to this order. Nothing was saved.");
      }
    }, { timeout: 20000 });
  } catch (err) {
    if (err instanceof OrderCreationError) {
      // The shared message talks about the New Order form's "allow duplicate" box, which this screen does not have.
      const message = err.code === "DUPLICATE_PO" ? `PO ${poNumber} already exists for this customer (order ${err.existingOrderNumber}). Nothing was saved.` : err.message;
      return res.status(err.status).json({ error: message, ...(err.code ? { code: err.code } : {}) });
    }
    throw err;
  }
  res.status(204).end();
});

/** Adds another RECD unit to an existing order (same order/site, e.g. a 500kva + a 380kva
 *  delivered together) - the alternative to POST /sites/:id/clone-order, which instead
 *  creates a fully separate order+site for the second unit. */
ordersRouter.post("/:id/line-items", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const parsed = addOrderLineItemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const orderId = asString(req.params.id);
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.auth!.customerId && order.customerId !== req.auth!.customerId) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const product = await prisma.product.findUnique({ where: { id: parsed.data.productId }, select: { id: true } });
  if (!product) return res.status(400).json({ error: "Product not found" });

  const taken = await findTakenSerials(parsed.data.recdSerials);
  if (taken.length) return res.status(409).json({ error: `Serial number already registered: ${taken.join(", ")}` });

  const siteId = (await prisma.site.findUnique({ where: { orderId }, select: { id: true } }))?.id;
  let lineItem;
  try {
    lineItem = await prisma.$transaction(async (tx) => {
      const values = await lockedItemValues(tx, orderId);
      const { unitRate, gstPercent } = parsed.data;
      const value = rowValue(parsed.data.quantity, unitRate, parsed.data.value);
      if (values.complete && value === undefined) return null;
      const li = await tx.orderLineItem.create({
        data: { orderId, productId: parsed.data.productId, quantity: parsed.data.quantity, value, unitRate, gstPercent },
        include: { product: true },
      });
      await tx.recdUnit.createMany({
        data: parsed.data.recdSerials.map((serialNo) => ({
          serialNo, orderId, siteId, productId: parsed.data.productId, lineItemId: li.id,
        })),
      });
      // Only an order that records every item's value gets a new total; any other keeps its recorded value.
      if (values.complete) {
        await tx.order.update({ where: { id: orderId }, data: { value: totalBaseValue([values.itemValue, ...values.lineItems.map((x) => x.value), value])! } });
      }
      return li;
    });
  } catch (err) {
    if (isSerialConflict(err)) return res.status(409).json({ error: SERIAL_RACE_MESSAGE });
    throw err;
  }

  if (!lineItem) return res.status(400).json({ error: "Enter the value of the item being added" });
  res.status(201).json(lineItem);
});

ordersRouter.delete("/:id/line-items/:lineItemId", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const orderId = asString(req.params.id);
  const lineItemId = asString(req.params.lineItemId);
  const lineItem = await prisma.orderLineItem.findUnique({ where: { id: lineItemId } });
  if (!lineItem || lineItem.orderId !== orderId) return res.status(404).json({ error: "Line item not found" });

  const amcLinks = await prisma.amcOrderUnit.count({ where: { unit: { lineItemId } } });
  if (amcLinks) {
    return res.status(409).json({ error: "Cannot remove this unit - it is covered by an AMC order. Remove it from the AMC first." });
  }

  const warrantyHistory = await prisma.warrantyHistory.count({ where: { unit: { lineItemId } } });
  if (warrantyHistory) {
    return res.status(409).json({ error: "Cannot remove this unit - it has warranty history, which is kept for audit." });
  }

  const otherHistory = await unitHistoryBlockers({ lineItemId });
  if (otherHistory.length) return res.status(409).json({ error: unitHistoryBlockedMessage(otherHistory, "unit") });

  try {
    await prisma.$transaction(async (tx) => {
      const values = await lockedItemValues(tx, orderId);
      await tx.recdUnit.deleteMany({ where: { lineItemId } });
      await tx.orderLineItem.delete({ where: { id: lineItemId } });
      if (values.complete) {
        const rest = values.lineItems.filter((x) => x.id !== lineItemId).map((x) => x.value);
        await tx.order.update({ where: { id: orderId }, data: { value: totalBaseValue([values.itemValue, ...rest])! } });
      }
    });
  } catch (err) {
    // A ticket / report was attached after the check above: the database (RESTRICT) refused, nothing was deleted.
    if (isUnitHistoryViolation(err)) return res.status(409).json({ error: unitHistoryBlockedMessage(["service history"], "unit") });
    throw err;
  }
  res.status(204).end();
});

/**
 * Delete an order and its site (and the site's own operational records - stage events,
 * photos, pending actions, contacts, document requirements, delivery status). Refuses if
 * anything carrying real business history points at the site (complaints), since silently
 * cascading those away would destroy audit trail.
 *
 * Upstream this also blocked on invoices / converted quotations / purchase orders /
 * expenses; none of those exist here (no finance module), so only complaints remain.
 */
ordersRouter.delete("/:id", requirePermission(PERMISSION_KEY.MANAGE_ORDERS), async (req: AuthenticatedRequest, res) => {
  const orderId = asString(req.params.id);
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { site: true } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.auth!.customerId && order.customerId !== req.auth!.customerId) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const siteId = order.site?.id;
  const complaintCount = siteId ? await prisma.complaint.count({ where: { siteId } }) : 0;
  if (complaintCount) {
    return res.status(400).json({
      error: `Cannot delete this order - it has linked records: ${complaintCount} complaint(s). Resolve or remove those first.`,
    });
  }

  const amcLinks = await prisma.amcOrderUnit.count({ where: { unit: { orderId } } });
  if (amcLinks) {
    return res.status(400).json({
      error: `Cannot delete this order - ${amcLinks} of its RECD unit(s) are covered by an AMC order.`,
    });
  }

  if (await prisma.warrantyHistory.count({ where: { unit: { orderId } } })) {
    return res.status(409).json({ error: "Cannot delete this order - one of its RECD units has warranty history, which is kept for audit." });
  }

  const otherHistory = await unitHistoryBlockers({ orderId });
  if (otherHistory.length) return res.status(409).json({ error: unitHistoryBlockedMessage(otherHistory, "order") });

  try {
    await prisma.$transaction(async (tx) => {
      if (siteId) {
        await tx.siteContact.deleteMany({ where: { siteId } });
        await tx.siteDocumentRequirement.deleteMany({ where: { siteId } });
        await tx.recdDelivery.deleteMany({ where: { siteId } });
        await tx.sitePhoto.deleteMany({ where: { siteId } });
        await tx.siteStageEvent.deleteMany({ where: { siteId } });
        await tx.pendingAction.deleteMany({ where: { siteId } });
        await tx.site.delete({ where: { id: siteId } });
      }
      await tx.recdUnit.deleteMany({ where: { orderId } });
      await tx.orderLineItem.deleteMany({ where: { orderId } });
      await tx.order.delete({ where: { id: orderId } });
    });
  } catch (err) {
    if (isUnitHistoryViolation(err)) return res.status(409).json({ error: unitHistoryBlockedMessage(["service history"], "order") });
    throw err;
  }

  res.status(204).send();
});
