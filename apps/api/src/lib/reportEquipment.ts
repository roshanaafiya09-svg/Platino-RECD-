/**
 * The six equipment details shown on a saved Service Report (detail page and PDF): KVA / RECD Model No / RECD Serial No and DG Make / Model No / Serial No.
 * They are read from the report's selected unit (its RECD details and its own DG details) - the values typed on the New Order form - and are never copied onto
 * the report. A unit without DG details of its own (an order made before DG details were per unit) falls back to its site's single DG values.
 *
 * Returns null when none of the values that feature added exists (every older report and unit), so older reports render exactly as before.
 */
export interface ReportEquipment {
  kva: string | null;
  recdModelNo: string | null;
  recdSerialNo: string | null;
  dgMake: string | null;
  dgModelNo: string | null;
  dgSerialNo: string | null;
}

type Capacity = { toString(): string } | number | null;

interface KvaSource {
  unit: { kva?: Capacity; product?: { capacityKva?: Capacity } | null; lineItem?: { capacityKva: Capacity } | null; order?: { capacityKva: Capacity } | null } | null;
  site: { dgCapacityKva?: Capacity } | null;
}

/** A unit's saved kVA: the KVA entered for the unit itself, else its item's capacity, else the capacity recorded on its order row, else the site's DG capacity; null = none saved. */
export function unitKva({ unit, site }: KvaSource): number | null {
  const row = unit?.lineItem ? unit.lineItem.capacityKva : unit?.order?.capacityKva;
  return [unit?.kva, unit?.product?.capacityKva, row, site?.dgCapacityKva].map((v) => Number(v ?? 0)).find((n) => n > 0) ?? null;
}

interface EquipmentSource {
  /** The serial printed on the report (the one recorded when it was written, else the unit's). */
  serialNo: string | null;
  unit: (NonNullable<KvaSource["unit"]> & { recdModelNo: string | null; recdUnitName: string | null; dgSerialNo?: string | null; dgModelNo?: string | null; dgMake?: string | null }) | null;
  site: { dgMake: string | null; dgSerialNo: string | null; dgModel: string | null; dgCapacityKva?: Capacity } | null;
}

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

/**
 * The ONE DG model a report shows for its selected unit: the unit's own DG Model No when it has one, otherwise the site's single DG model (older orders, or a
 * unit left empty), otherwise nothing. Every place that prints a DG model on a report (the "DG" row and the equipment block, on screen and in the PDF) uses
 * this, so two different DG models can never appear for the same unit in the same report.
 */
export function effectiveDgModel(unit: { dgModelNo?: string | null } | null | undefined, site: { dgModel: string | null } | null | undefined): string | null {
  return clean(unit?.dgModelNo) ?? clean(site?.dgModel);
}

export function reportEquipment(src: EquipmentSource): ReportEquipment | null {
  const eq: ReportEquipment = {
    kva: unitKva(src)?.toLocaleString("en-IN") ?? null,
    recdModelNo: clean(src.unit?.recdModelNo),
    recdSerialNo: clean(src.serialNo),
    dgMake: clean(src.unit?.dgMake) ?? clean(src.site?.dgMake),
    dgModelNo: effectiveDgModel(src.unit, src.site),
    dgSerialNo: clean(src.unit?.dgSerialNo) ?? clean(src.site?.dgSerialNo),
  };
  // Only the values added with the New Order equipment fields (including the unit's OWN KVA - not the catalogue capacity) decide whether the block exists; the serial and DG model were always on the report.
  const hasNewValue = Number(src.unit?.kva ?? 0) > 0 || clean(src.unit?.recdUnitName) || eq.recdModelNo || clean(src.unit?.dgMake) || clean(src.unit?.dgModelNo) || clean(src.unit?.dgSerialNo) || clean(src.site?.dgMake) || clean(src.site?.dgSerialNo);
  return hasNewValue ? eq : null;
}
