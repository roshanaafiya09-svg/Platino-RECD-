/**
 * The six equipment details shown on a saved Service Report (detail page and PDF): RECD Unit / Model No / Serial No and DG Make / Model No / Serial No.
 * They are read from the report's selected unit (RECD) and its site (DG) - the values typed on the New Order form - and are never copied onto the report.
 *
 * Returns null when none of the values that feature added exists (every older report and unit), so older reports render exactly as before.
 */
export interface ReportEquipment {
  recdUnit: string | null;
  recdModelNo: string | null;
  recdSerialNo: string | null;
  dgMake: string | null;
  dgModelNo: string | null;
  dgSerialNo: string | null;
}

interface EquipmentSource {
  /** The serial printed on the report (the one recorded when it was written, else the unit's). */
  serialNo: string | null;
  unit: { recdModelNo: string | null; recdUnitName: string | null } | null;
  site: { dgMake: string | null; dgSerialNo: string | null; dgModel: string | null } | null;
}

const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

export function reportEquipment(src: EquipmentSource): ReportEquipment | null {
  const eq: ReportEquipment = {
    recdUnit: clean(src.unit?.recdUnitName),
    recdModelNo: clean(src.unit?.recdModelNo),
    recdSerialNo: clean(src.serialNo),
    dgMake: clean(src.site?.dgMake),
    dgModelNo: clean(src.site?.dgModel),
    dgSerialNo: clean(src.site?.dgSerialNo),
  };
  // Only the values added with the New Order equipment fields decide whether the block exists; the serial and DG model were always on the report.
  return eq.recdUnit || eq.recdModelNo || eq.dgMake || eq.dgSerialNo ? eq : null;
}
