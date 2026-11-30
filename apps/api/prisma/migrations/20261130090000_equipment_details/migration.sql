-- Equipment details typed on the New Order form. Additive and nullable: no existing row is changed or required to have a value.
-- RECD Serial No already lives in "RecdUnit"."serialNo"; DG Model No already lives in "Site"."dgModel".
ALTER TABLE "RecdUnit" ADD COLUMN "recdModelNo" TEXT;
ALTER TABLE "RecdUnit" ADD COLUMN "recdUnitName" TEXT;
ALTER TABLE "Site" ADD COLUMN "dgMake" TEXT;
ALTER TABLE "Site" ADD COLUMN "dgSerialNo" TEXT;
