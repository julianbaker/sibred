import { Kysely, sql } from 'kysely';

// family fork (P172): every current member reads every photo uploaded by anyone in the family, and a published
// album is readable by every member, through the family rule instead of rows. So the sharing the family wrote to
// fake that is taken back: all partner rows, and the Viewer album rows between members of one family (the rows the
// family recorded in family_album_grant and any older, unrecorded ones). Editor rows are real per-album grants and
// stay. Then the two record tables are dropped.
export async function up(db: Kysely<any>): Promise<void> {
  // partner sharing does not exist on a family server: every partner row goes, the ones the family wrote and
  // the ones users made themselves. The partner sync streams are gone with them.
  await sql`DELETE FROM "partner"`.execute(db);
  // an API key saved with a partner permission could not be saved again once those permissions are gone
  await sql`
    UPDATE "api_key"
    SET "permissions" = ARRAY(SELECT p FROM unnest("permissions") AS p WHERE p NOT LIKE 'partner.%')
    WHERE EXISTS (SELECT 1 FROM unnest("permissions") AS p WHERE p LIKE 'partner.%')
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
