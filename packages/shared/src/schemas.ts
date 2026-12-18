import { amcDurationFields, eitherEndOrDuration, EITHER_END_OR_DURATION_MESSAGE } from "./amc";
import { emailField } from "./userPolicy";
import { complaintStatusSchema } from "./ticketPolicy";
import { z } from "zod";
import { lineAmounts, paiseToRupees } from "./lineAmounts";
import { HSN_SAC_TYPE, PRODUCT_UNIT } from "./constants";

export const loginSchema = z.object({
  /** Normalised (trimmed, lower case) so the same address signs in however it is typed. */
  email: emailField,
  password: z.string().min(8),
});

/** E.164-ish mobile number: optional leading +, 8-15 digits, no leading zero. */
export const MOBILE_NUMBER_REGEX = /^\+?[1-9]\d{7,14}$/;

/**
 * Indian mobile number: 10 digits starting 6-9. Accepts a +91 / 91 / 0 prefix and common
 * separators on input and normalises to the bare 10 digits, so the same number can never be
 * stored two ways (matters for OTP delivery and duplicate checks).
 */
export function normalizeIndianMobile(input: string): string | null {
  const digits = input.replace(/[\s\-()]/g, "").replace(/^\+/, "");
  const bare = digits.replace(/^(91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(bare) ? bare : null;
}

/** The one message every mobile-number field (API and forms) shows for an invalid number. */
export const INDIAN_MOBILE_MESSAGE = "Enter a valid 10-digit Indian mobile number";

export const indianMobileSchema = z
  .string({ error: INDIAN_MOBILE_MESSAGE })
  .transform((v, ctx) => {
    const n = normalizeIndianMobile(v);
    if (!n) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: INDIAN_MOBILE_MESSAGE });
      return z.NEVER;
    }
    return n;
  });

/**
 * An OPTIONAL mobile number: left out, null or blank (spaces only) means "no number" (stored as nothing, never a dummy
 * value); anything else must pass the normal Indian mobile rule and is normalised to 10 digits.
 */
export const optionalIndianMobileSchema = z.preprocess(
  (v) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v),
  indianMobileSchema.optional(),
);

/**
 * The ways one 10-digit mobile number may already be stored in older rows (before numbers were
 * normalised on save): bare, +91, 91 or 0 prefixed. Used to find an existing record for a
 * normalised number - e.g. a customer login, or a duplicate-number check.
 */
export function mobileStorageVariants(normalized: string): string[] {
  return [normalized, `+91${normalized}`, `91${normalized}`, `0${normalized}`];
}

/** True when a stored phone value (any legacy format) is the same number as `normalized`. */
export function storedMobileMatches(stored: string | null | undefined, normalized: string): boolean {
  return !!stored && normalizeIndianMobile(stored) === normalized;
}

/** RECD serial: 3-40 chars, letters/digits and - _ / . only; stored upper-case. */
export const recdSerialSchema = z
  .string()
  .trim()
  .min(3, "Serial number is too short")
  .max(40, "Serial number is too long")
  .regex(/^[A-Za-z0-9][A-Za-z0-9\-_/.]*$/, "Use letters, digits and - _ / . only")
  .transform((v) => v.toUpperCase());

/** A serial on the New Order form: may be left blank (the unit is then "serial pending"); a typed one must pass the same rules. */
export const optionalRecdSerialSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (!v) return "";
    const parsed = recdSerialSchema.safeParse(v);
    if (parsed.success) return parsed.data;
    parsed.error.issues.forEach((issue) => ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue.message }));
    return z.NEVER;
  });

// Customer / phone-only logins take the same Indian mobile rule as everything else and match the
// stored number after normalising it, so "+91 98...", "098..." and "98..." are one and the same person.
export const requestOtpSchema = z.object({
  phone: indianMobileSchema,
});

export const verifyOtpSchema = z.object({
  phone: indianMobileSchema,
  code: z.string().length(6),
});

export const customerRegisterSchema = z.object({
  orderNumber: z.string().min(1),
  phone: indianMobileSchema,
});

export const customerVerifySchema = z.object({
  orderNumber: z.string().min(1),
  phone: indianMobileSchema,
  code: z.string().length(6),
});

