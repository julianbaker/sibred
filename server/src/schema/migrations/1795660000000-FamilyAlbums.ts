import { Kysely, sql } from 'kysely';

// family fork: albums are private until their owner publishes them to the family (family_album), and each
// photo records who added it (family_album_asset). Albums that exist now stay shared: published at their
// creation date by their owner, with the roles they have (everyone an editor, family viewers viewers).
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "family_album" (
  "albumId" uuid NOT NULL,
  "publishedAt" timestamp with time zone,
  "publishedBy" uuid,
  CONSTRAINT "family_album_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "album" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_album_publishedBy_fkey" FOREIGN KEY ("publishedBy") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "family_album_pkey" PRIMARY KEY ("albumId")
);`.execute(db);
  await sql`CREATE INDEX "family_album_publishedBy_idx" ON "family_album" ("publishedBy");`.execute(db);
  await sql`CREATE TABLE "family_album_asset" (
  "albumId" uuid NOT NULL,
  "assetId" uuid NOT NULL,
  "addedBy" uuid,
  CONSTRAINT "family_album_asset_albumId_assetId_fkey" FOREIGN KEY ("albumId", "assetId") REFERENCES "album_asset" ("albumId", "assetId") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_album_asset_addedBy_fkey" FOREIGN KEY ("addedBy") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "family_album_asset_pkey" PRIMARY KEY ("albumId", "assetId")
);`.execute(db);
  await sql`CREATE INDEX "family_album_asset_addedBy_idx" ON "family_album_asset" ("addedBy");`.execute(db);
  await sql`INSERT INTO "family_album" ("albumId", "publishedAt", "publishedBy")
SELECT a."id", a."createdAt", owner_row."userId"
FROM "album" a
JOIN "album_user" owner_row ON owner_row."albumId" = a."id" AND owner_row."role" = 'owner'
JOIN "family_member" m ON m."userId" = owner_row."userId"
WHERE a."deletedAt" IS NULL;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "family_album_asset";`.execute(db);
  await sql`DROP TABLE "family_album";`.execute(db);
}
