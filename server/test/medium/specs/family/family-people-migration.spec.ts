/* eslint-disable unicorn/no-await-expression-member, unicorn/consistent-function-scoping */
import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DB } from 'src/schema/index.js';
import { getKyselyDB } from 'test/utils.js';

const BEFORE = '1795690000000-FamilyAccessAllMembers';
const THIS = '1795700000000-FamilyPeopleOnly';

let db: Kysely<DB>;
const ids: Record<string, string> = {};
const faces: Record<string, string> = {};
const users: Record<string, string> = {};
let familyId: string;
let scope: string;
let otherScope: string;

const migrator = () =>
  new Migrator({
    db,
    migrationLockTableName: 'kysely_migrations_lock',
    migrationTableName: 'kysely_migrations',
    allowUnorderedMigrations: true,
    provider: new FileMigrationProvider({
      fs: { readdir },
      path: { join },
      import: (filePath) => import(filePath),
      migrationFolder: join(import.meta.dirname, '..', '..', '..', '..', 'src/schema/migrations'),
    }),
  });

const run = (text: ReturnType<typeof sql>) => text.execute(db);

type Copy = {
  owner: string;
  name?: string;
  starred?: boolean;
  thumb?: string;
  cover?: string;
  color?: string;
  hidden?: boolean;
  updatedAt?: string;
};

