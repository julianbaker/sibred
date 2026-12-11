import { Kysely, sql } from 'kysely';

// family fork: removing a member locks their sign-in instead of deleting the row, so their photos keep their
// family access and Restore can bring them back with the role they had
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "family_member" ADD "removedAt" timestamp with time zone;`.execute(db);
  await sql`ALTER TABLE "family_member" ADD "removedById" uuid;`.execute(db);
  await sql`ALTER TABLE "family_member" ADD CONSTRAINT "family_member_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE SET NULL;`.execute(
    db,
  );
  await sql`CREATE INDEX "family_member_removedById_idx" ON "family_member" ("removedById");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  // Dropping the columns would turn every removed member back into a current one: their locked sign-in would open
  // again. Refuse instead; restore or delete those accounts first.
  const { rows } = await sql<{ count: string }>`SELECT count(*) AS "count" FROM "family_member" WHERE "removedAt" IS NOT NULL;`.execute(
    db,
  );
  if (Number(rows[0]?.count ?? 0) > 0) {
    throw new Error(
      'Cannot undo this migration: removed family members exist, and rolling back would let them sign in again. ' +
        'Restore them in Family settings (Removed), or delete their accounts, first.',
    );
  }
  await sql`DROP INDEX "family_member_removedById_idx";`.execute(db);
  await sql`ALTER TABLE "family_member" DROP CONSTRAINT "family_member_removedById_fkey";`.execute(db);
  await sql`ALTER TABLE "family_member" DROP COLUMN "removedById";`.execute(db);
  await sql`ALTER TABLE "family_member" DROP COLUMN "removedAt";`.execute(db);
}
