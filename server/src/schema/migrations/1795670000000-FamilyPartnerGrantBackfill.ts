import { Kysely, sql } from 'kysely';

// family fork: the family's own partner rows between members, written before family_partner_grant
// existed (1795620000000), were never recorded there, so removing such a member left them sharing.
// Records them now: a row between two members of one family made at or after that family was created is
// the family's (previousInTimeline null, so removal deletes it). Rows made before the family are the
// users' own sharing and stay unrecorded, as removal must leave them alone.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    insert into "family_partner_grant" ("sharedById", "sharedWithId", "previousInTimeline")
    select p."sharedById", p."sharedWithId", null
    from "partner" p
    join "family_member" a on a."userId" = p."sharedById"
    join "family_member" b on b."userId" = p."sharedWithId" and b."familyId" = a."familyId"
    join "family" f on f."id" = a."familyId"
    where p."createdAt" >= f."createdAt"
    on conflict ("sharedById", "sharedWithId") do nothing
  `.execute(db);
}

export async function down(): Promise<void> {
  // the recorded rows are indistinguishable from later ones; nothing to undo
}
