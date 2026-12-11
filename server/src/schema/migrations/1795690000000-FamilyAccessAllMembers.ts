import { Kysely, sql } from 'kysely';

// family fork (P172): every current member reads every photo uploaded by anyone in the family, and a published
// album is readable by every member, through the family rule instead of rows. So the sharing the family wrote to
// fake that is taken back: the partner rows it created (family_partner_grant records which) and the Viewer album
// rows it created (family_album_grant records which). Rows the users made themselves were never recorded and stay.
// Editor rows on published albums are real per-album grants and stay. Then the two record tables are dropped.
export async function up(db: Kysely<any>): Promise<void> {
  // a row that existed but was not shown in the timeline goes back to that
  await sql`
    UPDATE "partner" p SET "inTimeline" = false
    FROM "family_partner_grant" g
    WHERE g."previousInTimeline" = false AND p."sharedById" = g."sharedById" AND p."sharedWithId" = g."sharedWithId"
  `.execute(db);
  // a row the family created is deleted
  await sql`
    DELETE FROM "partner" p
    USING "family_partner_grant" g
    WHERE g."previousInTimeline" IS NULL AND p."sharedById" = g."sharedById" AND p."sharedWithId" = g."sharedWithId"
  `.execute(db);
  // a Viewer row the family created is deleted; one promoted to Editor since (the owner's choice) stays
  await sql`
    DELETE FROM "album_user" au
    USING "family_album_grant" g
    WHERE g."previousRole" IS NULL AND au."albumId" = g."albumId" AND au."userId" = g."userId"
      AND au."role" = 'viewer'
  `.execute(db);
  // Viewer rows written before the grant table existed (ensureAlbumUsers, 2026-11-23) were never recorded, and an
  // album made readable to the family needs no Viewer rows now: delete the Viewer rows between members of one
  // family. Editor rows (real per-album grants, and the old everyone-is-editor ones) are left alone.
  await sql`
    DELETE FROM "album_user" au
    USING "album_user" o, "family_member" owner, "family_member" member
    WHERE au."role" = 'viewer' AND o."albumId" = au."albumId" AND o."role" = 'owner'
      AND owner."userId" = o."userId" AND member."userId" = au."userId" AND member."familyId" = owner."familyId"
  `.execute(db);
  await sql`DROP TABLE "family_album_grant";`.execute(db);
  await sql`DROP TABLE "family_partner_grant";`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  // For rollback only: this recreates the two dropped tables, empty. The partner and Viewer rows the up()
  // deleted are not rebuilt, and the family's access rule keeps working without them.
  await sql`CREATE TABLE "family_partner_grant" (
  "sharedById" uuid NOT NULL,
  "sharedWithId" uuid NOT NULL,
  "previousInTimeline" boolean,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_partner_grant_sharedById_fkey" FOREIGN KEY ("sharedById") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_partner_grant_sharedWithId_fkey" FOREIGN KEY ("sharedWithId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_partner_grant_pkey" PRIMARY KEY ("sharedById", "sharedWithId")
);`.execute(db);
  await sql`CREATE INDEX "family_partner_grant_sharedWithId_idx" ON "family_partner_grant" ("sharedWithId");`.execute(db);
  await sql`CREATE INDEX "family_partner_grant_sharedById_idx" ON "family_partner_grant" ("sharedById");`.execute(db);
  await sql`CREATE TABLE "family_album_grant" (
  "albumId" uuid NOT NULL,
  "userId" uuid NOT NULL,
  "previousRole" character varying,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_album_grant_albumId_fkey" FOREIGN KEY ("albumId") REFERENCES "album" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_album_grant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "family_album_grant_pkey" PRIMARY KEY ("albumId", "userId")
);`.execute(db);
  await sql`CREATE INDEX "family_album_grant_userId_idx" ON "family_album_grant" ("userId");`.execute(db);
  await sql`CREATE INDEX "family_album_grant_albumId_idx" ON "family_album_grant" ("albumId");`.execute(db);
}
