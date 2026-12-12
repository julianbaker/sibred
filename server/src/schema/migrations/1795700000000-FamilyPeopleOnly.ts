import { Kysely, sql } from 'kysely';

// family fork (P172 step 2): `family_person` is the only person record. Every member used to hold a copy of each
// person (`person`, with its own name, hidden flag, favorite flag, cover face and picture file), and the family kept
// them in step. The copies go; what only they held moves to the family record:
//   1. the whole server is one face-recognition scope: every account and every person group in the family's
//      cluster group (the others, and the join requests between them, are removed)
//   2. every person group gets a family record (older ones were only copied over on startup)
//   3. each person's cover face and color move to the family record (the pictures are cut again, into one folder
//      for the family, by the server at startup: the old files sit in each member's own folder and would go with it)
//   4. each member's starred people move to `family_person_favorite`
//   5. duplicate people are folded into one, and every fold is written to `family_person_fold_report`
//   6. the copies, person sharing and the person sync audit tables are dropped; the picture files that nothing
//      points to any more are listed under the system metadata key below, and deleted by a job at startup (files
//      are never touched inside a migration)
// The database backup taken before the upgrade is the way back: `down` refuses.

const FILE_CLEANUP_KEY = 'family-person-file-cleanup';

/** A face the family may show: on a live photo in the Timeline or Archive of a member (Locked and hidden are private). */
const shareableFace = (face: string, group: string) => `EXISTS (
    SELECT 1 FROM "asset_face" sf
    JOIN "asset" sa ON sa."id" = sf."assetId"
    JOIN "family_member" sm ON sm."userId" = sa."ownerId"
    WHERE sf."id" = ${face} AND sf."personGroupId" = ${group}
      AND sf."deletedAt" IS NULL AND sf."isVisible" IS TRUE
      AND sa."deletedAt" IS NULL AND sa."visibility" IN ('timeline', 'archive')
      -- the kind rule (a copy of the server's isPetGroup: a pet's picture is a pet's face, a person's a person's)
      AND (sf."sourceType"::text = 'pet') = EXISTS (
        SELECT 1 FROM "family_person" kp
        WHERE kp."personGroupId" = sf."personGroupId"
          AND (kp."kind" = 'pet' OR (kp."kind" IS NULL
            AND EXISTS (SELECT 1 FROM "asset_face" kf WHERE kf."personGroupId" = kp."personGroupId"
              AND kf."deletedAt" IS NULL AND kf."sourceType"::text = 'pet')
            AND NOT EXISTS (SELECT 1 FROM "asset_face" kf WHERE kf."personGroupId" = kp."personGroupId"
              AND kf."deletedAt" IS NULL AND kf."sourceType"::text <> 'pet')))
      )
  )`;

