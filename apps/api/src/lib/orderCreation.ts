import { Prisma } from "@prisma/client";
import { canOverrideDuplicatePo, MAX_ORDER_ITEM_QUANTITY, PO_DUPLICATE_OVERRIDE_ROLE_KEYS, STAGE_KEY } from "@recd/shared";
import { prisma } from "./prisma";
import { isOrderNumberConflict } from "./uniqueViolations";
import { rowValue, totalBaseValue } from "./orderValues";

/**
 * The one place a NEW order (with its site and RECD units) is created for POST /orders and for the AI
 * assistant's confirmed create_order action, so both apply the same rules:
 *
 *  - the customer and the product must exist (a clean client error, not a foreign-key 500);
 *  - the PO number is checked against the same customer's orders, case-insensitively after trimming;
 *  - a duplicate is refused unless an administrator role explicitly allows it, in which case the order is flagged;
 *  - order, site and units are saved in ONE transaction, so a failure leaves nothing behind;
 *  - a generated-order-number collision is retried a bounded number of times, each retry in a fresh transaction.
 *
 * `POST /sites/:id/clone-order` uses the SAME duplicate rule (`resolveDuplicatePo`, below): the PO it copies from the source
 * order (or the one the caller enters) is checked against the customer's orders under the same lock, refused as `DUPLICATE_PO`
 * unless an administrator role passes `allowDuplicatePo`, in which case the clone is created and flagged `poDuplicateFlag`.
 * Before this, clone-order skipped the check, so any user with `manage_orders` could create a duplicate-PO order through it.
 */

/** Roles that may knowingly create a second order for the same customer + PO number. */
export const ADMIN_ROLES_FOR_PO_OVERRIDE: readonly string[] = PO_DUPLICATE_OVERRIDE_ROLE_KEYS;

/** How many order numbers are tried before giving up. */
export const ORDER_NUMBER_MAX_ATTEMPTS = 5;

/** A client-visible problem with the request (HTTP `status`, our own safe `message`, optional machine `code`). */
export class OrderCreationError extends Error {
  constructor(public status: 400 | 409, message: string, public code?: string, public existingOrderNumber?: string) {
    super(message);
    this.name = "OrderCreationError";
  }
}

export const generateOrderNumber = () => `ORD-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

export const duplicatePoMessage = (poNumber: string, existingOrderNumber: string, mayOverride: boolean) =>
  `PO ${poNumber} already exists for this customer (order ${existingOrderNumber}).` +
  (mayOverride ? " Tick 'allow duplicate PO' to create it anyway." : " Ask an admin to override if this is intentional.");

/**
 * What the AI assistant says when it meets a duplicate PO. The assistant can never approve a duplicate itself; the
 * wording only depends on whether the signed-in user could do so on the Orders page (`canOverride`).
 */
export const agentDuplicatePoMessage = (poNumber: string, existingOrderNumber: string, canOverride: boolean, customerName?: string) =>
  `PO ${poNumber} already exists for ${customerName ?? "this customer"} (order ${existingOrderNumber}). The assistant cannot approve or create a duplicate PO itself.` +
  (canOverride
    ? " If this duplicate is intentional, reject this request and enter the order on the Orders page, ticking 'Allow a duplicate PO'. Otherwise, check the PO number."
    : " Check the PO number with the customer; if the duplicate is intentional, an administrator has to enter the order on the Orders page.");

export const orderNumberExhaustedMessage = `Could not allocate a free order number after ${ORDER_NUMBER_MAX_ATTEMPTS} attempts. Nothing was saved - please submit again.`;

type Tx = Prisma.TransactionClient;

/**
 * Serialises concurrent creations for the same customer + PO number for the rest of the transaction
 * (transaction-scoped advisory lock; released automatically on commit or rollback). The key is built in SQL with
 * lower(), the same comparison the duplicate lookup uses, so the lock and the lookup always agree.
 * No unique index is added: approved duplicates and clone-order siblings legitimately share a PO.
 */
async function lockCustomerPo(tx: Tx, customerId: string, poNumber: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('order-po:' || ${customerId}::text || ':' || lower(${poNumber}::text), 0))`;
}

/**
 * The one duplicate-PO rule, run INSIDE the creating transaction (after taking the customer + PO lock): looks for another order of the same
 * customer with the same PO (case-insensitive, trimmed) and returns the value for `poDuplicateFlag`. A duplicate is refused (409 DUPLICATE_PO)
 * unless the caller asked to allow it AND holds an override role (`canOverrideDuplicatePo`); an approved duplicate is flagged on the order,
 * which is the audit trail. Another customer's identical PO is NOT a duplicate (the rule is per customer). A blank PO (legacy) is not checked.
 */
