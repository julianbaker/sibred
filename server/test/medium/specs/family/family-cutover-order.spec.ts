/* eslint-disable unicorn/no-await-expression-member */
import { Kysely, sql } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
The supported cutover (family/cutover.md): the family exists before the upgrade to the version with the people
migration. The migrations of one start run in one transaction, so a refusal by the people migration also undoes the
family tables the same start created; there is no "stop, set up, resume". This rehearses both sides on a database
that is a stock one with people.
*/

const LAST_STOCK = '1792568637987-AddAssetOwnerIdUpdateIdIndex';
const BEFORE_PEOPLE = '1795690000000-FamilyAccessAllMembers';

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

const freshDatabase = async () => {
  await db?.destroy();
  db = await getKyselyDB();
  await sql`DROP SCHEMA public CASCADE`.execute(db).catch(() => {});
  await sql`CREATE SCHEMA public`.execute(db);
};

/** Two accounts and a named, starred, hidden person, as a stock server holds them. */
const seedStockPeople = async () => {
  const scope = randomUUID();
  const group = randomUUID();
  const hiddenGroup = randomUUID();
  const admin = randomUUID();
  const relative = randomUUID();
  await sql`INSERT INTO "cluster_group" ("id") VALUES (${scope})`.execute(db);
  await sql`INSERT INTO "user" ("id", "email", "name", "isAdmin", "clusterGroupId") VALUES
    (${admin}, 'admin@test.com', 'Admin', true, ${scope}), (${relative}, 'relative@test.com', 'Relative', false, ${scope})`.execute(
    db,
  );
  await sql`INSERT INTO "person_group" ("id", "clusterGroupId") VALUES (${group}, ${scope}), (${hiddenGroup}, ${scope})`.execute(
    db,
  );
  await sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "birthDate", "isFavorite") VALUES (${admin}, ${group}, 'Mom', '1960-01-01', true)`.execute(
    db,
  );
  await sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "isHidden") VALUES (${admin}, ${hiddenGroup}, 'Shy', true)`.execute(
    db,
  );
  return { admin };
};

beforeAll(() => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
});

afterAll(async () => {
  delete process.env.IMMICH_FAMILY_ENABLED;
  await db?.destroy();
});

describe('cutover of a stock server that has people', () => {
  it('refuses without a family, and the whole start rolls back, family tables included', async () => {
    await freshDatabase();
    expect((await migrator().migrateTo(LAST_STOCK)).error).toBeUndefined();
    await seedStockPeople();

    // the real runner, as the server starts it: every pending migration, one transaction
    const stopped = await migrator().migrateToLatest();
    expect(stopped.error).toEqual(
      expect.objectContaining({ message: expect.stringContaining('Upgrade to the version before this one') }),
    );
    expect((stopped.error as Error).message).toContain('family/cutover.md');

    // nothing of that start remains: no family tables for family-setup to use, still at the stock schema
    const tables = await sql<{ table_name: string }>`SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('family', 'family_member', 'family_person')`.execute(db);
    expect(tables.rows).toEqual([]);
    const applied = await db
      .selectFrom('kysely_migrations' as never)
      .select('name' as never)
      .orderBy('name' as never, 'desc')
      .limit(1)
      .execute();
    expect(applied).toEqual([{ name: LAST_STOCK }]);
    expect(await sql`SELECT count(*) AS n FROM "person"`.execute(db)).toEqual(
      expect.objectContaining({ rows: [{ n: 2 }] }),
    );
  }, 120_000);

  it('succeeds when the family is set up on the previous version first, and keeps the names', async () => {
    await freshDatabase();
    expect((await migrator().migrateTo(BEFORE_PEOPLE)).error).toBeUndefined();
    const { admin } = await seedStockPeople();

    // on the version before this one: family-setup, then family-add-member
    const { sut } = newMediumService(FamilyService, {
      database: db,
      real: [
        AccessRepository,
        AlbumRepository,
        ClusterGroupRepository,
        FamilyRepository,
        PersonRepository,
        UserRepository,
      ],
      mock: [LoggingRepository, EventRepository, WebsocketRepository, JobRepository],
    });
    await sut.setupFromCli({ email: 'admin@test.com', name: 'Test family' });
    await sut.addMemberFromCli({ email: 'relative@test.com', role: FamilyRole.Member });

    // then the upgrade
    expect((await migrator().migrateToLatest()).error).toBeUndefined();
    expect(
      await db.selectFrom('family_person').select(['name', 'birthDate', 'isHidden']).orderBy('name').execute(),
    ).toEqual([
      { name: 'Mom', birthDate: '1960-01-01', isHidden: false },
      { name: 'Shy', birthDate: null, isHidden: true },
    ]);
    expect(await db.selectFrom('family_person_favorite').select('userId').execute()).toEqual([{ userId: admin }]);
  }, 120_000);

  it('proceeds on a fresh server with no people at all', async () => {
    await freshDatabase();
    expect((await migrator().migrateTo(LAST_STOCK)).error).toBeUndefined();
    expect((await migrator().migrateToLatest()).error).toBeUndefined();
  }, 120_000);
});