/**
 * "Sign in with Google" for staff (Super Admin etc). This is an *additional* staff login
 * path alongside email+password - it does not touch the customer login flow, which stays
 * RECD Serial Number + phone + emailed OTP (customerRegisterSchema/customerVerifySchema).
 */
export const googleLoginSchema = z.object({
  /** The ID token returned by Google Identity Services' credential callback (a signed JWT). */
  credential: z.string().min(1),
});

/** Free-text equipment detail typed on the New Order form: trimmed, optional, empty means "not entered". */
const equipmentText = z.string().trim().max(120).optional();

/** The typed details of ONE unit (same position as its serial in recdSerials): its RECD Model No / RECD Unit and its own DG Serial No / DG Model No / DG Make. */
const unitKvaValue = z.number().positive("KVA must be more than 0").max(100000);
export const recdUnitDetailSchema = z.object({ kva: unitKvaValue.optional(), modelNo: equipmentText, unitName: equipmentText, dgSerialNo: equipmentText, dgModelNo: equipmentText, dgMake: equipmentText });

/** DG / RECD capacity of one item row (kVA). */
const itemCapacityKva = z.number().positive("Capacity must be more than 0").max(100000).optional();

/** The largest money amount the database columns hold (Decimal(12,2)). */
export const MAX_ORDER_VALUE = 9999999999.99;

/** Most units one item row of a New Order may hold (the New Order form allows the same 1-50). */
export const MAX_ORDER_ITEM_QUANTITY = 50;

/** Value (Rs) of one item row - the total for the whole row, not per unit. At most two decimals. */
const itemValueAmount = z
  .number()
  .nonnegative("Value cannot be negative")
  .max(MAX_ORDER_VALUE, "Value is too large")
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(String(v)), "Value can have at most two decimals");

/** Price of ONE unit (Rs), typed per item. */
const unitRateAmount = z
  .number()
  .nonnegative("Unit rate cannot be negative")
  .max(MAX_ORDER_VALUE, "Unit rate is too large")
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(String(v)), "Unit rate can have at most two decimals");

/** GST % of one item, always typed by the user - never defaulted or derived from the HSN/SAC code. */
const gstPercentValue = z
  .number()
  .min(0, "GST % cannot be negative")
  .max(100, "GST % cannot be more than 100")
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(String(v)), "GST % can have at most two decimals");

/**
 * Editing an existing order. Everything is optional and only what is sent is touched: PO, customer, dates, exhaust hookup, each item's product / quantity /
 * unit rate / GST % (`id: null` is the order's first item) and each unit's serial and equipment details (a box sent empty clears that value). Replacing a
 * serial that is already saved is a correction: it needs `expectedSerialNo` and `serialReason`. The order's total is worked out by the server.
 */
const editableEquipmentText = z.string().trim().max(120);
export const updateOrderSchema = z.object({
  poNumber: z.string().trim().min(1, "PO number is required").max(60).optional(),
  customerId: z.string().min(1).optional(),
  orderDate: z.string().datetime().nullable().optional(),
  poDate: z.string().datetime().nullable().optional(),
  plannedExhaustHookupType: z.string().max(120).nullable().optional(),
  serialReason: z.string().trim().min(3, "Give the reason for changing the serial number").max(500).optional(),
  items: z.array(z.object({
    id: z.string().min(1).nullable(),
    productId: z.string().min(1).optional(),
    quantity: z.number().int().positive().max(MAX_ORDER_ITEM_QUANTITY).optional(),
    unitRate: unitRateAmount.optional(),
    gstPercent: gstPercentValue.optional(),
    /** Units to add to this item, up to its quantity: each with its own serial ("" = pending) and equipment details, as on a new order. */
    newUnits: z.array(recdUnitDetailSchema.extend({ serialNo: optionalRecdSerialSchema.optional() }).strict()).max(MAX_ORDER_ITEM_QUANTITY).optional(),
  }).strict()).max(31).optional(),
  units: z.array(z.object({
    id: z.string().min(1),
    serialNo: recdSerialSchema.optional(),
    expectedSerialNo: z.string().optional(),
    recdUnitName: editableEquipmentText.optional(),
    recdModelNo: editableEquipmentText.optional(),
    dgMake: editableEquipmentText.optional(),
    dgSerialNo: editableEquipmentText.optional(),
    dgModelNo: editableEquipmentText.optional(),
    /** null clears the unit's own KVA. */
    kva: unitKvaValue.nullable().optional(),
  }).strict()).max(2000).optional(),
  /** New item rows for this order, each with its units. */
  addItems: z.array(z.object({
    productId: z.string().min(1),
    quantity: z.number().int().positive().max(MAX_ORDER_ITEM_QUANTITY),
    unitRate: unitRateAmount,
    gstPercent: gstPercentValue,
    newUnits: z.array(recdUnitDetailSchema.extend({ serialNo: optionalRecdSerialSchema.optional() }).strict()).max(MAX_ORDER_ITEM_QUANTITY).optional(),
  }).strict()).max(31).optional(),
  /** Item rows to take off the order (null = the order's own first item). */
  removeItems: z.array(z.string().min(1).nullable()).max(31).optional(),
  allowDuplicatePo: z.boolean().optional(),
}).strict();
export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;

