import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "@calcom/prisma";
import { afterAll, describe, expect, it } from "vitest";

// Every row this file writes carries this prefix. All of it is written inside a transaction that is
// rolled back, so the database the test runs against is left as it was.
const RUN = `it177-migration-${Date.now()}`;
const MIGRATION_SQL = readFileSync(
  join(__dirname, "migrations", "20261215120000_add_account_created_at", "migration.sql"),
  "utf8"
);

class Rollback extends Error {}

function migrationStatements(): string[] {
  // Comments go first: the migration's comment holds a ";", which is not a statement boundary.
  const withoutComments = MIGRATION_SQL.split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return withoutComments
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

describe("migration 20261215120000_add_account_created_at (#177)", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("keeps rows that existed before it NULL and dates rows created after it", async () => {
    let result: { before: Date | null; after: Date | null } | null = null;
    const startedAt = new Date(Date.now() - 60_000);

    // DDL is transactional in PostgreSQL. The transaction puts the table back in its state before the
    // migration, runs the migration file as written, checks the rows, and rolls everything back.
    await prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`ALTER TABLE "public"."Account" DROP COLUMN "createdAt"`);
          const user = await tx.user.create({
            data: { email: `${RUN}@example.com`, username: RUN },
            select: { id: true },
          });
          await tx.$executeRawUnsafe(
            `INSERT INTO "public"."Account" ("id", "userId", "type", "provider", "providerAccountId")
             VALUES ($1, $2, 'oauth', 'oidc-${RUN}', 'before')`,
            `${RUN}-before`,
            user.id
          );

          for (const statement of migrationStatements()) {
            await tx.$executeRawUnsafe(statement);
          }

          await tx.$executeRawUnsafe(
            `INSERT INTO "public"."Account" ("id", "userId", "type", "provider", "providerAccountId")
             VALUES ($1, $2, 'oauth', 'oidc-${RUN}', 'after')`,
            `${RUN}-after`,
            user.id
          );
          const rows = await tx.$queryRawUnsafe<{ id: string; createdAt: Date | null }[]>(
            `SELECT "id", "createdAt" FROM "public"."Account" WHERE "id" IN ($1, $2)`,
            `${RUN}-before`,
            `${RUN}-after`
          );
          result = {
            before: rows.find((row) => row.id === `${RUN}-before`)?.createdAt ?? null,
            after: rows.find((row) => row.id === `${RUN}-after`)?.createdAt ?? null,
          };
          throw new Rollback();
        },
        { timeout: 20_000 }
      )
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });

    expect(result).not.toBeNull();
    const { before, after } = result as unknown as { before: Date | null; after: Date | null };
    expect(before).toBeNull();
    expect(after).toBeInstanceOf(Date);
    expect((after as Date).getTime()).toBeGreaterThanOrEqual(startedAt.getTime());

    const leftOver = await prisma.account.count({ where: { provider: `oidc-${RUN}` } });
    expect(leftOver).toBe(0);
  });

  it("gives a row created through Prisma without a date the current time", async () => {
    const user = await prisma.user.create({
      data: { email: `${RUN}-p@example.com`, username: `${RUN}-p` },
      select: { id: true },
    });
    try {
      const startedAt = Date.now() - 60_000;
      const account = await prisma.account.create({
        data: { userId: user.id, type: "oauth", provider: `oidc-${RUN}`, providerAccountId: "prisma" },
        select: { createdAt: true },
      });
      expect(account.createdAt).toBeInstanceOf(Date);
      expect(account.createdAt?.getTime()).toBeGreaterThanOrEqual(startedAt);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
