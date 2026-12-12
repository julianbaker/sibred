import { Kysely, sql } from 'kysely';

// family fork: files of permanently deleted photos are recorded with the row delete and removed from disk
// afterward, so a failed or interrupted delete is retried instead of leaving the file behind
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "family_pending_file_deletion" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "path" text NOT NULL,
  "assetId" uuid,
  "attempts" integer NOT NULL DEFAULT 0,
  "lastAttemptAt" timestamp with time zone,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_pending_file_deletion_path_uq" UNIQUE ("path"),
  CONSTRAINT "family_pending_file_deletion_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "family_pending_file_deletion_lastAttemptAt_idx" ON "family_pending_file_deletion" ("lastAttemptAt");`.execute(
    db,
  );
  // the in-use check before a recorded file is deleted looks a path up
  await sql`CREATE INDEX "asset_file_path_idx" ON "asset_file" ("path");`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX "asset_file_path_idx";`.execute(db);
  await sql`DROP TABLE "family_pending_file_deletion";`.execute(db);
}
