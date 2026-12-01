-- DG / RECD capacity (kVA) per item row of an order. Additive and nullable: no existing row is changed or required to have a value.
-- "Order"."capacityKva" belongs to the order's own (first) item row; "OrderLineItem"."capacityKva" to each additional row.
ALTER TABLE "Order" ADD COLUMN "capacityKva" DECIMAL(10,2);
ALTER TABLE "OrderLineItem" ADD COLUMN "capacityKva" DECIMAL(10,2);
