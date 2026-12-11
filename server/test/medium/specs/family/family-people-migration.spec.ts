/* eslint-disable unicorn/no-await-expression-member */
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

const run = async (text: ReturnType<typeof sql>) => text.execute(db);

beforeAll(async () => {
  // an empty copy of the database, brought up to the migration before this one
  db = await getKyselyDB();
  await sql`DROP SCHEMA public CASCADE`.execute(db).catch(() => {});
  await sql`CREATE SCHEMA public`.execute(db);
  const { error } = await migrator().migrateTo(BEFORE);
  if (error) {
    throw error;
  }
});

afterAll(async () => {
  await db?.destroy();
});

describe('FamilyPeopleOnly migration', () => {
  it('folds the leftover copies, keeps people with faces or relations, and moves favorites', async () => {
    const scope = randomUUID();
    const otherScope = randomUUID();
    await run(sql`INSERT INTO "cluster_group" ("id") VALUES (${scope}), (${otherScope})`);
    const [admin, ann, bob] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, email, cluster] of [
      [admin, 'admin@test.com', scope],
      [ann, 'ann@test.com', scope],
      [bob, 'bob@test.com', otherScope],
    ]) {
      await run(sql`INSERT INTO "user" ("id", "email", "clusterGroupId") VALUES (${id}, ${email}, ${cluster})`);
    }
    const familyId = randomUUID();
    await run(sql`INSERT INTO "family" ("id", "clusterGroupId") VALUES (${familyId}, ${scope})`);
    for (const [userId, role] of [
      [admin, 'admin'],
      [ann, 'member'],
      [bob, 'member'],
    ]) {
      await run(
        sql`INSERT INTO "family_member" ("userId", "familyId", "role") VALUES (${userId}, ${familyId}, ${role})`,
      );
    }

    const ids: Record<string, string> = {};
    const newPerson = async (key: string, name: string, birthDate: string | null, owner: string, extra = {}) => {
      const id = (ids[key] = randomUUID());
      const cluster = owner === bob ? otherScope : scope;
      await run(sql`INSERT INTO "person_group" ("id", "clusterGroupId") VALUES (${id}, ${cluster})`);
      await run(
        sql`INSERT INTO "family_person" ("personGroupId", "familyId", "name", "birthDate") VALUES (${id}, ${familyId}, ${name}, ${birthDate})`,
      );
      await run(
        sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "isFavorite", "thumbnailPath")
          VALUES (${owner}, ${id}, ${name}, ${(extra as any).starred ?? false}, ${(extra as any).thumb ?? ''})`,
      );
    };
    const newFace = async (key: string, owner: string) => {
      const assetId = randomUUID();
      await run(sql`INSERT INTO "asset" ("id", "ownerId", "type", "originalPath", "fileCreatedAt", "fileModifiedAt", "checksum", "originalFileName", "localDateTime", "checksumAlgorithm")
        VALUES (${assetId}, ${owner}, 'IMAGE', ${'/p/' + assetId}, now(), now(), ${Buffer.from(assetId)}, 'a.jpg', now(), 'sha1')`);
      await run(
        sql`INSERT INTO "asset_face" ("assetId", "ownerId", "assetVisibility", "personGroupId") VALUES (${assetId}, ${owner}, 'timeline', ${ids[key]})`,
      );
    };

    // Mom: the real one (faces, relations); the B265 leftover has nothing
    await newPerson('mom', 'Mom', '1960-01-01', admin, { thumb: '/thumbs/mom.jpeg' });
    await newFace('mom', admin);
    await newPerson('momCopy', 'Mom', '1960-01-01', ann, { starred: true, thumb: '/thumbs/mom-copy.jpeg' });
    // Kim: two with faces and the same birth date (rule b)
    await newPerson('kim', 'Kim', '1990-05-05', admin, { starred: true });
    await newFace('kim', admin);
    await newPerson('kim2', 'Kim', '1990-05-05', ann);
    await newFace('kim2', ann);
    // Sam: same name, no birth date, both with faces (only reported)
    await newPerson('sam', 'Sam', null, admin);
    await newFace('sam', admin);
    await newPerson('sam2', 'Sam', null, ann);
    await newFace('sam2', ann);
    // Rel: two with relations, nothing else (kept)
    await newPerson('rel', 'Rel', null, admin);
    await newPerson('rel2', 'Rel', null, admin);
    await newPerson('parent', 'Parent', null, admin);
    for (const key of ['rel', 'rel2']) {
      await run(
        sql`INSERT INTO "family_relation" ("familyId", "personGroupId", "relatedPersonGroupId", "type") VALUES (${familyId}, ${ids.parent}, ${ids[key]}, 'parent')`,
      );
    }
    // someone in another scope's account, starred
    await newPerson('bobOnly', 'Bobby', null, bob, { starred: true });

    await migrator()
      .migrateTo(THIS)
      .then(({ error }) => {
        if (error) {
          throw error;
        }
      });

    const left = new Set(
      (await db.selectFrom('family_person').select('personGroupId').execute()).map((row) => row.personGroupId),
    );
    expect(left.has(ids.mom)).toBe(true);
    expect(left.has(ids.momCopy)).toBe(false);
    expect(left.has(ids.kim)).toBe(true);
    expect(left.has(ids.kim2)).toBe(false);
    for (const key of ['sam', 'sam2', 'rel', 'rel2', 'parent', 'bobOnly']) {
      expect(left.has(ids[key]), key).toBe(true);
    }

    // the folded copy's face moved to the kept person; nothing lost
    const kimFaces = await db
      .selectFrom('asset_face')
      .select('personGroupId')
      .where('personGroupId', '=', ids.kim)
      .execute();
    expect(kimFaces).toHaveLength(2);

    // every member's favorite survives, the folded copy's moved to the kept person
    const favorites = await db.selectFrom('family_person_favorite').select(['userId', 'personGroupId']).execute();
    expect(favorites).toHaveLength(3);
    expect(favorites).toEqual(
      expect.arrayContaining([
        { userId: ann, personGroupId: ids.mom },
        { userId: admin, personGroupId: ids.kim },
        { userId: bob, personGroupId: ids.bobOnly },
      ]),
    );

    // the report names every fold, and what was only left for review
    const report = await db
      .selectFrom('family_person_fold_report')
      .select(['action', 'keptPersonGroupId', 'otherPersonGroupId', 'facesMoved'])
      .execute();
    expect(report.filter((row) => row.action === 'folded')).toHaveLength(2);
    expect(report).toContainEqual({
      action: 'folded',
      keptPersonGroupId: ids.mom,
      otherPersonGroupId: ids.momCopy,
      facesMoved: 0,
    });
    expect(report).toContainEqual({
      action: 'folded',
      keptPersonGroupId: ids.kim,
      otherPersonGroupId: ids.kim2,
      facesMoved: 1,
    });
    const review = report.filter((row) => row.action === 'review').map((row) => row.otherPersonGroupId);
    expect(review).toHaveLength(2);
    expect(review).toEqual(expect.arrayContaining([ids.sam2, ids.rel2]));

    // one scope for everyone; the old record tables are gone
    const clusters = await db.selectFrom('user').select('clusterGroupId').distinct().execute();
    expect(clusters).toEqual([{ clusterGroupId: scope }]);
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('person', 'person_user', 'person_audit', 'person_group_audit', 'cluster_group_request')`.execute(
      db,
    );
    expect(tables.rows).toEqual([]);

    // the folded copy's picture file is listed for deletion by a job
    const cleanup = await db
      .selectFrom('system_metadata')
      .select('value')
      .where('key', '=', 'family-person-file-cleanup' as any)
      .executeTakeFirstOrThrow();
    expect((cleanup.value as { paths: string[] }).paths).toContain('/thumbs/mom-copy.jpeg');
  });
});
