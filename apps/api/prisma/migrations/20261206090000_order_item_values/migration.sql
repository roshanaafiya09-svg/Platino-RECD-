-- Value (Rs) of each item row of an order: the total for the whole row, not a price per unit. Additive and nullable: no existing row is changed or required
-- to have a value. "Order"."itemValue" belongs to the order's own (first) item row; "OrderLineItem"."value" to each additional row. "Order"."value" is
-- unchanged and stays the order's Total Base Value; orders made before this keep their recorded "value" with no per-item values.
ALTER TABLE "Order" ADD COLUMN "itemValue" DECIMAL(12,2);
ALTER TABLE "OrderLineItem" ADD COLUMN "value" DECIMAL(12,2);
