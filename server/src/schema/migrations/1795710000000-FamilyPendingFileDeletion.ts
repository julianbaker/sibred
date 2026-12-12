import { Kysely, sql } from 'kysely';

// family fork: files of permanently deleted photos are recorded with the row delete and removed from disk
// afterward, so a failed or interrupted delete is retried instead of leaving the file behind
export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "family_pending_file_deletion" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "path" text NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "family_pending_file_deletion_path_uq" UNIQUE ("path"),
  CONSTRAINT "family_pending_file_deletion_pkey" PRIMARY KEY ("id")
);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE "family_pending_file_deletion";`.execute(db);
}
