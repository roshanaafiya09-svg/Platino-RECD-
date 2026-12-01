-- DG details per physical RECD unit (New Order form: every unit has its own RECD and DG details). Additive and nullable: no existing row is changed or
-- required to have a value. Older orders keep their single DG values on "Site" ("dgSerialNo" / "dgModel" / "dgMake"), which reports use when a unit has none.
ALTER TABLE "RecdUnit" ADD COLUMN "dgSerialNo" TEXT;
ALTER TABLE "RecdUnit" ADD COLUMN "dgModelNo" TEXT;
ALTER TABLE "RecdUnit" ADD COLUMN "dgMake" TEXT;