/** Unit rate and GST % travel together, and Qty x Unit Rate must fit the money columns. */
function checkRatePair(v: { quantity: number; unitRate?: number; gstPercent?: number }, ctx: z.RefinementCtx) {
  if ((v.unitRate === undefined) !== (v.gstPercent === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["gstPercent"], message: "Enter both the unit rate and the GST %" });
  }
  const { base } = lineAmounts(v.quantity, v.unitRate, v.gstPercent);
  if (base !== null && paiseToRupees(base) > MAX_ORDER_VALUE) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["unitRate"], message: "Quantity x unit rate is too large" });
  }
}

/** One additional item row of a new order (the first item is the order's own productId / quantity / recdSerials). */
export const newOrderItemSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().int().positive().max(MAX_ORDER_ITEM_QUANTITY),
  capacityKva: itemCapacityKva,
  /** Total value of this row. */
  value: itemValueAmount.optional(),
  /** Price per unit and GST %. When given, the server sets `value` to quantity x unitRate. */
  unitRate: unitRateAmount.optional(),
  gstPercent: gstPercentValue.optional(),
  /** One entry per unit of this row; "" where the serial is not known yet. */
  recdSerials: z.array(optionalRecdSerialSchema),
  recdUnitDetails: z.array(recdUnitDetailSchema).optional(),
}).superRefine((v, ctx) => {
  checkRatePair(v, ctx);
  if (v.recdSerials.length !== v.quantity) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: `Enter ${v.quantity} RECD serial number(s) - one per unit` });
  }
  if (v.recdUnitDetails && v.recdUnitDetails.length !== v.quantity) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdUnitDetails"], message: `Give the RECD details for all ${v.quantity} unit(s), or none` });
  }
});

