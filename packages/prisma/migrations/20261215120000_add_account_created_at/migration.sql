-- Edited by hand (#177). Prisma would add the column with its default in one statement, and
-- PostgreSQL would then give every existing row the migration time. Adding the column first keeps
-- existing rows NULL ("Date unknown"); the default added after it applies to new rows only.

-- AlterTable
ALTER TABLE "public"."Account" ADD COLUMN "createdAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "public"."Account" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
