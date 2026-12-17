import { Prisma } from "@prisma/client";
import { canCorrectSerial, MAX_ORDER_VALUE, type UpdateOrderInput } from "@recd/shared";
import { prisma } from "./prisma";
import { OrderCreationError, resolveDuplicatePo } from "./orderCreation";
import { lockedItemValues, rowValue, totalBaseValue } from "./orderValues";
import { unitHistoryBlockers } from "./unitRetention";
import { takenSerialsMessage } from "./serials";
import { isSerialConflict } from "./uniqueViolations";

type Tx = Prisma.TransactionClient;

const refuse = (message: string, status: 400 | 409 = 409): never => {
  throw new OrderCreationError(status, message);
};

/** What ties the matching units to other records. Empty = they can safely change hands, change item or be removed. */
async function unitTies(tx: Tx, where: Prisma.RecdUnitWhereInput): Promise<string[]> {
  const found = await unitHistoryBlockers(where, tx);
  if (await tx.amcOrderUnit.count({ where: { unit: where } })) found.push("an AMC order");
  if (await tx.warrantyHistory.count({ where: { unit: where } })) found.push("warranty history");
  return found;
}

/**
 * Applies an edit of an order (PO, customer, dates, exhaust hookup, each item's product / quantity / price / GST, each unit's serial and details)
 * in ONE transaction: either all of it is saved or none of it. Only the fields present in `input` are touched.
 */