/** A person group as the old model held it: the family's record (unless left out) and each member's copy. */
const newGroup = async (
  key: string,
  {
    name,
    birthDate = null,
    isHidden = false,
    linkedUserId = null,
    familyRecord = true,
    copies = [],
  }: {
    name?: string;
    birthDate?: string | null;
    isHidden?: boolean;
    linkedUserId?: string | null;
    familyRecord?: boolean;
    copies?: Copy[];
  },
) => {
  const id = (ids[key] = randomUUID());
  await run(sql`INSERT INTO "person_group" ("id", "clusterGroupId") VALUES (${id}, ${scope})`);
  if (familyRecord) {
    await run(
      sql`INSERT INTO "family_person" ("personGroupId", "familyId", "name", "birthDate", "isHidden", "linkedUserId")
        VALUES (${id}, ${familyId}, ${name ?? key}, ${birthDate}, ${isHidden}, ${linkedUserId})`,
    );
  }
  for (const copy of copies) {
    await run(
      sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "isFavorite", "thumbnailPath", "color", "isHidden", "updatedAt")
        VALUES (${copy.owner}, ${id}, ${copy.name ?? name ?? key}, ${copy.starred ?? false}, ${copy.thumb ?? ''}, ${copy.color ?? null},
          ${copy.hidden ?? false}, ${copy.updatedAt ?? '2024-01-01T00:00:00Z'})`,
    );
  }
  return id;
};

type Place = 'live' | 'archive' | 'locked' | 'hidden' | 'trashed';

const newFace = async (key: string, group: string, owner: string, place: Place = 'live', pet = false) => {
  const assetId = randomUUID();
  const visibility = place === 'live' || place === 'trashed' ? 'timeline' : place;
  await run(sql`INSERT INTO "asset" ("id", "ownerId", "type", "originalPath", "fileCreatedAt", "fileModifiedAt", "checksum", "originalFileName", "localDateTime", "checksumAlgorithm", "visibility", "deletedAt")
    VALUES (${assetId}, ${owner}, 'IMAGE', ${'/p/' + assetId}, now(), now(), ${Buffer.from(assetId)}, 'a.jpg', now(), 'sha1', ${visibility},
      ${place === 'trashed' ? new Date().toISOString() : null})`);
  const faceId = (faces[key] = randomUUID());
  await run(
    sql`INSERT INTO "asset_face" ("id", "assetId", "ownerId", "assetVisibility", "personGroupId", "sourceType")
      VALUES (${faceId}, ${assetId}, ${owner}, ${visibility}, ${group}, ${pet ? 'pet' : 'machine-learning'})`,
  );
  return faceId;
};

const familyPeople = async () =>
  new Map((await db.selectFrom('family_person').selectAll().execute()).map((row) => [row.personGroupId, row] as const));

beforeAll(async () => {
  // an empty copy of the database, brought up to the migration before this one
  db = await getKyselyDB();
  await sql`DROP SCHEMA public CASCADE`.execute(db).catch(() => {});
  await sql`CREATE SCHEMA public`.execute(db);
  const { error } = await migrator().migrateTo(BEFORE);
  if (error) {
    throw error;
  }

  scope = randomUUID();
  otherScope = randomUUID();
  await run(sql`INSERT INTO "cluster_group" ("id") VALUES (${scope}), (${otherScope})`);
  for (const [key, cluster] of [
    ['admin', scope],
    ['ann', scope],
    ['bob', otherScope],
    ['gone', scope],
    ['outsider', scope],
  ] as const) {
    const id = (users[key] = randomUUID());
    await run(
      sql`INSERT INTO "user" ("id", "email", "clusterGroupId") VALUES (${id}, ${key + '@test.com'}, ${cluster})`,
    );
  }
  familyId = randomUUID();
  await run(sql`INSERT INTO "family" ("id", "clusterGroupId") VALUES (${familyId}, ${scope})`);
  for (const [key, role] of [
    ['admin', 'admin'],
    ['ann', 'member'],
    ['bob', 'member'],
    ['gone', 'member'],
  ] as const) {
    await run(
      sql`INSERT INTO "family_member" ("userId", "familyId", "role") VALUES (${users[key]}, ${familyId}, ${role})`,
    );
  }
  await run(sql`UPDATE "family_member" SET "removedAt" = now() WHERE "userId" = ${users.gone}`);
  const { admin, ann, bob, gone } = users;

  // Mom: the real one (a face); the leftover copy has nothing and is starred, with a picture file
  await newGroup('mom', {
    name: 'Mom',
    birthDate: '1960-01-01',
    copies: [{ owner: admin, thumb: '/thumbs/admin/mom.jpeg' }],
  });
  await newFace('mom', ids.mom, admin);
  await newGroup('momCopy', {
    name: 'Mom',
    birthDate: '1960-01-01',
    copies: [{ owner: ann, starred: true, thumb: '/thumbs/ann/mom-copy.jpeg' }],
  });
  // Kim: two with faces and the same birth date (folded)
  await newGroup('kim', { name: 'Kim', birthDate: '1990-05-05', copies: [{ owner: admin, starred: true }] });
  await newFace('kim', ids.kim, admin);
  await newGroup('kim2', { name: 'Kim', birthDate: '1990-05-05', copies: [{ owner: ann, starred: true }] });
  await newFace('kim2', ids.kim2, ann);
  // Sam: same name, no birth date, both with faces (only reported)
  await newGroup('sam', { name: 'Sam', copies: [{ owner: admin }] });
  await newFace('sam', ids.sam, admin);
  await newGroup('sam2', { name: 'Sam', copies: [{ owner: ann }] });
  await newFace('sam2', ids.sam2, ann);
  // Rel: two with relations, nothing else (kept)
  await newGroup('rel', { name: 'Rel' });
  await newGroup('rel2', { name: 'Rel' });
  await newGroup('parent', { name: 'Parent' });
  for (const key of ['rel', 'rel2']) {
    await run(
      sql`INSERT INTO "family_relation" ("familyId", "personGroupId", "relatedPersonGroupId", "type") VALUES (${familyId}, ${ids.parent}, ${ids[key]}, 'parent')`,
    );
  }
  // Bobby: a person of an account that was in another recognition scope
  await newGroup('bobOnly', { name: 'Bobby', copies: [{ owner: bob, starred: true }] });
  await run(sql`UPDATE "person_group" SET "clusterGroupId" = ${otherScope} WHERE "id" = ${ids.bobOnly}`);
  // Hid: same name and birth date, faces on both, but one is hidden (reported, not folded)
  await newGroup('hid', { name: 'Hid', birthDate: '2000-01-01' });
  await newFace('hid', ids.hid, admin);
  await newGroup('hid2', { name: 'Hid', birthDate: '2000-01-01', isHidden: true });
  await newFace('hid2', ids.hid2, admin);
  // Link: a faceless copy that is somebody's "this is me" is never folded
  await newGroup('link', { name: 'Link', birthDate: '1985-03-03' });
  await newFace('link', ids.link, admin);
  await newGroup('link2', { name: 'Link', birthDate: '1985-03-03', linkedUserId: ann });
  // Pets: two Fidos are one; a pet and a person called Rex are not
  await newGroup('fido', { name: 'Fido', birthDate: '2015-05-05' });
  await newFace('fido', ids.fido, admin, 'live', true);
  await newGroup('fido2', { name: 'Fido', birthDate: '2015-05-05' });
  await newFace('fido2', ids.fido2, ann, 'live', true);
  await newGroup('rexPet', { name: 'Rex', birthDate: '2015-05-05' });
  await newFace('rexPet', ids.rexPet, admin, 'live', true);
  await newGroup('rexPerson', { name: 'Rex', birthDate: '2015-05-05' });
  await newFace('rexPerson', ids.rexPerson, admin);
  // Year: the same name and the same birth YEAR only (a partial date) is never the same record, with or without faces
  await newGroup('yr', { name: 'Yr', birthDate: '1990' });
  await newFace('yr', ids.yr, admin);
  await newGroup('yr2', { name: 'Yr', birthDate: '1990' });
  await newFace('yr2', ids.yr2, ann);
  await newGroup('yrf', { name: 'Yrf', birthDate: '1991-05' });
  await newFace('yrf', ids.yrf, admin);
  await newGroup('yrf2', { name: 'Yrf', birthDate: '1991-05' });
  // HiddenFaceless: a faceless copy with a conflicting hidden flag is reported, not folded (it would drop the flag)
  await newGroup('hf', { name: 'Hf', birthDate: '1970-07-07' });
  await newFace('hf', ids.hf, admin);
  await newGroup('hf2', { name: 'Hf', birthDate: '1970-07-07', isHidden: true });
  // Faces: different face sets under the same full birth date fold, and every face moves
  await newGroup('fs', { name: 'Fs', birthDate: '1975-03-03' });
  await newFace('fs1', ids.fs, admin);
  await newFace('fs2', ids.fs, admin);
  await newGroup('fs2', { name: 'Fs', birthDate: '1975-03-03' });
  await newFace('fs3', ids.fs2, ann);
  // Dates: same name, different or missing birth dates: each pair is reported, none folded
  await newGroup('dd', { name: 'Dd', birthDate: '1980-01-01' });
  await newFace('dd', ids.dd, admin);
  await newGroup('dd2', { name: 'Dd', birthDate: '1981-02-02' });
  await newFace('dd2', ids.dd2, admin);
  await newGroup('dd3', { name: 'Dd' });
  await newFace('dd3', ids.dd3, admin);
  // Color: a sole color moves to the survivor; two different colors are not folded
  await newGroup('col', { name: 'Col', birthDate: '1960-06-06', copies: [{ owner: admin }] });
  await newFace('col', ids.col, admin);
  await newGroup('col2', { name: 'Col', birthDate: '1960-06-06', copies: [{ owner: ann, color: '#ff0000' }] });
  await newFace('col2', ids.col2, ann);
  await newGroup('cb', { name: 'Cb', birthDate: '1961-06-06', copies: [{ owner: admin, color: '#00ff00' }] });
  await newFace('cb', ids.cb, admin);
  await newGroup('cb2', { name: 'Cb', birthDate: '1961-06-06', copies: [{ owner: ann, color: '#0000ff' }] });
  await newFace('cb2', ids.cb2, ann);
  // Kind of cover: a person whose copy points at a pet box (a stray one) gets no pet box as their picture
  await newGroup('kindP', { name: 'KindP', copies: [{ owner: admin }] });
  await newFace('kindPFace', ids.kindP, admin);
  await newFace('kindPStray', ids.kindP, admin, 'live', true);
  await run(sql`UPDATE "person" SET "faceAssetId" = ${faces.kindPStray} WHERE "personGroupId" = ${ids.kindP}`);
  await newGroup('kindQ', { name: 'KindQ', copies: [{ owner: admin }] });
  await newFace('kindQ', ids.kindQ, admin, 'live', true);
  await run(sql`UPDATE "person" SET "faceAssetId" = ${faces.kindQ} WHERE "personGroupId" = ${ids.kindQ}`);
  // Covers: the copies point at a Locked, a trashed and a Hidden photo, and at a live Archive photo of a removed
  // member; only the last is allowed
  await newGroup('coverA', {
    name: 'Cover A',
    copies: [
      { owner: admin, thumb: '/thumbs/admin/a.jpeg' },
      { owner: ann, thumb: '/thumbs/ann/a.jpeg' },
      { owner: bob, thumb: '/thumbs/bob/a.jpeg' },
      { owner: gone, thumb: '/thumbs/gone/a.jpeg' },
    ],
  });
  await newFace('aLocked', ids.coverA, admin, 'locked');
  await newFace('aTrashed', ids.coverA, ann, 'trashed');
  await newFace('aHidden', ids.coverA, bob, 'hidden');
  await newFace('aArchive', ids.coverA, gone, 'archive');
  await run(
    sql`UPDATE "person" SET "faceAssetId" = ${faces.aLocked} WHERE "ownerId" = ${admin} AND "personGroupId" = ${ids.coverA}`,
  );
  await run(
    sql`UPDATE "person" SET "faceAssetId" = ${faces.aTrashed} WHERE "ownerId" = ${ann} AND "personGroupId" = ${ids.coverA}`,
  );
  await run(
    sql`UPDATE "person" SET "faceAssetId" = ${faces.aHidden} WHERE "ownerId" = ${bob} AND "personGroupId" = ${ids.coverA}`,
  );
  await run(
    sql`UPDATE "person" SET "faceAssetId" = ${faces.aArchive} WHERE "ownerId" = ${gone} AND "personGroupId" = ${ids.coverA}`,
  );
  await newGroup('coverB', { name: 'Cover B', copies: [{ owner: admin, thumb: '/thumbs/admin/b.jpeg' }] });
  await newFace('bLocked', ids.coverB, admin, 'locked');
  await newFace('bTrashed', ids.coverB, admin, 'trashed');
  await run(sql`UPDATE "person" SET "faceAssetId" = ${faces.bLocked} WHERE "personGroupId" = ${ids.coverB}`);
  // Multi: no family record yet, copies by several members (and one by an account outside the family): the
  // administrator's name wins, the color is the latest, and it is visible because not every copy hides it
  await newGroup('multi', {
    familyRecord: false,
    copies: [
      { owner: users.outsider, name: 'Outside Name' },
      { owner: ann, name: 'Ann Name', color: '#ff0000', updatedAt: '2025-01-01T00:00:00Z', hidden: true },
      { owner: admin, name: 'Admin Name', color: '#00ff00', updatedAt: '2024-06-01T00:00:00Z' },
    ],
  });
  // Stars from several members of one person
  await newGroup('fav', {
    name: 'Fav',
    copies: [
      { owner: admin, starred: true },
      { owner: ann, starred: true },
      { owner: bob, starred: true },
    ],
  });
  // Ivy and Rae: a faceless copy with no birth date that would fold, but an invite link (Ivy) or an invite request
  // (Rae) says who someone joins as, so it is never folded (B272)
  await newGroup('ivy', { name: 'Ivy' });
  await newFace('ivy', ids.ivy, admin);
  await newGroup('ivy2', { name: 'Ivy' });
  await newGroup('rae', { name: 'Rae' });
  await newFace('rae', ids.rae, admin);
  await newGroup('rae2', { name: 'Rae' });
  const inviteId = randomUUID();
  await run(sql`INSERT INTO "family_invite" ("id", "familyId", "tokenHash", "role", "expiresAt", "personId")
    VALUES (${inviteId}, ${familyId}, ${Buffer.from(randomUUID())}, 'member', now() + interval '1 day', ${ids.ivy2})`);
  ids.invite = inviteId;
  const requestId = randomUUID();
  await run(sql`INSERT INTO "family_invite_request" ("id", "familyId", "requestedById", "name", "personId")
    VALUES (${requestId}, ${familyId}, ${ann}, 'Rae', ${ids.rae2})`);
  ids.request = requestId;

  const result = await migrator().migrateTo(THIS);
  if (result.error) {
    throw result.error;
  }
}, 120_000);

afterAll(async () => {
  await db?.destroy();
});

describe('FamilyPeopleOnly migration', () => {
  it('folds the leftover copy with no faces and no relations, and the same person with faces', async () => {
    const people = await familyPeople();
    expect(people.has(ids.mom)).toBe(true);
    expect(people.has(ids.momCopy)).toBe(false);
    expect(people.has(ids.kim)).toBe(true);
    expect(people.has(ids.kim2)).toBe(false);
    // the folded copy's face moved to the kept person; nothing lost
    const kimFaces = await db.selectFrom('asset_face').select('id').where('personGroupId', '=', ids.kim).execute();
    expect(kimFaces).toHaveLength(2);
    // and its person group is gone
    expect(await db.selectFrom('person_group').select('id').where('id', '=', ids.momCopy).execute()).toEqual([]);
  });

  it('keeps people with relations, and people who only share a name', async () => {
    const people = await familyPeople();
    for (const key of ['sam', 'sam2', 'rel', 'rel2', 'parent', 'bobOnly']) {
      expect(people.has(ids[key]), key).toBe(true);
    }
  });

  it('does not fold a hidden person with a visible one, an account’s "this is me", or a pet with a person', async () => {
    const people = await familyPeople();
    for (const key of ['hid', 'hid2', 'link', 'link2', 'rexPet', 'rexPerson']) {
      expect(people.has(ids[key]), key).toBe(true);
    }
    expect(people.get(ids.link2)?.linkedUserId).toBe(users.ann);
  });

  it('folds two pets that are the same, and moves the pet faces', async () => {
    const people = await familyPeople();
    expect(people.has(ids.fido)).toBe(true);
    expect(people.has(ids.fido2)).toBe(false);
    const fidoFaces = await db.selectFrom('asset_face').select('id').where('personGroupId', '=', ids.fido).execute();
    expect(fidoFaces).toHaveLength(2);
  });

  it('writes the report: every fold, and every same-name person left for a human', async () => {
    const report = await db
      .selectFrom('family_person_fold_report')
      .select(['action', 'keptPersonGroupId', 'otherPersonGroupId', 'facesMoved'])
      .execute();
    const folded = report.filter((row) => row.action === 'folded');
    expect(folded).toHaveLength(5);
    expect(folded).toEqual(
      expect.arrayContaining([
        { action: 'folded', keptPersonGroupId: ids.mom, otherPersonGroupId: ids.momCopy, facesMoved: 0 },
        { action: 'folded', keptPersonGroupId: ids.kim, otherPersonGroupId: ids.kim2, facesMoved: 1 },
        { action: 'folded', keptPersonGroupId: ids.fido, otherPersonGroupId: ids.fido2, facesMoved: 1 },
      ]),
    );
    const review = report.filter((row) => row.action === 'review').map((row) => row.otherPersonGroupId);
    // 5 as before, a year and a month pair, a hidden conflict, the three pairs of three different birth dates, and
    // the two colors that disagree, and the invited Ivy and Rae (B272)
    expect(review).toHaveLength(14);
    expect(review).toEqual(expect.arrayContaining([ids.sam2, ids.rel2, ids.hid2, ids.link2, ids.rexPerson]));
  });

  it('never folds people who share a name and only a birth year or month', async () => {
    const people = await familyPeople();
    for (const key of ['yr', 'yr2', 'yrf', 'yrf2']) {
      expect(people.has(ids[key]), key).toBe(true);
    }
  });

  it('never folds a faceless copy whose hidden flag differs, and reports it', async () => {
    const people = await familyPeople();
    expect(people.has(ids.hf)).toBe(true);
    expect(people.get(ids.hf2)?.isHidden).toBe(true);
    const report = await db
      .selectFrom('family_person_fold_report')
      .select(['keptPersonGroupId', 'otherPersonGroupId'])
      .where('action', '=', 'review')
      .execute();
    expect(report).toEqual(expect.arrayContaining([{ keptPersonGroupId: ids.hf, otherPersonGroupId: ids.hf2 }]));
  });

  it('folds different face sets under one full birth date and moves every face', async () => {
    const people = await familyPeople();
    expect(people.has(ids.fs)).toBe(true);
    expect(people.has(ids.fs2)).toBe(false);
    const moved = await db.selectFrom('asset_face').select('id').where('personGroupId', '=', ids.fs).execute();
    expect(moved).toHaveLength(3);
  });

  it('never drops a color: a sole one moves to the survivor, two that differ are not folded', async () => {
    const people = await familyPeople();
    expect(people.has(ids.col2)).toBe(false);
    expect(people.get(ids.col)?.color).toBe('#ff0000');
    expect(people.has(ids.cb)).toBe(true);
    expect(people.has(ids.cb2)).toBe(true);
    expect(people.get(ids.cb)?.color).toBe('#00ff00');
    expect(people.get(ids.cb2)?.color).toBe('#0000ff');
  });

  it('chooses the first cover by the same kind rule: no pet box for a person, a pet box for a pet', async () => {
    const people = await familyPeople();
    expect(people.get(ids.kindP)?.faceAssetId).toBeNull();
    expect(people.get(ids.kindQ)?.faceAssetId).toBe(faces.kindQ);
  });

  it('reports every pair of same-name people with different or missing birth dates', async () => {
    const people = await familyPeople();
    for (const key of ['dd', 'dd2', 'dd3']) {
      expect(people.has(ids[key]), key).toBe(true);
    }
    const pairs = await db
      .selectFrom('family_person_fold_report')
      .select(['keptPersonGroupId', 'otherPersonGroupId'])
      .where('action', '=', 'review')
      .where('name', '=', 'Dd')
      .execute();
    expect(pairs).toHaveLength(3);
    const touched = new Set(pairs.flatMap((pair) => [pair.keptPersonGroupId, pair.otherPersonGroupId]));
    expect(touched).toEqual(new Set([ids.dd, ids.dd2, ids.dd3]));
  });

  it('never folds a person an invite link or an invite request is for, and reports them for a human', async () => {
    const invite = await db
      .selectFrom('family_invite')
      .select('personId')
      .where('id', '=', ids.invite)
      .executeTakeFirstOrThrow();
    const request = await db
      .selectFrom('family_invite_request')
      .select('personId')
      .where('id', '=', ids.request)
      .executeTakeFirstOrThrow();
    expect(invite.personId).toBe(ids.ivy2);
    expect(request.personId).toBe(ids.rae2);
    const people = await familyPeople();
    expect([ids.ivy, ids.ivy2, ids.rae, ids.rae2].every((id) => people.has(id))).toBe(true);
    const report = await db
      .selectFrom('family_person_fold_report')
      .selectAll()
      .where('name', 'in', ['Ivy', 'Rae'])
      .execute();
    expect(report.map(({ action }) => action)).toEqual(['review', 'review']);
  });

  it('moves every member’s star, the folded copy’s onto the kept person, without doubles', async () => {
    // read raw: the table was dropped by a later migration (P175), so the schema types no longer know it
    const { rows: favorites } = await sql<{
      userId: string;
      personGroupId: string;
    }>`select "userId", "personGroupId" from "family_person_favorite"`.execute(db);
    const key = (userId: string, personGroupId: string) => `${userId}/${personGroupId}`;
    expect(favorites.map((row) => key(row.userId, row.personGroupId)).toSorted()).toEqual(
      [
        key(users.ann, ids.mom),
        key(users.admin, ids.kim),
        key(users.ann, ids.kim),
        key(users.bob, ids.bobOnly),
        key(users.admin, ids.fav),
        key(users.ann, ids.fav),
        key(users.bob, ids.fav),
      ].toSorted(),
    );
  });

  it('chooses a cover only among faces the family can show', async () => {
    const people = await familyPeople();
    // a Locked, trashed and Hidden face are never chosen; a live Archive photo of a removed member is
    expect(people.get(ids.coverA)?.faceAssetId).toBe(faces.aArchive);
    // nothing allowed to choose from
    expect(people.get(ids.coverB)?.faceAssetId).toBeNull();
  });

  it('keeps no picture file in the family record, and lists every old one for deletion', async () => {
    const people = await familyPeople();
    expect(people.values().every((person) => person.thumbnailPath === '')).toBe(true);
    const cleanup = await db
      .selectFrom('system_metadata')
      .select('value')
      .where('key', '=', 'family-person-file-cleanup' as never)
      .executeTakeFirstOrThrow();
    const paths = (cleanup.value as { paths: string[] }).paths;
    expect(paths.toSorted()).toEqual(
      [
        '/thumbs/admin/mom.jpeg',
        '/thumbs/ann/mom-copy.jpeg',
        '/thumbs/admin/a.jpeg',
        '/thumbs/ann/a.jpeg',
        '/thumbs/bob/a.jpeg',
        '/thumbs/gone/a.jpeg',
        '/thumbs/admin/b.jpeg',
      ].toSorted(),
    );
  });

  it('makes a family record for a group that had none: the administrator’s name wins, the latest color, shown unless every copy hides it', async () => {
    const people = await familyPeople();
    const multi = people.get(ids.multi);
    expect(multi?.name).toBe('Admin Name');
    expect(multi?.color).toBe('#ff0000');
    expect(multi?.isHidden).toBe(false);
  });

  it('puts every account and person group in one recognition scope, and removes the others', async () => {
    const userScopes = await db.selectFrom('user').select('clusterGroupId').distinct().execute();
    expect(userScopes).toEqual([{ clusterGroupId: scope }]);
    const groupScopes = await db.selectFrom('person_group').select('clusterGroupId').distinct().execute();
    expect(groupScopes).toEqual([{ clusterGroupId: scope }]);
    expect(await db.selectFrom('cluster_group').select('id').execute()).toEqual([{ id: scope }]);
    expect((await db.selectFrom('family').select('clusterGroupId').execute())[0].clusterGroupId).toBe(scope);
  });

  it('drops the per-member copies and everything that existed for them', async () => {
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('person', 'person_user', 'person_audit', 'person_group_audit', 'cluster_group_request')`.execute(
      db,
    );
    expect(tables.rows).toEqual([]);
  });
});
