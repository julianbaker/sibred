import { Kysely, sql } from 'kysely';

// family fork: a streaming session belongs to the viewer it was started for and to its one photo. Sessions are
// short leases, so the ones open now are dropped (their players start a new one)
export async function up(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM "video_stream_session";`.execute(db);
  await sql`ALTER TABLE "video_stream_session" ADD "userId" uuid NOT NULL;`.execute(db);
  await sql`ALTER TABLE "video_stream_session" ADD CONSTRAINT "video_stream_session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE;`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "video_stream_session" DROP CONSTRAINT "video_stream_session_userId_fkey";`.execute(db);
  await sql`ALTER TABLE "video_stream_session" DROP COLUMN "userId";`.execute(db);
}