export async function resolveDuplicatePo(
  tx: Tx,
  args: { customerId: string; poNumber: string | null | undefined; allowDuplicatePo?: boolean; roleKey: string | null | undefined },
): Promise<boolean> {
  const poNumber = args.poNumber?.trim();
  if (!poNumber) return false;
  await lockCustomerPo(tx, args.customerId, poNumber);
  const dupe = await tx.order.findFirst({
    where: { customerId: args.customerId, poNumber: { equals: poNumber, mode: "insensitive" } },
    select: { orderNumber: true },
  });
  if (!dupe) return false;
  const mayOverride = canOverrideDuplicatePo(args.roleKey);
  if (!(args.allowDuplicatePo && mayOverride)) {
    throw new OrderCreationError(409, duplicatePoMessage(poNumber, dupe.orderNumber, mayOverride), "DUPLICATE_PO", dupe.orderNumber);
  }
  return true;
}

/** Throws a 400 when the customer or product does not exist (used before anything is written). */
export async function assertOrderReferences(db: Pick<typeof prisma, "customer" | "product">, customerId: string, productIds: string[]) {
  const customer = await db.customer.findUnique({ where: { id: customerId }, select: { id: true } });
  if (!customer) throw new OrderCreationError(400, "Customer not found");
  for (const productId of new Set(productIds)) {
    const product = await db.product.findUnique({ where: { id: productId }, select: { id: true } });
    if (!product) throw new OrderCreationError(400, "Product not found");
  }
}

/**
 * Runs `attempt` with a freshly generated order number, retrying (bounded) only when that number is already taken.
 * Every attempt is its own transaction, so a collision leaves no partial order, site or unit behind.
 */
export async function withOrderNumber<T>(attempt: (orderNumber: string) => Promise<T>): Promise<T> {
  for (let i = 0; i < ORDER_NUMBER_MAX_ATTEMPTS; i++) {
    try {
      return await attempt(generateOrderNumber());
    } catch (err) {
      if (isOrderNumberConflict(err)) continue;
      throw mapForeignKeyRace(err);
    }
  }
  throw new OrderCreationError(409, orderNumberExhaustedMessage, "ORDER_NUMBER_EXHAUSTED");
}

/** A customer / product deleted between our check and the insert surfaces as P2003: a safe retryable 409. */
function mapForeignKeyRace(err: unknown): unknown {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") {
    return new OrderCreationError(409, "The customer or product was changed while the order was being saved. Nothing was saved - please check and submit again.", "REFERENCE_CHANGED");
  }
  return err;
}

/** What is typed for ONE unit on the New Order form (all optional text). */
export interface UnitDetailInput { kva?: number; modelNo?: string; unitName?: string; dgSerialNo?: string; dgModelNo?: string; dgMake?: string }

/** The equipment columns of one unit row; a box left empty is simply not saved. */
const unitEquipment = (d?: UnitDetailInput) => ({
  kva: d?.kva,
  recdModelNo: d?.modelNo || undefined,
  recdUnitName: d?.unitName || undefined,
  dgSerialNo: d?.dgSerialNo || undefined,
  dgModelNo: d?.dgModelNo || undefined,
  dgMake: d?.dgMake || undefined,
});

export interface NewOrderInput {
  customerId: string;
  productId: string;
  quantity: number;
  value?: number;
  /** Value of the first item row. When given, every extra row carries its own value and the order's value is their sum. */
  itemValue?: number;
  /** Price per unit and GST % of the first item row. When given, itemValue is worked out here as quantity x unitRate. */
  unitRate?: number;
  gstPercent?: number;
  orderDate?: string;
  promisedDeliveryDate?: string;
  plannedExhaustHookupType?: string | null;
  poNumber: string;
  poDate?: string;
  serials: string[];
  /** DG / RECD capacity (kVA) of the first item row. */
  capacityKva?: number;
  /** More item rows saved under this same order and PO number (the first row is productId / quantity / serials above). */
  extraItems?: { productId: string; quantity: number; capacityKva?: number; value?: number; unitRate?: number; gstPercent?: number; serials: string[]; unitDetails?: UnitDetailInput[] }[];
  /** Optional typed details per unit (same order as `serials`): RECD Model No / Unit and the unit's own DG Serial No / Model No / Make; and DG details for the site. Empty / missing means "not entered". */
  unitDetails?: UnitDetailInput[];
  dg?: { serialNo?: string; model?: string; make?: string };
  salesEngineerId: string;
  /** The caller asked to allow a duplicate PO (honoured only for administrator roles). */
  allowDuplicatePo?: boolean;
  /** Role of the caller; decides whether `allowDuplicatePo` may be honoured. */
  roleKey: string | null;
}

