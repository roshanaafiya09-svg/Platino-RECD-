"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SERVICE_REPORT_LIMITS } from "@recd/shared";
import { api } from "@/lib/apiClient";
import { apiErrorMessage } from "@/lib/apiError";

interface CustomerOption { id: string; name: string }
export interface DirectUnitOption {
  id: string;
  serialNo: string | null;
  model: string;
  site: { id: string; name: string | null; address: string | null; dgModel: string | null; dgCapacityKva: number | null } | null;
  /** The equipment details saved with this unit and its site (typed on the New Order form); null = not entered. */
  equipment: { recdUnit: string | null; recdModelNo: string | null; recdSerialNo: string | null; dgMake: string | null; dgModelNo: string | null; dgSerialNo: string | null };
  openTicket: { id: string; ticketNumber: string } | null;
  openDirectReport: { id: string; reportNumber: string } | null;
}

const today = () => new Date().toISOString().slice(0, 10);

/** How a unit reads in the list: the serial, or "Not recorded" when the unit has none yet. */
export const unitLabel = (u: Pick<DirectUnitOption, "serialNo" | "model">) => `${u.serialNo ?? "Not recorded"} - ${u.model}`;

/** The customer's units grouped by site, one entry per site, labelled by the site's address (the serials are added only when two sites read the same). */
export function groupBySite(units: DirectUnitOption[]): { siteId: string; label: string; units: DirectUnitOption[] }[] {
  const groups = new Map<string, { siteId: string; base: string; units: DirectUnitOption[] }>();
  for (const u of units) {
    if (!u.site) continue;
    const g = groups.get(u.site.id) ?? { siteId: u.site.id, base: u.site.address?.trim() || u.site.name?.trim() || "Address not recorded", units: [] };
    g.units.push(u);
    groups.set(u.site.id, g);
  }
  const list = [...groups.values()];
  return list.map((g) => ({
    siteId: g.siteId,
    units: g.units,
    label: list.filter((o) => o.base === g.base).length > 1 ? `${g.base} (${g.units.map((u) => u.serialNo ?? "no serial").join(", ")})` : g.base,
  }));
}

/**
 * "+ New Service Report": record a visit directly against a Customer and one of their RECD units (DG), without a ticket or AMC order.
 * The customer and the address (site) are chosen here, then the unit when the site has more than one. The server derives the customer, site and serial
 * from the unit again and refuses a mismatch, so this form cannot save an unrelated combination. The report is saved as a draft; it is submitted
 * for the customer's signature on the next screen, exactly like a ticket or AMC report.
 */