export const createOrderSchema = z.object({
  customerId: z.string(),
  productId: z.string(),
  quantity: z.number().int().positive().max(MAX_ORDER_ITEM_QUANTITY),
  // Optional: a sales-created order should still set these, but they're nullable on the
  // model to support operational orders created without commercial figures yet (e.g. a
  // site added before pricing is finalized).
  value: z.number().nonnegative().optional(),
  /** Total value of the FIRST item row. When given, every extra row needs its own value too and the server sets `value` to their sum. */
  itemValue: itemValueAmount.optional(),
  /** Price per unit and GST % of the FIRST item row. When given, every extra row needs its own pair and the server works out the values. */
  unitRate: unitRateAmount.optional(),
  gstPercent: gstPercentValue.optional(),
  orderDate: z.string().datetime().optional(),
  promisedDeliveryDate: z.string().datetime().optional(),
  plannedExhaustHookupType: z.string().optional(),
  /** Customer's purchase order number. Duplicates for the same customer are rejected unless
   *  an admin passes allowDuplicatePo, in which case the order is flagged. */
  poNumber: z.string().trim().min(1, "PO number is required").max(60),
  poDate: z.string().datetime().optional(),
  allowDuplicatePo: z.boolean().optional(),
  /** One entry per physical RECD: exactly `quantity` of them, "" where the serial is not known yet. */
  recdSerials: z.array(optionalRecdSerialSchema),
  /** Optional RECD Model No / RECD Unit per unit, in the same order as recdSerials. */
  recdUnitDetails: z.array(recdUnitDetailSchema).optional(),
  /** DG / RECD capacity (kVA) of the first item row (optional). */
  capacityKva: itemCapacityKva,
  /** More item rows under the SAME order and PO number (the first row is the fields above). Empty / missing = a single-item order, as before. */
  extraItems: z.array(newOrderItemSchema).max(30).optional(),
  /** Optional DG details for the whole order's site. Older callers only; the New Order form sends each unit's own DG details in recdUnitDetails instead. */
  dgSerialNo: equipmentText,
  dgModel: equipmentText,
  dgMake: equipmentText,
}).superRefine((v, ctx) => {
  if (v.recdSerials.length !== v.quantity) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: `Enter ${v.quantity} RECD serial number(s) - one per unit` });
  }
  if (v.recdUnitDetails && v.recdUnitDetails.length !== v.quantity) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdUnitDetails"], message: `Give the RECD details for all ${v.quantity} unit(s), or none` });
  }
  checkRatePair(v, ctx);
  // Rates are all-or-none across the rows of one order.
  const rated = [v.unitRate, ...(v.extraItems ?? []).map((i) => i.unitRate)].map((x) => x !== undefined);
  if (rated.some(Boolean) && !rated.every(Boolean)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["unitRate"], message: "Enter the unit rate and GST % of every item" });
  }
  // Item values are all-or-none, so the order's total can never be a partial sum. A rated row's value is quantity x unit rate.
  const effective = (quantity: number, unitRate: number | undefined, value: number | undefined) => {
    const { base } = lineAmounts(quantity, unitRate, undefined);
    return base === null ? value : paiseToRupees(base);
  };
  const rowValues = [effective(v.quantity, v.unitRate, v.itemValue), ...(v.extraItems ?? []).map((i) => effective(i.quantity, i.unitRate, i.value))];
  if (rowValues.some((x) => x !== undefined)) {
    if (rowValues.some((x) => x === undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["itemValue"], message: "Enter the value of every item" });
    } else if (rowValues.reduce<number>((sum, x) => sum + Math.round((x as number) * 100), 0) > Math.round(MAX_ORDER_VALUE * 100)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["itemValue"], message: "The total value is too large" });
    }
  }
  // A serial can belong to one unit only - across ALL rows of the order.
  const all = [...v.recdSerials, ...(v.extraItems ?? []).flatMap((i) => i.recdSerials)].filter(Boolean);
  if (new Set(all).size !== all.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: "Duplicate serial numbers in this order" });
  }
});

/** Adds another RECD product to an existing order/site (same order, multiple units). */
export const addOrderLineItemSchema = z.object({
  productId: z.string(),
  quantity: z.number().int().positive(),
  /** Total value of the added row. Required by the API when the order records a value for every item. */
  value: itemValueAmount.optional(),
  /** Price per unit and GST %. When given, the server sets `value` to quantity x unitRate. */
  unitRate: unitRateAmount.optional(),
  gstPercent: gstPercentValue.optional(),
  /** One serial per unit added. */
  recdSerials: z.array(recdSerialSchema),
}).superRefine((v, ctx) => {
  checkRatePair(v, ctx);
  if (v.recdSerials.length !== v.quantity) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: `Enter ${v.quantity} RECD serial number(s) - one per unit` });
  }
  if (new Set(v.recdSerials).size !== v.recdSerials.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: "Duplicate serial numbers" });
  }
});

/** Sets the serial on a unit that was created without one (legacy / agent-created). */
export const setRecdSerialSchema = z.object({ serialNo: recdSerialSchema });

/**
 * Corrects a serial that was entered wrongly. `expectedSerialNo` is the serial the caller is looking at: the change is applied only if the
 * unit still carries it, so two people correcting the same unit cannot silently overwrite each other. A reason is mandatory (audit trail).
 */
export const correctRecdSerialSchema = z.object({
  expectedSerialNo: recdSerialSchema,
  serialNo: recdSerialSchema,
  reason: z.string().trim().min(5, "Give a reason of at least 5 characters").max(500),
});