export async function createNewOrder(input: NewOrderInput) {
  const poNumber = input.poNumber.trim();
  if (!poNumber) throw new OrderCreationError(400, "PO number is required");
  // Every item row holds 1-50 whole units, whoever the caller is (the form, the API or the assistant). Checked before anything is written.
  for (const quantity of [input.quantity, ...(input.extraItems ?? []).map((i) => i.quantity)]) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_ITEM_QUANTITY) {
      throw new OrderCreationError(400, `Each item must have a whole quantity from 1 to ${MAX_ORDER_ITEM_QUANTITY}`);
    }
  }
  await assertOrderReferences(prisma, input.customerId, [input.productId, ...(input.extraItems ?? []).map((i) => i.productId)]);

  // A rated row's value is always quantity x unit rate, whatever the caller sent.
  const itemValue = rowValue(input.quantity, input.unitRate, input.itemValue);
  const extraItems = (input.extraItems ?? []).map((i) => ({ ...i, value: rowValue(i.quantity, i.unitRate, i.value) }));

  return withOrderNumber((orderNumber) =>
    prisma.$transaction(async (tx) => {
      const poDuplicateFlag = await resolveDuplicatePo(tx, { customerId: input.customerId, poNumber, allowDuplicatePo: input.allowDuplicatePo, roleKey: input.roleKey });

      const firstStage = await tx.stageDefinition.findUniqueOrThrow({ where: { key: STAGE_KEY.ORDER_RECEIVED } });
      const created = await tx.order.create({
        data: {
          orderNumber,
          customerId: input.customerId,
          productId: input.productId,
          quantity: input.quantity,
          // With item values the total is worked out here, never taken from the caller. Without them (the AI assistant) the given value is kept as before.
          value: itemValue === undefined ? input.value : totalBaseValue([itemValue, ...extraItems.map((i) => i.value)]) ?? undefined,
          itemValue,
          unitRate: input.unitRate,
          gstPercent: input.gstPercent,
          orderDate: input.orderDate ? new Date(input.orderDate) : undefined,
          promisedDeliveryDate: input.promisedDeliveryDate ? new Date(input.promisedDeliveryDate) : undefined,
          plannedExhaustHookupType: input.plannedExhaustHookupType ?? undefined,
          capacityKva: input.capacityKva,
          poNumber,
          poDate: input.poDate ? new Date(input.poDate) : undefined,
          poDuplicateFlag,
          salesEngineerId: input.salesEngineerId,
          // The site keeps its own single set of DG values only for callers that still send them at order level; per-unit DG details live on each unit and are never
          // copied onto the site (a unit that left a box empty must not pick up another unit's value).
          site: { create: { currentStageId: firstStage.id, dgSerialNo: input.dg?.serialNo || undefined, dgModel: input.dg?.model || undefined, dgMake: input.dg?.make || undefined } },
        },
        include: { site: true },
      });
      // Rows saved in one batch would share a timestamp, so each item and unit gets its own (one millisecond apart, in form order). Reads sort by it, which keeps the
      // item sequence and the unit order exactly as entered without a schema change.
      const base = Date.now();
      await tx.recdUnit.createMany({
        data: input.serials.map((serialNo, i) => ({
          serialNo: serialNo || null, orderId: created.id, siteId: created.site?.id, productId: input.productId, createdAt: new Date(base + i),
          ...unitEquipment(input.unitDetails?.[i]),
        })),
      });
      // Extra item rows: each is an OrderLineItem of THIS order (so it shares the order id and PO number), with its own units and serials.
      for (const [itemIndex, item] of extraItems.entries()) {
        const li = await tx.orderLineItem.create({ data: { createdAt: new Date(base + 1000 * (itemIndex + 1)), orderId: created.id, productId: item.productId, quantity: item.quantity, capacityKva: item.capacityKva, value: item.value, unitRate: item.unitRate, gstPercent: item.gstPercent } });
        await tx.recdUnit.createMany({
          data: item.serials.map((serialNo, i) => ({
            serialNo: serialNo || null, orderId: created.id, siteId: created.site?.id, productId: item.productId, lineItemId: li.id, createdAt: new Date(base + 1000 * (itemIndex + 1) + i),
            ...unitEquipment(item.unitDetails?.[i]),
          })),
        });
      }
      return created;
    }),
  );
}
