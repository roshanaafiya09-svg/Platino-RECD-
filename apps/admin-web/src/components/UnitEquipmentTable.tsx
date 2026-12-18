import { itemKva, type UnitRow } from "@/lib/orderItems";

const COLS = [
  ["kva", "KVA", "KVA", "kva"],
  ["serial", "RECD Serial No.", "Serial number", "serial"],
  ["model", "RECD Model No.", "RECD model no", "model"],
  ["dgMake", "DG Make", "DG make", "dg-make"],
  ["dgSerial", "DG Serial No.", "DG serial no", "dg-serial"],
  ["dgModel", "DG Model No.", "DG model no", "dg-model"],
] as const;

/**
 * The equipment details of ONE order item: one line per physical unit. New Order and Edit Order both render this, so their columns, boxes and limits
 * cannot drift apart. Every box is optional, KVA included: it is saved on the unit, and while it is empty the item's catalogue capacity (if any) is shown as the hint.
 */
export function UnitEquipmentTable({ itemIndex, product, units, onChange }: {
  itemIndex: number;
  product: { name: string; model: string; capacityKva?: string | number | null; itemCode?: string | null } | undefined;
  units: UnitRow[];
  onChange: (unitIndex: number, patch: Partial<UnitRow>) => void;
}) {
  const ri = itemIndex;
  const capacity = Number(itemKva(product));
  return (
    <div className="rounded-lg border border-gray-200 p-3 space-y-2" data-testid={`order-item-section-${ri}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-600" data-testid={`order-item-heading-${ri}`}>
        Item {ri + 1}
        <span className="ml-2 font-normal normal-case tracking-normal text-gray-500">{units.length} unit{units.length === 1 ? "" : "s"}{product ? ` · ${product.name} (${product.model})` : ""}</span>
      </p>
      {/* Wide table scrolls sideways inside the card on narrow screens instead of breaking the page layout. */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1000px] border-collapse text-xs" data-testid={`order-unit-table-${ri}`}>
          <thead>
            <tr className="bg-gray-50 text-left text-gray-500">
              {COLS.map(([field, label]) => <th key={label} className={`border border-gray-200 px-2 py-2 font-medium ${field === "kva" ? "w-24" : ""}`}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {units.map((u, ui) => (
              <tr key={ui} data-testid={`order-unit-row-${ri}-${ui}`}>
                {COLS.map(([field, label, placeholder, testId]) => (
                  <td key={field} className="border border-gray-200 p-1">
                    <input
                      type="text"
                      maxLength={field === "serial" ? 40 : 120}
                      inputMode={field === "kva" ? "decimal" : undefined}
                      placeholder={field === "kva" && capacity > 0 ? String(capacity) : placeholder}
                      aria-label={`Item ${ri + 1} unit ${ui + 1} ${label}`}
                      className={`field w-full min-w-0 ${field === "serial" || field === "dgSerial" ? "font-mono" : ""}`}
                      value={u[field]}
                      onChange={(e) => onChange(ui, { [field]: e.target.value })}
                      data-testid={`order-unit-${ri}-${ui}-${testId}`}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