export const createRegionSchema = z.object({
  name: z.string().trim().min(2).max(80),
});
export const updateRegionSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  isActive: z.boolean().optional(),
});
export const setRegionManagersSchema = z.object({ userIds: z.array(z.string()) });
export const setSiteRegionSchema = z.object({ regionId: z.string().nullable() });

/**
 * Creates a sibling Order+Site for another RECD delivered to the same physical location -
 * same address/companyName/vendor as the source site, reset to the first stage, but its
 * own orderNumber so it's tracked independently.
 */
export const cloneOrderForSiteSchema = z.object({
  productId: z.string(),
  quantity: z.number().int().positive(),
  /** The new order's PO. Omitted = the source order's PO (then the duplicate-PO rule applies to it like to any other order). */
  poNumber: z.string().trim().min(1).max(60).optional(),
  poDate: z.string().optional(),
  /** Honoured only for administrator roles (canOverrideDuplicatePo); the order is then flagged as an approved duplicate. */
  allowDuplicatePo: z.boolean().optional(),
  /** One serial per unit. */
  recdSerials: z.array(recdSerialSchema),
}).superRefine((v, ctx) => {
  if (v.recdSerials.length !== v.quantity) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: `Enter ${v.quantity} RECD serial number(s) - one per unit` });
  }
  if (new Set(v.recdSerials).size !== v.recdSerials.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recdSerials"], message: "Duplicate serial numbers" });
  }
});

export const createStageEventSchema = z.object({
  stageDefinitionId: z.string(),
  statusOptionId: z.string(),
  comment: z.string().min(1, "Comment is required"),
  photoUrl: z.string().url().optional(),
});

export const confirmExhaustHookupSchema = z.object({
  confirmedExhaustHookupType: z.string(),
  matchesPlan: z.boolean(),
});

export const uploadSitePhotoSchema = z.object({
  checkpointId: z.string(),
  photoUrl: z.string().url(),
  caption: z.string().optional(),
});

export const updateSiteLocationSchema = z.object({
  address: z.string().optional(),
  gpsLat: z.number().min(-90).max(90).nullable().optional(),
  gpsLng: z.number().min(-180).max(180).nullable().optional(),
});

/** Site's own identity fields - end-client/site-owner name and address, editable independent of location capture. */
export const updateSiteDetailsSchema = z.object({
  companyName: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
});

export const createSiteContactSchema = z.object({
  name: z.string().min(1, "Name is required"),
  /** Mandatory, Indian mobile, stored as 10 digits. On update (partial) it is only checked when sent. */
  phone: indianMobileSchema,
  email: z.string().email().optional(),
  role: z.string().optional(),
});

export const updateSiteContactSchema = createSiteContactSchema.partial();

/** Bulk-set all document requirements for a site in one call (the UI presents them as a table). */
export const setSiteDocumentRequirementsSchema = z.object({
  requirements: z.array(
    z.object({
      requirementTypeId: z.string(),
      required: z.boolean(),
      status: z.string().optional(),
      documentUrl: z.string().url().optional(),
      notes: z.string().optional(),
    }),
  ),
});

export const upsertRecdDeliverySchema = z.object({
  productId: z.string().nullable().optional(),
  quantity: z.number().int().positive().nullable().optional(),
  deliveryStatus: z.string().optional(),
  statusNote: z.string().nullable().optional(),
  priority: z.number().int().nullable().optional(),
  expectedDate: z.string().datetime().nullable().optional(),
  actualDate: z.string().datetime().nullable().optional(),
});

export const createComplaintSchema = z.object({
  siteId: z.string(),
  /** Specific RECD the ticket is about (must belong to siteId). When set, the one-open-ticket
   *  rule applies per unit instead of per site. */
  unitId: z.string().optional(),
  category: z.string(),
  issueCategory: z.string().optional(),
  description: z.string().min(1),
  severity: z.enum(["low", "medium", "high", "critical"]),
  /** Photo of the RECD/DG nameplate - mandatory on the customer complaint form. */
  attachmentUrl: z.string().min(1, "A photo attachment is required"),
});

