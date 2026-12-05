import { Kysely, sql } from 'kysely';

// family fork: public likes (family_asset_like): one row per person per photo; everyone in the family sees them
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "family_asset_like" (
  "userId" uuid NOT NULL,
  "assetId" uuid NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_asset_like_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_asset_like_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_asset_like_pkey" PRIMARY KEY ("userId", "assetId")
);`.execute(db);
  await sql`CREATE INDEX "family_asset_like_assetId_idx" ON "family_asset_like" ("assetId");`.execute(db);
  await sql`CREATE INDEX "family_asset_like_userId_idx" ON "family_asset_like" ("userId");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "family_asset_like";`.execute(db);
}
