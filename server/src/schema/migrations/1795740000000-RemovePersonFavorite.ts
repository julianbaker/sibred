import { Kysely, sql } from 'kysely';

// family fork (P175, owner 2026-12-20): the stock person heart is removed; who had hearted whom goes with it
export async function up(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "family_person_favorite";`.execute(db);
}

// the table comes back empty: the hearts are not kept
export async function down(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "family_person_favorite" (
  "userId" uuid NOT NULL,
  "personGroupId" uuid NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_person_favorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_person_favorite_personGroupId_fkey" FOREIGN KEY ("personGroupId") REFERENCES "person_group" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_person_favorite_pkey" PRIMARY KEY ("userId", "personGroupId")
);`.execute(db);
  await sql`CREATE INDEX "family_person_favorite_personGroupId_idx" ON "family_person_favorite" ("personGroupId");`.execute(
    db,
  );
  await sql`CREATE INDEX "family_person_favorite_userId_idx" ON "family_person_favorite" ("userId");`.execute(db);
}
