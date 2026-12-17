-- KVA of ONE physical RECD unit, typed in the equipment table of the order form. Additive and nullable: no existing row is changed;
-- a unit without a value keeps showing its item's catalogue capacity.
ALTER TABLE "RecdUnit" ADD COLUMN "kva" DECIMAL(10,2);
