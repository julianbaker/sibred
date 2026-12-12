import { Kysely, sql } from 'kysely';
import { DB } from 'src/schema/index.js';

/**
Takes the family's graph lock for the rest of the transaction. Everything that changes who is related
to whom (new relations, merges, a person becoming a pet, deleting someone) validates and writes under this lock, so
two requests cannot each check a graph the other is about to change (a third parent, a cycle, a deleted person who
just gained a relation).
*/
export const lockFamilyGraph = async (trx: Kysely<DB>, familyId: string) => {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`family-graph:${familyId}`}, 0))`.execute(trx);
};
