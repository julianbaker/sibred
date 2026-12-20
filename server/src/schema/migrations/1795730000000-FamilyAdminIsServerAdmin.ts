import { Kysely, sql } from 'kysely';

/*
family fork (P174): a family Admin is the server admin and nobody else is. Lines the two up once; after this every
role change writes both in one transaction. Only when a family exists and still has an Admin, so a server is never
left without one. Accounts not yet in the family (startup joins them as Members) stop being admins too.
*/
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    UPDATE "user" u
    SET "isAdmin" = EXISTS (
      SELECT 1 FROM "family_member" m
      WHERE m."userId" = u."id" AND m."removedAt" IS NULL AND m."role" = 'admin'
    )
    WHERE EXISTS (
      SELECT 1 FROM "family_member" a
      JOIN "user" au ON au."id" = a."userId" AND au."deletedAt" IS NULL
      WHERE a."removedAt" IS NULL AND a."role" = 'admin'
    )
  `.execute(db);
}

// the earlier admin flags are not kept, so there is nothing to put back
export async function down(): Promise<void> {}
