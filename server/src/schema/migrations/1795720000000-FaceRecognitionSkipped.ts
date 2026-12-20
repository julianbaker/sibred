import { Kysely, sql } from 'kysely';

// family fork: a face someone said is not the person it was matched to stays unnamed, and face matching skips it
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "asset_face" ADD "recognitionSkipped" boolean NOT NULL DEFAULT false;`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "asset_face" DROP COLUMN "recognitionSkipped";`.execute(db);
}
