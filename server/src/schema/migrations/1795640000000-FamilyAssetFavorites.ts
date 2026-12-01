import { Kysely, sql } from 'kysely';

// family fork: personal favorites (family_asset_favorite): one row per person per photo, so anyone in the
// family can favorite any shared photo and nobody else sees it. Every favorite that exists today is carried
// over for the photo's owner, so nobody loses one.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "family_asset_favorite" (
  "userId" uuid NOT NULL,
  "assetId" uuid NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_asset_favorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_asset_favorite_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_asset_favorite_pkey" PRIMARY KEY ("userId", "assetId")
);`.execute(db);
  await sql`CREATE INDEX "family_asset_favorite_assetId_idx" ON "family_asset_favorite" ("assetId");`.execute(db);
  await sql`CREATE INDEX "family_asset_favorite_userId_idx" ON "family_asset_favorite" ("userId");`.execute(db);
  await sql`INSERT INTO "family_asset_favorite" ("userId", "assetId")
  SELECT "ownerId", "id" FROM "asset" WHERE "isFavorite" = true
  ON CONFLICT DO NOTHING;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  // the owner's own favorites go back onto the photo; other people's have nowhere to go in stock Immich
  await sql`UPDATE "asset" SET "isFavorite" = EXISTS (
  SELECT 1 FROM "family_asset_favorite" f WHERE f."assetId" = "asset"."id" AND f."userId" = "asset"."ownerId"
);`.execute(db);
  await sql`DROP TABLE "family_asset_favorite";`.execute(db);
}