export const updateComplaintStatusSchema = z.object({
  /** One of the nine existing statuses (ticketPolicy.ts); anything else is a 400. */
  status: complaintStatusSchema,
  rootCause: z.string().optional(),
  resolutionNotes: z.string().optional(),
  remarks: z.string().optional(),
  serviceReportUrl: z.string().optional(),
  /** Required (checked by the API against the ticket's current status) when a CLOSED ticket is reopened; recorded in the history. */
  reopenReason: z.string().max(1000).optional(),
  /** Only complaint managers (service team / management) may (re)assign; field engineers cannot. */
  assignedToId: z.string().nullable().optional(),
});

export const siteCompanyDetailsSchema = z.object({
  companyName: z.string().min(1),
  address: z.string().min(1),
  dgCapacityKva: z.number().positive(),
  dgModel: z.string().min(1),
  sitePocName: z.string().min(1),
  sitePocNumber: indianMobileSchema,
});

export const createAmcOrderSchema = z.object({
  poNo: z.string().min(1),
  poDate: z.string().datetime(),
  customerId: z.string(),
  location: z.string().min(1),
  item: z.string().min(1),
  qty: z.number().int().positive(),
  amcFrequencyPerYear: z.number().int().positive(),
  amcType: z.enum(["camc", "namc"]),
  /** RECD units (by RecdUnit.id) this contract covers; all must belong to `customerId`. */
  unitIds: z
    .array(z.string().min(1))
    .max(100)
    .default([])
    .refine((ids) => new Set(ids).size === ids.length, { message: "A unit can only be listed once" }),
  /** Explicit contract period (Requirement 7). All optional: with none given the period starts on the PO date and lasts the configured duration. */
  ...amcDurationFields,
}).refine(eitherEndOrDuration, { message: EITHER_END_OR_DURATION_MESSAGE });

export const resolvePendingActionSchema = z.object({
  resolution: z.string(),
  notes: z.string().optional(),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(1),
  email: emailField,
  roleKey: z.string(),
  /** Optional: blank means "no mobile number". When given it is checked and normalised to 10 digits. */
  phone: optionalIndianMobileSchema,
  title: z.string().optional(),
  /** Required when adding an erection engineer who belongs to an approved vendor. */
  vendorId: z.string().optional(),
  /** Required (and only allowed) for a customer account. */
  customerId: z.string().optional(),
});

export const updateUserSchema = z.object({
  name: z.string().trim().min(1).optional(),
  email: emailField.optional(),
  roleKey: z.string().optional(),
  /** Blank / null is ignored (an existing number is never cleared by an empty box); a given number is validated. */
  phone: optionalIndianMobileSchema,
  title: z.string().optional(),
  /** undefined = keep, null = remove, string = set (validated against the destination role by the server). */
  vendorId: z.string().nullable().optional(),
  customerId: z.string().nullable().optional(),
});

export const notificationPreferenceSchema = z.object({
  channels: z.array(z.enum(["in_app", "email", "sms", "whatsapp", "telegram"])),
});

export const createCustomerSchema = z.object({
  name: z.string().min(1),
  address: z.string().optional(),
  contactName: z.string().min(1),
  // Phone is the customer's login credential (Order ID + phone -> OTP), so it is required and must be
  // a valid Indian mobile number; it is stored as 10 digits so login can match it.
  contactPhone: indianMobileSchema,
  contactEmail: emailField.optional(),
});

export const updateCustomerSchema = z.object({
  name: z.string().min(1).optional(),
  address: z.string().optional(),
  /** Which contact the contact* fields change. Omitted = the customer's primary (oldest) contact. */
  contactId: z.string().min(1).optional(),
  contactName: z.string().min(1).optional(),
  contactPhone: indianMobileSchema.optional(),
  contactEmail: emailField.optional(),
});

