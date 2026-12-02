/**
 * The ONE DG model shown for a RECD unit on the unit screens: the unit's own DG Model No when it has one, otherwise its site's single DG model (older
 * orders, or a unit left empty), otherwise nothing. Same rule as `effectiveDgModel` in apps/api/src/lib/reportEquipment.ts (reports and PDF), so a unit shows
 * the same DG model everywhere. Never returns a made-up value: no unit value and no site value gives null.
 */
export function unitDgModel(
  unit: { dgModelNo?: string | null } | null | undefined,
  site: { dgModel?: string | null } | null | undefined,
): string | null {
  const own = unit?.dgModelNo?.trim();
  if (own) return own;
  const fallback = site?.dgModel?.trim();
  return fallback || null;
}