describe('a family that already exists when the people migration runs', () => {
  it('fills only records nothing has edited, so a name a member cleared stays empty', async () => {
    // a new database, so no connection holds types of the one dropped
    await db.destroy();
    db = await getKyselyDB();
    await sql`DROP SCHEMA public CASCADE`.execute(db).catch(() => {});
    await sql`CREATE SCHEMA public`.execute(db);
    expect((await migrator().migrateTo(BEFORE_PEOPLE)).error).toBeUndefined();
    const scope = randomUUID();
    const admin = randomUUID();
    const family = randomUUID();
    const [dad, gran, edited] = [randomUUID(), randomUUID(), randomUUID()];
    await sql`INSERT INTO "cluster_group" ("id") VALUES (${scope})`.execute(db);
    await sql`INSERT INTO "user" ("id", "email", "name", "isAdmin", "clusterGroupId") VALUES (${admin}, 'a@test.com', 'Admin', true, ${scope})`.execute(
      db,
    );
    await sql`INSERT INTO "family" ("id", "clusterGroupId") VALUES (${family}, ${scope})`.execute(db);
    await sql`INSERT INTO "family_member" ("userId", "familyId", "role") VALUES (${admin}, ${family}, 'admin')`.execute(
      db,
    );
    for (const id of [dad, gran, edited]) {
      await sql`INSERT INTO "person_group" ("id", "clusterGroupId") VALUES (${id}, ${scope})`.execute(db);
    }
    await sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "isHidden") VALUES
      (${admin}, ${dad}, 'Dad', false), (${admin}, ${gran}, 'Gran', true), (${admin}, ${edited}, 'Old Name', false)`.execute(
      db,
    );
    // the records the family setup made: empty. One of them was then edited by a member who cleared the name.
    await sql`INSERT INTO "family_person" ("personGroupId", "familyId") VALUES (${dad}, ${family}), (${gran}, ${family}), (${edited}, ${family})`.execute(
      db,
    );
    await sql`UPDATE "family_person" SET "name" = '', "updatedById" = ${admin} WHERE "personGroupId" = ${edited}`.execute(
      db,
    );

    // more accounts and groups: names that disagree, a date only the other copy has, equal copies, a group with no record
    const [u2, u3] = [randomUUID(), randomUUID()];
    await sql`INSERT INTO "user" ("id", "email", "name", "isAdmin", "clusterGroupId") VALUES
      (${u2}, 'u2@test.com', 'U2', false, ${scope}), (${u3}, 'u3@test.com', 'U3', false, ${scope})`.execute(db);
    await sql`INSERT INTO "family_member" ("userId", "familyId", "role") VALUES (${u2}, ${family}, 'member'), (${u3}, ${family}, 'member')`.execute(
      db,
    );
    const [mom, tie, ins] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [mom, tie, ins]) {
      await sql`INSERT INTO "person_group" ("id", "clusterGroupId") VALUES (${id}, ${scope})`.execute(db);
    }
    await sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "birthDate") VALUES
      (${admin}, ${mom}, 'Mom', NULL), (${u2}, ${mom}, 'Mother', '1960-01-01'),
      (${u3}, ${tie}, 'Beta', NULL), (${u2}, ${tie}, 'Alpha', NULL),
      (${admin}, ${ins}, 'Ann', NULL), (${u2}, ${ins}, 'Anna', NULL)`.execute(db);
    await sql`INSERT INTO "family_person" ("personGroupId", "familyId") VALUES (${mom}, ${family}), (${tie}, ${family})`.execute(
      db,
    );

    expect((await migrator().migrateToLatest()).error).toBeUndefined();

    const people = await db.selectFrom('family_person').select(['personGroupId', 'name', 'birthDate']).execute();
    const person = (id: string) => people.find((row) => row.personGroupId === id);
    // the administrator's name wins, the date comes from the copy that has one
    expect(person(mom)).toEqual(expect.objectContaining({ name: 'Mom', birthDate: '1960-01-01' }));
    // nothing separates the copies but the owner: the lowest owner id wins, every time
    expect(person(tie)?.name).toBe(u2 < u3 ? 'Alpha' : 'Beta');
    expect(person(ins)?.name).toBe('Ann');
    const conflicts = await db
      .selectFrom('family_person_fold_report')
      .select(['keptPersonGroupId', 'detail'])
      .where('action', '=', 'name conflict')
      .execute();
    expect(conflicts.map((row) => row.keptPersonGroupId).toSorted()).toEqual([mom, tie, ins].toSorted());
    const forMom = conflicts.find((row) => row.keptPersonGroupId === mom);
    expect(forMom?.detail).toContain('"Mom" (a@test.com)');
    expect(forMom?.detail).toContain('"Mother" (u2@test.com)');
    expect(conflicts.find((row) => row.keptPersonGroupId === ins)?.detail).toContain('"Anna" (u2@test.com)');

    const rows = await db.selectFrom('family_person').select(['personGroupId', 'name', 'isHidden']).execute();
    const byId = new Map(rows.map((row) => [row.personGroupId, row]));
    expect(byId.get(dad)).toEqual(expect.objectContaining({ name: 'Dad', isHidden: false }));
    expect(byId.get(gran)).toEqual(expect.objectContaining({ name: 'Gran', isHidden: true }));
    expect(byId.get(edited)).toEqual(expect.objectContaining({ name: '', isHidden: false }));
  }, 120_000);
});