export const createProductSchema = z.object({
  name: z.string().min(1),
  model: z.string().min(1),
  ratingSpec: z.string().optional(),
  capacityKva: z.number().min(0, "Capacity cannot be negative").max(100000).optional(),
  warrantyMonths: z.number().int().optional(),
  shape: z.enum(["cylinder", "triangle", "rectangle"]).optional(),
  dimensions: z.string().optional(),
  weightKg: z.number().optional(),
  silencerType: z.union([z.literal(1), z.literal(2)]).optional(),
  /**
   * Item catalogue fields. Optional on purpose: the Orders "+ New product" form and the AI assistant create items without them. The New Item popup
   * requires Item Code, HSN/SAC and Unit for a NEW item. Item Code is stored trimmed and is unique ignoring case (checked by the API and by a database index).
   */
  itemCode: z.string().trim().min(1, "Enter the item code").max(60).optional(),
  description: z.string().trim().max(2000).optional(),
  hsnSacType: z.enum([HSN_SAC_TYPE.HSN, HSN_SAC_TYPE.SAC]).optional(),
  /** Free text for now - no number format is enforced until the company's coding requirements are confirmed. */
  hsnSacNo: z.string().trim().max(30).optional(),
  unitOfMeasure: z.enum([PRODUCT_UNIT.NOS, PRODUCT_UNIT.LTR, PRODUCT_UNIT.MTR, PRODUCT_UNIT.KG, PRODUCT_UNIT.SET]).optional(),
});

/** Editing an item: every field is optional, and an optional detail sent as null is cleared. */
export const updateProductSchema = createProductSchema.partial().extend({
  ratingSpec: z.string().nullable().optional(),
  capacityKva: z.number().min(0, "Capacity cannot be negative").max(100000).nullable().optional(),
  warrantyMonths: z.number().int().nullable().optional(),
  shape: z.enum(["cylinder", "triangle", "rectangle"]).nullable().optional(),
  dimensions: z.string().nullable().optional(),
  weightKg: z.number().nullable().optional(),
  silencerType: z.union([z.literal(1), z.literal(2)]).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  hsnSacNo: z.string().trim().max(30).nullable().optional(),
});

export const registerVendorSchema = z.object({
  name: z.string().min(1),
  contactName: z.string().min(1),
  // Email is the vendor contact's login once approved, so it must be unique + valid.
  contactEmail: emailField,
  /** Mandatory for new vendors: Indian mobile, stored as 10 digits (also used for the vendor's login user). */
  contactPhone: indianMobileSchema,
  address: z.string().optional(),
});

/** Optional: move this vendor's currently-assigned sites to another approved vendor before
 * archiving, so ongoing erection work doesn't stall. Omit to leave sites pointed at the
 * archived vendor (fine for work that's already finished). */
export const archiveVendorSchema = z.object({
  reassignSitesToVendorId: z.string().optional(),
});

/** Assign (or clear) the external vendor responsible for a site, and optionally its engineer. */
export const assignSiteVendorSchema = z.object({
  vendorId: z.string().nullable(),
  assignedEngineerId: z.string().nullable().optional(),
});

// ---------------------------------------------------------------------------
// Public complaint flow: RECD serial number + mobile number + OTP (no login)
// ---------------------------------------------------------------------------

export const publicOtpRequestSchema = z.object({
  serialNo: recdSerialSchema,
  phone: indianMobileSchema,
});

export const publicOtpVerifySchema = z.object({
  serialNo: recdSerialSchema,
  phone: indianMobileSchema,
  code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code"),
});

export const publicComplaintSchema = z.object({
  /** Single-use token returned by a successful OTP verification. */
  sessionToken: z.string().min(32).max(128),
  reporterName: z.string().trim().min(2, "Enter your name").max(80),
  reporterType: z.enum(["customer", "reseller", "re_reseller", "other"]),
  issueCategory: z.string().min(1),
  description: z.string().trim().min(10, "Describe the problem (at least 10 characters)").max(2000),
  /** Optional photo of the RECD/DG nameplate or the fault - image data URL, max ~6 MB. */
  attachmentUrl: z
    .string()
    .max(8_000_000)
    .regex(/^data:image\/(png|jpe?g|webp);base64,/, "Attach a PNG, JPG or WebP image")
    .optional(),
});

export const slaSettingsSchema = z
  .object({
    slaRegionalManagerHours: z.number().int().min(1).max(720),
    slaManagementHours: z.number().int().min(1).max(1440),
  })
  .refine((v) => v.slaManagementHours >= v.slaRegionalManagerHours, {
    message: "Management escalation must be at or after the Regional Manager escalation",
    path: ["slaManagementHours"],
  });
