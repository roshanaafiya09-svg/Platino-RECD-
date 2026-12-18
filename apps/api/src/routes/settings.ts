import { Router } from "express";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate, requirePermission, type AuthenticatedRequest } from "../middleware/auth";
import { PERMISSION_KEY, amcSettingsSchema, reminderPolicySchema, slaSettingsSchema, warrantySettingsSchema } from "@recd/shared";

export const settingsRouter = Router();

// GET /settings - Authenticated users can retrieve settings
/** What a caller may read: staff get the row (the assistant's custom instructions only with manage_settings); a customer or vendor login only gets branding, contact details and which roles see the assistant - never internal SLA / reminder policies or instructions. */
export function settingsViewFor(settings: Record<string, unknown>, who: { customerId?: string | null; vendorId?: string | null; permissions: Set<string> }) {
  const { agentCustomInstructions, ...rest } = settings;
  const withInstructions = who.permissions.has(PERMISSION_KEY.MANAGE_SETTINGS) ? settings : rest;
  if (!who.customerId && !who.vendorId) return withInstructions;
  const PUBLIC_FIELDS = ["id", "logoDataUrl", "themeKey", "customColors", "legalName", "address", "city", "pinCode", "email", "website", "phone", "documentFooterNote", "agentVisibleRoleKeys"];
  return Object.fromEntries(PUBLIC_FIELDS.filter((k) => k in rest).map((k) => [k, rest[k]]));
}

settingsRouter.get("/", authenticate, async (req: AuthenticatedRequest, res) => {
  try {
    const settings = await prisma.companySettings.findUnique({
      where: { id: "singleton" },
    });
    if (!settings) {
      return res.json({
        themeKey: "emerald",
        logoDataUrl: null,
        customColors: null,
      });
    }
    res.json(settingsViewFor(settings as unknown as Record<string, unknown>, req.auth!));
  } catch {
    res.status(500).json({ error: "Failed to fetch settings" });
  }
});

// PUT /settings/sla - ticket SLA windows (hours). Separate from the company-details PUT so the
// two forms on the Settings page cannot overwrite each other.
settingsRouter.put("/sla", authenticate, requirePermission(PERMISSION_KEY.MANAGE_SETTINGS), async (req, res) => {
  const parsed = slaSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const settings = await prisma.companySettings.upsert({
    where: { id: "singleton" },
    update: parsed.data,
    create: { id: "singleton", ...parsed.data },
  });
  res.json({ slaRegionalManagerHours: settings.slaRegionalManagerHours, slaManagementHours: settings.slaManagementHours });
});

// PUT /settings/reminders - reminder policy (Requirement 6). Both values null = reminders and their escalation are OFF.
settingsRouter.put("/reminders", authenticate, requirePermission(PERMISSION_KEY.MANAGE_SETTINGS), async (req, res) => {
  const parsed = reminderPolicySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  if (parsed.data.reminderLeadDays == null && parsed.data.reminderEscalationHours != null) {
    return res.status(400).json({ error: "Escalation needs reminders switched on: set the lead time first." });
  }
  const settings = await prisma.companySettings.upsert({
    where: { id: "singleton" },
    update: parsed.data,
    create: { id: "singleton", ...parsed.data },
  });
  res.json({ reminderLeadDays: settings.reminderLeadDays, reminderEscalationHours: settings.reminderEscalationHours });
});

// PUT /settings/amc - AMC default duration and expiry-reminder timing (Requirement 7). null = the compatible default.
settingsRouter.put("/amc", authenticate, requirePermission(PERMISSION_KEY.MANAGE_SETTINGS), async (req, res) => {
  const parsed = amcSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const settings = await prisma.companySettings.upsert({
    where: { id: "singleton" },
    update: parsed.data,
    create: { id: "singleton", ...parsed.data },
  });
  res.json({ amcDefaultDurationMonths: settings.amcDefaultDurationMonths, amcReminderLeadDays: settings.amcReminderLeadDays, amcReminderRepeatDays: settings.amcReminderRepeatDays });
});

// PUT /settings/warranty - warranty reminder timing (Requirement 8), separate from the AMC settings. null = default (30 days, every 3 days).
settingsRouter.put("/warranty", authenticate, requirePermission(PERMISSION_KEY.MANAGE_SETTINGS), async (req, res) => {
  const parsed = warrantySettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const settings = await prisma.companySettings.upsert({
    where: { id: "singleton" },
    update: parsed.data,
    create: { id: "singleton", ...parsed.data },
  });
  res.json({ warrantyReminderLeadDays: settings.warrantyReminderLeadDays, warrantyReminderRepeatDays: settings.warrantyReminderRepeatDays });
});


const THEME_KEYS = ["slate", "industrial-blue", "gunmetal", "emerald", "terracotta", "royal", "custom"] as const;
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
/** Company details form (PUT /settings). Every field is optional - the theme picker sends only the theme, the details form the rest - but a field that IS sent must have the right type and shape. */
const companyDetailsSchema = z.object({
  logoDataUrl: z.string().max(3_000_000).regex(/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/, "The logo must be an image").nullable().optional(),
  themeKey: z.enum(THEME_KEYS).optional(),
  customColors: z.record(z.string(), z.string().max(40)).nullable().optional(),
  legalName: optionalText(200),
  address: optionalText(500),
  city: optionalText(100),
  pinCode: optionalText(20),
  email: z.union([z.literal(""), z.string().trim().max(200).email("Enter a valid e-mail address")]).nullable().optional(),
  // Only http(s) links: a stored javascript: address could become a clickable link on a document.
  website: z.union([z.literal(""), z.string().trim().max(300).regex(/^https?:\/\/\S+$/i, "The website must start with http:// or https://")]).nullable().optional(),
  phone: optionalText(40),
  documentFooterNote: optionalText(1000),
  agentVisibleRoleKeys: z.array(z.string().max(60)).max(50).optional(),
  agentCustomInstructions: optionalText(5000),
});

// PUT /settings - Gated with MANAGE_SETTINGS
settingsRouter.put("/", authenticate, requirePermission(PERMISSION_KEY.MANAGE_SETTINGS), async (req: AuthenticatedRequest, res) => {
  const parsed = companyDetailsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const {
    logoDataUrl,
    themeKey,
    customColors,
    legalName,
    address,
    city,
    pinCode,
    email,
    website,
    phone,
    documentFooterNote,
    agentVisibleRoleKeys,
    agentCustomInstructions,
  } = parsed.data;

  // Shared by both the update and create branches of the upsert - keeping one object means a
  // new settings field can't silently be applied on update but dropped on first-ever create.
  const fields = {
    logoDataUrl,
    themeKey,
    // null clears the saved custom colours (a JSON column needs the explicit database-null marker).
    customColors: customColors === null ? Prisma.DbNull : customColors,
    legalName,
    address,
    city,
    pinCode,
    email,
    website,
    phone,
    documentFooterNote,
    agentVisibleRoleKeys,
    agentCustomInstructions,
  };

  try {
    const settings = await prisma.companySettings.upsert({
      where: { id: "singleton" },
      update: fields,
      create: { id: "singleton", ...fields },
    });
    res.json(settings);
  } catch {
    res.status(500).json({ error: "Failed to update settings" });
  }
});
