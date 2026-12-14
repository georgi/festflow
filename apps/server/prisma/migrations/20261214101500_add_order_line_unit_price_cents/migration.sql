-- AlterTable
ALTER TABLE "OrderLine" ADD COLUMN "unitPriceCents" INTEGER NOT NULL DEFAULT 0;

-- Backfill existing OrderLine rows with current MenuItem priceCents
UPDATE "OrderLine"
SET "unitPriceCents" = COALESCE(
    (SELECT "priceCents" FROM "MenuItem" WHERE "MenuItem"."id" = "OrderLine"."menuItemId"),
    0
);