export async function editOrder(orderId: string, input: UpdateOrderInput, actor: { userId: string; roleKey: string | null }) {
  const { units = [], items = [], addItems = [], removeItems = [] } = input;
  try {
    await prisma.$transaction(async (tx) => {
      await lockedItemValues(tx, orderId);
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: { site: { select: { id: true } }, lineItems: true },
      });

      // Customer and PO. The duplicate-PO rule is the one a new order goes through (no override from here).
      const customerId = input.customerId ?? order.customerId;
      const customerChanged = customerId !== order.customerId;
      if (customerChanged) {
        if (!(await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } }))) refuse("Customer not found", 400);
        const ties = await unitTies(tx, { orderId });
        const tickets = order.site ? await tx.complaint.count({ where: { siteId: order.site.id } }) : 0;
        if (ties.length || tickets) refuse(`The customer of this order cannot be changed - it has ${[...ties, ...(tickets && !ties.length ? [`${tickets} service ticket(s)`] : [])].join(", ")}. Nothing was saved.`);
      }
      const poNumber = input.poNumber ?? order.poNumber;
      // A change of letter case only is the same PO.
      const poChanged = poNumber?.trim().toLowerCase() !== order.poNumber?.trim().toLowerCase();
      let poDuplicateFlag: boolean | undefined;
      if ((poChanged || customerChanged) && poNumber) {
        poDuplicateFlag = await resolveDuplicatePo(tx, { customerId, poNumber, allowDuplicatePo: input.allowDuplicatePo, roleKey: actor.roleKey });
      }

      // Units first, so a quantity reduction below sees any serial typed in this same edit.
      for (const { id, serialNo, expectedSerialNo, ...fields } of units) {
        // Scoped to this order: a unit id from another order matches nothing and the whole edit is rolled back.
        const unit = await tx.recdUnit.findFirst({ where: { id, orderId }, select: { serialNo: true, status: true } });
        if (!unit) refuse("One of the units does not belong to this order. Nothing was saved.", 400);
        const data: Prisma.RecdUnitUpdateInput = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v || null]));
        // (an empty text box and a cleared KVA are both saved as NULL)
        if (serialNo !== undefined && serialNo !== unit!.serialNo) {
          if (await tx.recdUnit.findUnique({ where: { serialNo }, select: { id: true } })) refuse(takenSerialsMessage([serialNo]));
          if (unit!.serialNo) {
            // Replacing a saved serial is a correction: same rules as PATCH /recd-units/:id/serial.
            if (!canCorrectSerial(actor.roleKey)) throw Object.assign(new OrderCreationError(400, "Only an administrator can correct a serial number. Nothing was saved."), { status: 403 });
            if (!input.serialReason) refuse("Give the reason for changing the serial number.", 400);
            if (unit!.status !== "active") refuse("A retired unit keeps its serial number.");
            if (expectedSerialNo !== unit!.serialNo) refuse("The serial number of this unit changed meanwhile - reload and try again.");
            await tx.recdUnitSerialHistory.create({ data: { unitId: id, previousSerialNo: unit!.serialNo, newSerialNo: serialNo, reason: input.serialReason!, actorId: actor.userId } });
          }
          data.serialNo = serialNo;
        }
        await tx.recdUnit.update({ where: { id }, data });
      }

      type NewUnit = NonNullable<NonNullable<UpdateOrderInput["addItems"]>[number]["newUnits"]>[number];
      /** Creates `count` units for one item: first the rows typed in the form, then blank "serial pending" ones. */
      const createUnits = async (lineItemId: string | null, productId: string, count: number, typed: NewUnit[]) => {
        const serials = typed.map((u) => u.serialNo).filter((s): s is string => !!s);
        if (new Set(serials).size !== serials.length) refuse("The same serial number is entered twice", 400);
        const taken = serials.length ? await tx.recdUnit.findMany({ where: { serialNo: { in: serials } }, select: { serialNo: true } }) : [];
        if (taken.length) refuse(takenSerialsMessage(taken.map((u) => u.serialNo!)));
        const base = Date.now();
        await tx.recdUnit.createMany({
          data: Array.from({ length: count }, (_, i) => {
            const d = typed[i];
            return {
              orderId, siteId: order.site?.id, productId, lineItemId, createdAt: new Date(base + i),
              serialNo: d?.serialNo || null, kva: d?.kva ?? null, recdUnitName: d?.unitName || null, recdModelNo: d?.modelNo || null,
              dgSerialNo: d?.dgSerialNo || null, dgModelNo: d?.dgModelNo || null, dgMake: d?.dgMake || null,
            };
          }),
        });
      };

      let valuesTouched = false;
      for (const item of items) {
        const line = item.id === null ? null : order.lineItems.find((li) => li.id === item.id) ?? refuse("One of the items does not belong to this order. Nothing was saved.", 400);
        const current = line ?? { productId: order.productId, quantity: order.quantity, unitRate: order.unitRate };
        const inItem: Prisma.RecdUnitWhereInput = { orderId, lineItemId: item.id };
        const productId = item.productId ?? current.productId;
        if (productId !== current.productId) {
          if (!(await tx.product.findUnique({ where: { id: productId }, select: { id: true } }))) refuse("Product not found", 400);
          const ties = await unitTies(tx, inItem);
          if (ties.length) refuse(`This item cannot be changed to another product - its units have ${ties.join(", ")}. Nothing was saved.`);
          await tx.recdUnit.updateMany({ where: inItem, data: { productId } });
        }

        const quantity = item.quantity ?? current.quantity;
        const newUnits = item.newUnits ?? [];
        if (quantity !== current.quantity || newUnits.length) {
          const existing = await tx.recdUnit.findMany({ where: inItem, select: { id: true, serialNo: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
          const surplus = existing.length - quantity;
          if (newUnits.length > Math.max(0, -surplus)) refuse("There are more equipment rows than the quantity of this item. Nothing was saved.", 400);
          if (surplus > 0 && quantity !== current.quantity) {
            // Only units with no serial number are removed, newest first.
            const removable = existing.filter((u) => !u.serialNo).slice(0, surplus).map((u) => u.id);
            if (removable.length < surplus) refuse(`The quantity cannot go below ${existing.length - removable.length}: those units already have a serial number. Nothing was saved.`);
            const ties = await unitTies(tx, { id: { in: removable } });
            if (ties.length) refuse(`The quantity cannot be reduced - a unit that would be removed has ${ties.join(", ")}. Nothing was saved.`);
            await tx.recdUnit.deleteMany({ where: { id: { in: removable } } });
          } else if (surplus < 0) {
            await createUnits(item.id, productId, -surplus, newUnits);
          }
        }

        const unitRate = item.unitRate ?? (current.unitRate === null ? undefined : Number(current.unitRate));
        const repriced = item.unitRate !== undefined || (quantity !== current.quantity && unitRate !== undefined);
        const value = repriced ? rowValue(quantity, unitRate, undefined) : undefined;
        if (value !== undefined && value > MAX_ORDER_VALUE) refuse("Quantity x unit rate is too large", 400);
        valuesTouched ||= repriced;
        const data = { productId, quantity, unitRate: item.unitRate, gstPercent: item.gstPercent };
        if (line) await tx.orderLineItem.update({ where: { id: line.id }, data: { ...data, value } });
        else await tx.order.update({ where: { id: orderId }, data: { ...data, itemValue: value } });
      }

      for (const [index, item] of addItems.entries()) {
        if (!(await tx.product.findUnique({ where: { id: item.productId }, select: { id: true } }))) refuse("Product not found", 400);
        if ((item.newUnits?.length ?? 0) > item.quantity) refuse("There are more equipment rows than the quantity of this item. Nothing was saved.", 400);
        const value = rowValue(item.quantity, item.unitRate, undefined);
        if (value !== undefined && value > MAX_ORDER_VALUE) refuse("Quantity x unit rate is too large", 400);
        const li = await tx.orderLineItem.create({ data: { orderId, productId: item.productId, quantity: item.quantity, unitRate: item.unitRate, gstPercent: item.gstPercent, value, createdAt: new Date(Date.now() + index) } });
        await createUnits(li.id, item.productId, item.quantity, item.newUnits ?? []);
        valuesTouched = true;
      }

      // Extra rows go first, so that when the order's own item is removed the row promoted into its place is one that stays.
      for (const id of [...new Set(removeItems)].sort((a, b) => Number(a === null) - Number(b === null))) {
        if (id !== null && !(await tx.orderLineItem.findFirst({ where: { id, orderId }, select: { id: true } }))) refuse("One of the items does not belong to this order. Nothing was saved.", 400);
        const inItem: Prisma.RecdUnitWhereInput = { orderId, lineItemId: id };
        if (await tx.recdUnit.count({ where: { ...inItem, serialNo: { not: null } } })) refuse("This item cannot be removed: its units already have a serial number. Nothing was saved.");
        const ties = await unitTies(tx, inItem);
        if (ties.length) refuse(`This item cannot be removed - its units have ${ties.join(", ")}. Nothing was saved.`);
        await tx.recdUnit.deleteMany({ where: inItem });
        if (id !== null) await tx.orderLineItem.delete({ where: { id } });
        else {
          // The order's own item is stored on the order itself: the next item row moves up into it, units and all.
          const next = await tx.orderLineItem.findFirst({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
          if (!next) refuse("An order needs at least one item. Nothing was saved.", 400);
          await tx.order.update({ where: { id: orderId }, data: { productId: next!.productId, quantity: next!.quantity, capacityKva: next!.capacityKva, itemValue: next!.value, unitRate: next!.unitRate, gstPercent: next!.gstPercent } });
          await tx.recdUnit.updateMany({ where: { orderId, lineItemId: next!.id }, data: { lineItemId: null } });
          await tx.orderLineItem.delete({ where: { id: next!.id } });
        }
        valuesTouched = true;
      }

      // Only an order that records every item's value gets a new total; any other keeps its recorded value.
      let total: Prisma.Decimal | null = null;
      if (valuesTouched) {
        const values = await lockedItemValues(tx, orderId);
        total = totalBaseValue([values.itemValue, ...values.lineItems.map((li) => li.value)]);
        if (total?.greaterThan(MAX_ORDER_VALUE)) refuse("The total value is too large", 400);
      }

      const toDate = (v: string | null | undefined) => (v ? new Date(v) : v);
      await tx.order.update({
        where: { id: orderId },
        data: {
          customerId,
          poNumber: input.poNumber,
          poDuplicateFlag,
          orderDate: toDate(input.orderDate),
          poDate: toDate(input.poDate),
          plannedExhaustHookupType: input.plannedExhaustHookupType,
          ...(total ? { value: total } : {}),
        },
      });
    }, { timeout: 20000 });
  } catch (err) {
    if (isSerialConflict(err)) refuse("One of those serial numbers is already registered to another unit. Nothing was saved.");
    throw err;
  }
}