export async function up(db: Kysely<any>): Promise<void> {
  const family = await sql<{ id: string; clusterGroupId: string }>`
    SELECT "id", "clusterGroupId" FROM "family" ORDER BY "createdAt", "id" LIMIT 1`.execute(db);
  const familyRow = family.rows[0];
  // The people become the family's, so there has to be a family to take them: set it up on the previous version first
  // (`immich-admin family-setup`, then `family-add-member`; see family/cutover.md). This refuses before anything is
  // changed. All pending migrations run in one transaction, so the refusal also undoes the family tables the same
  // start would have created, which is why the family has to exist before the upgrade, not after it fails. Any
  // person row counts (named or not: covers, colors, and stars are theirs too); a fresh server has none.
  const { rows: held } = await sql<{ count: string }>`SELECT count(*) AS "count" FROM "person"`.execute(db);
  if (!familyRow && Number(held[0]?.count ?? 0) > 0) {
    throw new Error(
      'This server has people but no family yet. Upgrade to the version before this one, set the family up there ' +
        '(immich-admin family-setup, then family-add-member for each existing account), then upgrade to this version. ' +
        'See family/cutover.md.',
    );
  }

  // --- new columns and tables
  await sql`ALTER TABLE "family_person" ADD "faceAssetId" uuid;`.execute(db);
  await sql`ALTER TABLE "family_person" ADD "thumbnailPath" character varying NOT NULL DEFAULT '';`.execute(db);
  await sql`ALTER TABLE "family_person" ADD "color" character varying;`.execute(db);
  await sql`ALTER TABLE "family_person" ADD CONSTRAINT "family_person_faceAssetId_fkey" FOREIGN KEY ("faceAssetId") REFERENCES "asset_face" ("id") ON UPDATE NO ACTION ON DELETE SET NULL;`.execute(
    db,
  );
  await sql`CREATE INDEX "family_person_faceAssetId_idx" ON "family_person" ("faceAssetId");`.execute(db);
  await sql`CREATE INDEX "idx_family_person_name_trigram" ON "family_person" USING gin (f_unaccent("name") gin_trgm_ops);`.execute(
    db,
  );
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_idx_family_person_name_trigram', '{"type":"index","name":"idx_family_person_name_trigram","sql":"CREATE INDEX \\"idx_family_person_name_trigram\\" ON \\"family_person\\" USING gin (f_unaccent(\\"name\\") gin_trgm_ops);"}'::jsonb);`.execute(
    db,
  );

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

  await sql`CREATE TABLE "family_person_fold_report" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "action" character varying NOT NULL,
  "keptPersonGroupId" uuid NOT NULL,
  "otherPersonGroupId" uuid NOT NULL,
  "name" character varying NOT NULL,
  "birthDate" character varying,
  "facesMoved" integer NOT NULL DEFAULT 0,
  "detail" text NOT NULL,
  "loggedAt" timestamp with time zone,
  CONSTRAINT "family_person_fold_report_pkey" PRIMARY KEY ("id")
);`.execute(db);

  // --- 1. one cluster scope: the family's own (else the oldest account's)
  await sql`CREATE TEMP TABLE "_scope" AS SELECT coalesce(
    (SELECT "clusterGroupId" FROM "family" ORDER BY "createdAt", "id" LIMIT 1),
    (SELECT "clusterGroupId" FROM "user" ORDER BY "createdAt", "id" LIMIT 1)) AS "id";`.execute(db);
  await sql`UPDATE "user" SET "clusterGroupId" = (SELECT "id" FROM "_scope")
    WHERE (SELECT "id" FROM "_scope") IS NOT NULL AND "clusterGroupId" <> (SELECT "id" FROM "_scope")`.execute(db);
  await sql`UPDATE "person_group" SET "clusterGroupId" = (SELECT "id" FROM "_scope")
    WHERE (SELECT "id" FROM "_scope") IS NOT NULL AND "clusterGroupId" <> (SELECT "id" FROM "_scope")`.execute(db);
  await sql`UPDATE "family" SET "clusterGroupId" = (SELECT "id" FROM "_scope")
    WHERE (SELECT "id" FROM "_scope") IS NOT NULL AND "clusterGroupId" <> (SELECT "id" FROM "_scope")`.execute(db);
  await sql`DELETE FROM "cluster_group" WHERE "id" <> (SELECT "id" FROM "_scope")`.execute(db);
  await sql`DROP TABLE "_scope"`.execute(db);

  if (familyRow) {
    // --- 2. a family record for every person group that has none (the best copy's name and birth date). The best
    // copy: one with a name, then the administrator's, then one with a birth date, then the lowest owner id (so the
    // pick never depends on row order). The groups whose name comes from the copies are remembered for the report.
    await sql`CREATE TEMP TABLE "_fp_named" AS
      SELECT pg."id" AS "personGroupId" FROM "person_group" pg
      WHERE NOT EXISTS (SELECT 1 FROM "family_person" fp WHERE fp."personGroupId" = pg."id")`.execute(db);
    await sql`
      INSERT INTO "family_person" ("personGroupId", "familyId", "name", "birthDate", "isHidden")
      SELECT DISTINCT ON (pg."id") pg."id", ${familyRow.id}::uuid, coalesce(p."name", ''),
        CASE WHEN p."birthDate" IS NOT NULL THEN to_char(p."birthDate", 'YYYY-MM-DD') END,
        coalesce(
          (SELECT bool_and(h."isHidden") FROM "person" h WHERE h."personGroupId" = pg."id"),
          false)
      FROM "person_group" pg
      LEFT JOIN "person" p ON p."personGroupId" = pg."id"
      LEFT JOIN "family_member" m ON m."userId" = p."ownerId"
      WHERE NOT EXISTS (SELECT 1 FROM "family_person" fp WHERE fp."personGroupId" = pg."id")
      ORDER BY pg."id", p."name" = '', coalesce(m."role" = 'admin', false) DESC, p."birthDate" IS NULL, p."ownerId"
      ON CONFLICT ("personGroupId") DO NOTHING`.execute(db);

    // A record that already exists (a stock server being switched: the family was set up after the first start
    // stopped here, and every person got an empty record then) takes the best copy's name, birth date and hidden
    // flag, so nothing the accounts set before the switch is lost. Only a record nothing has edited yet is touched:
    // every edit stamps `updatedById`, so a name a member cleared on purpose stays empty, and so does anything
    // that carries a detail, a link to an account, a color, or a relation.
    const untouched = sql`
      fp."familyId" = ${familyRow.id}::uuid AND fp."updatedById" IS NULL AND fp."bio" IS NULL
      AND fp."linkedUserId" IS NULL AND fp."kind" IS NULL AND fp."deathDate" IS NULL AND fp."gender" IS NULL
      AND fp."color" IS NULL AND NOT EXISTS (SELECT 1 FROM "family_relation" r
        WHERE r."personGroupId" = fp."personGroupId" OR r."relatedPersonGroupId" = fp."personGroupId")`;
    await sql`
      WITH filled AS (
        UPDATE "family_person" fp SET "name" = best."name"
        FROM (
          SELECT DISTINCT ON (p."personGroupId") p."personGroupId", p."name"
          FROM "person" p
          LEFT JOIN "family_member" m ON m."userId" = p."ownerId"
          WHERE p."name" <> ''
          ORDER BY p."personGroupId", coalesce(m."role" = 'admin', false) DESC, p."birthDate" IS NULL, p."ownerId"
        ) best
        WHERE fp."personGroupId" = best."personGroupId" AND fp."name" = '' AND ${untouched}
        RETURNING fp."personGroupId"
      )
      INSERT INTO "_fp_named" SELECT "personGroupId" FROM filled`.execute(db);
    // the birth date in its own pass: from the best copy that has one, whichever copy's name won, and never over a
    // date the record already has
    await sql`
      UPDATE "family_person" fp SET "birthDate" = best."birthDate"
      FROM (
        SELECT DISTINCT ON (p."personGroupId") p."personGroupId", to_char(p."birthDate", 'YYYY-MM-DD') AS "birthDate"
        FROM "person" p
        LEFT JOIN "family_member" m ON m."userId" = p."ownerId"
        WHERE p."birthDate" IS NOT NULL
        ORDER BY p."personGroupId", coalesce(m."role" = 'admin', false) DESC, p."ownerId"
      ) best
      WHERE fp."personGroupId" = best."personGroupId" AND fp."birthDate" IS NULL AND ${untouched}`.execute(db);
    await sql`
      UPDATE "family_person" fp SET "isHidden" = true
      WHERE NOT fp."isHidden" AND ${untouched}
        AND coalesce((SELECT bool_and(h."isHidden") FROM "person" h WHERE h."personGroupId" = fp."personGroupId"), false)`.execute(
      db,
    );
    // copies that disagree on the name: the pick above stands, and the owner can look at each one in the report
    await sql`INSERT INTO "family_person_fold_report"
        ("action", "keptPersonGroupId", "otherPersonGroupId", "name", "birthDate", "facesMoved", "detail")
      SELECT 'name conflict', fp."personGroupId", fp."personGroupId", fp."name", fp."birthDate", 0,
        'the copies carry different names, "' || fp."name" || '" was kept: ' || names."list"
      FROM "family_person" fp
      JOIN "_fp_named" n ON n."personGroupId" = fp."personGroupId"
      JOIN LATERAL (
        SELECT string_agg(format('"%s" (%s)', c."name", u."email"), ', ' ORDER BY c."name", u."email") AS "list",
          count(DISTINCT c."name") AS "distinctNames"
        FROM "person" c JOIN "user" u ON u."id" = c."ownerId"
        WHERE c."personGroupId" = fp."personGroupId" AND c."name" <> ''
      ) names ON names."distinctNames" > 1`.execute(db);
    await sql`DROP TABLE "_fp_named"`.execute(db);
  }

  // --- 3. cover face and color, from the best copy: one whose face the family can still show (a live Timeline or
  // Archive photo of a member), with a picture already cut, owned by a current member, most recently updated.
  // The picture file is not kept: it lives in the old owner's folder; the server cuts a new one at startup.
  await sql.raw(`
    UPDATE "family_person" fp
    SET "faceAssetId" = best."faceAssetId"
    FROM (
      SELECT DISTINCT ON (p."personGroupId") p."personGroupId", p."faceAssetId"
      FROM "person" p
      JOIN "family_member" m ON m."userId" = p."ownerId"
      WHERE p."faceAssetId" IS NOT NULL AND ${shareableFace('p."faceAssetId"', 'p."personGroupId"')}
      ORDER BY p."personGroupId", (p."thumbnailPath" <> '') DESC, (m."removedAt" IS NULL) DESC, p."updatedAt" DESC, p."ownerId"
    ) best
    WHERE fp."personGroupId" = best."personGroupId"`).execute(db);
  await sql`
    UPDATE "family_person" fp SET "color" = c."color"
    FROM (
      SELECT DISTINCT ON ("personGroupId") "personGroupId", "color" FROM "person"
      WHERE "color" IS NOT NULL ORDER BY "personGroupId", "updatedAt" DESC, "ownerId"
    ) c
    WHERE fp."personGroupId" = c."personGroupId"`.execute(db);

  // --- 4. each member's starred people
  await sql`
    INSERT INTO "family_person_favorite" ("userId", "personGroupId")
    SELECT p."ownerId", p."personGroupId" FROM "person" p
    WHERE p."isFavorite" AND EXISTS (SELECT 1 FROM "family_person" fp WHERE fp."personGroupId" = p."personGroupId")
    ON CONFLICT DO NOTHING`.execute(db);

  // --- 5. duplicates. People with the same name are compared first by name; only a pair that is provably the same
  // record is folded: the same name and the very same FULL birth date (a bare year or month never counts, and
  // neither does a missing date once there are faces), details empty or equal, not an account's "this is me", no
  // relations on the copy (the family tree is never touched), the same hidden flag, and the same kind (a pet is
  // never folded into a person; the kind is the same rule as the cover choice: set by hand, else every live face is
  // a pet's). The survivor is the one with relations, then the most faces, then the oldest. A copy with no faces and
  // no relations (the copies left by B265) folds into an equal one even without a birth date. Every other pair
  // of people with the same name is written to the report for a human to look at, none is skipped silently.
  await sql`CREATE TEMP TABLE "_fp_stats" AS
    SELECT fp."personGroupId", fp."name", fp."birthDate", fp."deathDate", fp."gender", fp."kind", fp."bio", fp."color",
      fp."isHidden", fp."linkedUserId", fp."thumbnailPath", fp."createdAt",
      (fp."birthDate" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') AS "fullDate",
      (SELECT count(*) FROM "asset_face" f WHERE f."personGroupId" = fp."personGroupId") AS "faces",
      (SELECT count(*) FROM "family_relation" r
        WHERE r."personGroupId" = fp."personGroupId" OR r."relatedPersonGroupId" = fp."personGroupId") AS "relations",
      -- the effective kind (the same rule as the server's isPetGroup)
      coalesce(fp."kind" = 'pet', false) OR (fp."kind" IS NULL
        AND EXISTS (SELECT 1 FROM "asset_face" f WHERE f."personGroupId" = fp."personGroupId"
          AND f."deletedAt" IS NULL AND f."sourceType"::text = 'pet')
        AND NOT EXISTS (SELECT 1 FROM "asset_face" f WHERE f."personGroupId" = fp."personGroupId"
          AND f."deletedAt" IS NULL AND f."sourceType"::text <> 'pet')) AS "isPet"
    FROM "family_person" fp WHERE fp."name" <> ''`.execute(db);
  await sql`CREATE TEMP TABLE "_fp_ranked" AS
    SELECT s.*, first_value(s."personGroupId") OVER w AS "survivorId", row_number() OVER w AS "rank"
    FROM "_fp_stats" s
    WINDOW w AS (PARTITION BY s."name", coalesce(s."birthDate", '')
      ORDER BY (s."relations" > 0) DESC, s."faces" DESC, s."createdAt", s."personGroupId")`.execute(db);
  await sql`CREATE TEMP TABLE "_fp_fold" AS
    SELECT r."personGroupId" AS "removedId", r."survivorId" AS "keptId", r."name", r."birthDate",
      r."faces", r."thumbnailPath",
      CASE WHEN r."faces" = 0 THEN 'folded: a copy with no faces and no relations (same name and birth date)'
        ELSE 'folded: same name and the same birth date; no relations on the copy' END AS "detail"
    FROM "_fp_ranked" r
    JOIN "_fp_ranked" s ON s."personGroupId" = r."survivorId"
    WHERE r."rank" > 1 AND r."relations" = 0 AND r."linkedUserId" IS NULL
      AND (r."faces" = 0 OR r."fullDate")
      AND (r."birthDate" IS NULL OR r."fullDate")
      AND (r."deathDate" IS NULL OR r."deathDate" = s."deathDate")
      AND (r."gender" IS NULL OR r."gender" = s."gender")
      AND (r."kind" IS NULL OR r."kind" = s."kind")
      AND (r."bio" IS NULL OR btrim(r."bio") = '' OR r."bio" = s."bio")
      AND r."isHidden" = s."isHidden"
      AND r."isPet" = s."isPet"
      -- a color is never dropped: a sole color moves to the survivor, two different ones are left for a person
      AND (r."color" IS NULL OR r."color" = coalesce(s."color", (
        SELECT c."color" FROM "_fp_ranked" c
        WHERE c."survivorId" = s."personGroupId" AND c."color" IS NOT NULL ORDER BY c."rank" LIMIT 1)))`.execute(db);

  await sql`INSERT INTO "family_person_fold_report"
      ("action", "keptPersonGroupId", "otherPersonGroupId", "name", "birthDate", "facesMoved", "detail")
    SELECT 'folded', "keptId", "removedId", "name", "birthDate", "faces"::int, "detail" FROM "_fp_fold"`.execute(db);
  // same name, both staying: every pair, for a person to look at (merge them in People if they are the same)
  await sql`INSERT INTO "family_person_fold_report"
      ("action", "keptPersonGroupId", "otherPersonGroupId", "name", "birthDate", "facesMoved", "detail")
    SELECT 'review', a."personGroupId", b."personGroupId", a."name", b."birthDate", 0,
      'not folded: same name as another person, but the birth dates are not both the same full date, or the faces, ' ||
      'relations, hidden flag, kind or other details differ'
    FROM (
      SELECT s.*, row_number() OVER (PARTITION BY s."name"
        ORDER BY (s."relations" > 0) DESC, s."faces" DESC, s."createdAt", s."personGroupId") AS "n"
      FROM "_fp_stats" s
      WHERE NOT EXISTS (SELECT 1 FROM "_fp_fold" f WHERE f."removedId" = s."personGroupId")
    ) a
    JOIN (
      SELECT s.*, row_number() OVER (PARTITION BY s."name"
        ORDER BY (s."relations" > 0) DESC, s."faces" DESC, s."createdAt", s."personGroupId") AS "n"
      FROM "_fp_stats" s
      WHERE NOT EXISTS (SELECT 1 FROM "_fp_fold" f WHERE f."removedId" = s."personGroupId")
    ) b ON b."name" = a."name" AND b."n" > a."n"`.execute(db);

  await sql`UPDATE "family_person" fp SET "color" = c."color"
    FROM (
      SELECT DISTINCT ON (f."keptId") f."keptId", r."color"
      FROM "_fp_fold" f JOIN "_fp_ranked" r ON r."personGroupId" = f."removedId"
      WHERE r."color" IS NOT NULL ORDER BY f."keptId", r."rank"
    ) c
    WHERE fp."personGroupId" = c."keptId" AND fp."color" IS NULL`.execute(db);
  await sql`INSERT INTO "family_person_favorite" ("userId", "personGroupId")
    SELECT fav."userId", f."keptId" FROM "family_person_favorite" fav JOIN "_fp_fold" f ON f."removedId" = fav."personGroupId"
    ON CONFLICT DO NOTHING`.execute(db);
  await sql`UPDATE "asset_face" SET "personGroupId" = f."keptId" FROM "_fp_fold" f
    WHERE "asset_face"."personGroupId" = f."removedId"`.execute(db);
  // an invite link for a folded person is now for the person they were folded into
  await sql`UPDATE "family_invite" SET "personId" = f."keptId" FROM "_fp_fold" f WHERE "family_invite"."personId" = f."removedId"`.execute(
    db,
  );
  await sql`UPDATE "family_invite_request" SET "personId" = f."keptId" FROM "_fp_fold" f WHERE "family_invite_request"."personId" = f."removedId"`.execute(
    db,
  );
  // every old per-member picture file is no longer wanted: the server deletes them (a job, never the migration)
  // once the new pictures are cut, and never one that a family record points to
  await sql`INSERT INTO "system_metadata" ("key", "value")
    SELECT ${FILE_CLEANUP_KEY}, jsonb_build_object('paths', coalesce(jsonb_agg(DISTINCT p."thumbnailPath"), '[]'::jsonb))
    FROM "person" p WHERE p."thumbnailPath" <> ''
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"`.execute(db);
  await sql`DELETE FROM "family_person" WHERE "personGroupId" IN (SELECT "removedId" FROM "_fp_fold")`.execute(db);
  await sql`DELETE FROM "person_group" WHERE "id" IN (SELECT "removedId" FROM "_fp_fold")`.execute(db);
  await sql`DROP TABLE "_fp_fold"`.execute(db);
  await sql`DROP TABLE "_fp_ranked"`.execute(db);
  await sql`DROP TABLE "_fp_stats"`.execute(db);

  // --- 6. the copies and everything that only existed for them
  await sql`DROP TRIGGER "person_group_delete_audit" ON "person_group";`.execute(db);
  await sql`DROP TABLE "person_user";`.execute(db);
  await sql`DROP TABLE "person";`.execute(db);
  await sql`DROP TABLE "person_audit";`.execute(db);
  await sql`DROP TABLE "person_group_audit";`.execute(db);
  await sql`DROP TABLE "cluster_group_request";`.execute(db);
  await sql`DROP FUNCTION "person_delete_audit";`.execute(db);
  await sql`DROP FUNCTION "person_user_after_insert";`.execute(db);
  await sql`DROP FUNCTION "person_delete_shares";`.execute(db);
  await sql`DROP FUNCTION "person_group_delete_audit";`.execute(db);
  await sql`DROP TYPE "person_user_role_enum";`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" IN (
    'function_person_delete_audit', 'function_person_delete_shares', 'function_person_group_delete_audit',
    'function_person_user_after_insert', 'index_idx_person_name_trigram', 'trigger_person_delete_audit',
    'trigger_person_delete_shares', 'trigger_person_group_delete_audit', 'trigger_person_updatedAt',
    'trigger_person_user_after_insert', 'trigger_person_user_updatedAt')`.execute(db);
}

export function down(): Promise<void> {
  return Promise.reject(new Error(
    'Cannot undo this migration: the per-member person copies, person sharing and the person sync tables were ' +
      'deleted. Restore the database backup taken before the upgrade.',
    ),
  );
}