export default function DirectReportForm({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [customers, setCustomers] = useState<CustomerOption[] | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [units, setUnits] = useState<DirectUnitOption[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [form, setForm] = useState({ visitDate: today(), workPerformed: "", findings: "", resolution: "", partsUsed: "", remarks: "" });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ customers: CustomerOption[] }>("/service-reports/direct-options")
      .then((r) => setCustomers(r.customers))
      .catch((err) => {
        setCustomers([]);
        setLoadError(apiErrorMessage(err, "Could not load the customers."));
      });
  }, []);

  function chooseCustomer(id: string) {
    setCustomerId(id);
    setSiteId("");
    setUnitId("");
    setUnits(null);
    setError(null);
    if (!id) return;
    api<{ units: DirectUnitOption[] }>(`/service-reports/direct-options?customerId=${encodeURIComponent(id)}`)
      .then((r) => setUnits(r.units))
      .catch((err) => {
        setUnits([]);
        setLoadError(apiErrorMessage(err, "Could not load the RECD units."));
      });
  }

  // Customer -> Address -> unit. Every unit belongs to exactly one site, so the addresses offered are the customer's own sites (one entry per site) and the
  // equipment shown is that of the unit at the chosen site. A site with a single unit selects it; a site with several units asks which one - it never guesses.
  const siteGroups = groupBySite(units ?? []);
  const siteUnits = (units ?? []).filter((u) => u.site?.id === siteId);
  function chooseSite(id: string) {
    setSiteId(id);
    setError(null);
    const here = (units ?? []).filter((u) => u.site?.id === id);
    setUnitId(here.length === 1 ? here[0].id : "");
  }

  const unit = units?.find((u) => u.id === unitId && u.site?.id === siteId) ?? null;
  const blocked = !!unit?.openDirectReport;
  const missing = !customerId || !unitId || !form.visitDate;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (missing || blocked) return;
    setSaving(true);
    setError(null);
    try {
      // Only the unit (and the customer as a cross-check) is sent: the site and serial are derived by the server.
      const created = await api<{ id: string }>("/service-reports", { method: "POST", body: JSON.stringify({ customerId, unitId, ...form }) });
      router.push(`/service-reports/${created.id}`);
    } catch (err) {
      setError(apiErrorMessage(err, "Could not start the report."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 space-y-5" data-testid="direct-report-form">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">New service report</h2>
          <p className="text-[11px] text-gray-500">Choose the customer and one DG (RECD unit). The data is filled in from the unit. The report is saved as a draft, then submitted for the customer&apos;s signature.</p>
        </div>
        <button type="button" onClick={onClose} className="text-xs font-medium text-gray-500 hover:underline">Cancel</button>
      </div>

      {loadError && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{loadError}</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Customer</label>
          <select required className="field w-full h-10" value={customerId} onChange={(e) => chooseCustomer(e.target.value)} data-testid="direct-customer-select" aria-label="Customer">
            <option value="">{customers === null ? "Loading customers…" : "Choose a customer…"}</option>
            {(customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {customers && customers.length === 0 && !loadError && <p className="mt-1 text-[11px] text-amber-600">There is no customer with an active RECD unit that you may report on.</p>}
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">Address</label>
          <select required disabled={!customerId} className="field w-full h-10" value={siteId} onChange={(e) => chooseSite(e.target.value)} data-testid="direct-address-select" aria-label="Address">
            <option value="">{!customerId ? "Select / Enter Address" : units === null ? "Loading addresses…" : "Select / Enter Address"}</option>
            {siteGroups.map((g) => <option key={g.siteId} value={g.siteId}>{g.label}</option>)}
          </select>
          {customerId && units && units.length === 0 && <p className="mt-1 text-[11px] text-amber-600">This customer has no active RECD unit at a site you may report on.</p>}
        </div>
      </div>

      {/* A site with several units: say which one (never guessed). */}
      {siteId && siteUnits.length > 1 && (
        <div>
          <label className="block text-xs font-medium text-gray-500 mb-1">DG / RECD unit</label>
          <select required className="field w-full h-10" value={unitId} onChange={(e) => setUnitId(e.target.value)} data-testid="direct-unit-select" aria-label="DG / RECD unit">
            <option value="">Choose a unit at this address…</option>
            {siteUnits.map((u) => <option key={u.id} value={u.id}>{unitLabel(u)}</option>)}
          </select>
        </div>
      )}

      {/* The six equipment details of the SELECTED site / unit, read-only (they come from the saved order; staff do not retype them). Empty ones keep the placeholder wording. */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 xl:grid-cols-6" role="group" aria-label="Equipment details" data-testid="direct-equipment">
        {([
          ["RECD Unit", unit?.equipment.recdUnit, "Select RECD Unit", "recd-unit"],
          ["RECD Model No", unit?.equipment.recdModelNo, "Enter RECD Model No", "recd-model"],
          ["RECD Serial No", unit?.equipment.recdSerialNo, "Enter RECD Serial No", "recd-serial"],
          ["DG Make", unit?.equipment.dgMake, "Select DG Make", "dg-make"],
          ["DG Serial No", unit?.equipment.dgSerialNo, "Enter DG Serial No", "dg-serial"],
          ["DG Model No", unit?.equipment.dgModelNo, "Enter DG Model No", "dg-model"],
        ] as const).map(([label, value, placeholder, id]) => (
          <div key={id} className="min-w-0">
            <label className="block truncate text-xs font-medium text-gray-500 mb-1">{label}</label>
            <div role="textbox" aria-readonly="true" aria-label={label} className="field w-full h-10 flex items-center bg-gray-50 overflow-hidden" title={value || undefined} data-testid={`direct-eq-${id}`}>
              {value ? <span className="min-w-0 truncate text-gray-800">{value}</span> : <span className="min-w-0 truncate text-gray-400">{placeholder}</span>}
            </div>
          </div>
        ))}
      </div>

      {unit?.openTicket && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="direct-open-ticket-hint">
          An open service ticket already exists for this DG. You may create the Service Report from that ticket instead.{" "}
          <Link href={`/service-reports?complaintId=${unit.openTicket.id}`} className="font-medium underline">Open {unit.openTicket.ticketNumber}</Link>
        </p>
      )}
      {unit?.openDirectReport && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" data-testid="direct-open-report-block">
          Report {unit.openDirectReport.reportNumber} for this DG is still in progress. Finish it first.{" "}
          <Link href={`/service-reports/${unit.openDirectReport.id}`} className="font-medium underline">Open it</Link>
        </p>
      )}

      <div>
        <label className="block text-xs font-medium text-gray-500 mb-1">Service visit date</label>
        <input type="date" required max={today()} className="field h-10 w-full sm:w-48" value={form.visitDate} onChange={(e) => setForm({ ...form, visitDate: e.target.value })} />
      </div>
      {([
        ["workPerformed", "Work performed"],
        ["findings", "Findings / observations"],
        ["resolution", "Resolution / outcome"],
      ] as const).map(([key, label]) => (
        <div key={key}>
          <label className="block text-xs font-medium text-gray-500 mb-1">{label}</label>
          <textarea rows={3} maxLength={SERVICE_REPORT_LIMITS.TEXT_MAX} className="field w-full" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
        </div>
      ))}
      <div>
        <label className="block text-xs font-medium text-gray-500 mb-1">Parts used (optional)</label>
        <input className="field w-full" maxLength={SERVICE_REPORT_LIMITS.TEXT_MAX} value={form.partsUsed} onChange={(e) => setForm({ ...form, partsUsed: e.target.value })} />
      </div>
      <div>
        <label className="block text-xs font-medium text-gray-500 mb-1">Remarks (optional)</label>
        <textarea rows={2} maxLength={SERVICE_REPORT_LIMITS.TEXT_MAX} className="field w-full" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600" data-testid="direct-report-error">{error}</p>}
      <p className="text-[11px] text-gray-400">Saved as a draft first. You can review it and submit it for the customer&apos;s signature on the next screen.</p>
      <button type="submit" disabled={saving || missing || blocked} className="btn-primary px-4 py-2 text-sm disabled:opacity-50" data-testid="direct-report-save">
        {saving ? "Saving…" : "Save draft"}
      </button>
    </form>
  );
}
