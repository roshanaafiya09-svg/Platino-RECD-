-- Price per unit and GST % of each order item. Additive only: four NULLABLE columns with no default and no backfill, so no existing order or
-- line item is changed. GST amounts and net amounts are not stored; they are calculated from the item value and GST %.
ALTER TABLE "Order" ADD COLUMN "unitRate" DECIMAL(12,2);
ALTER TABLE "Order" ADD COLUMN "gstPercent" DECIMAL(5,2);
ALTER TABLE "OrderLineItem" ADD COLUMN "unitRate" DECIMAL(12,2);
ALTER TABLE "OrderLineItem" ADD COLUMN "gstPercent" DECIMAL(5,2);
