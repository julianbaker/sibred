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
The documented cutover of a stock server (family/cutover.md): the family migrations run when the server starts, and
the one that makes people the family's refuses to run on a server that has named people but no family. So the
sequence is: start (the server stops at that migration with a message), create the family and add the accounts,
start again. This rehearses it on a database that is a stock one with named people.
*/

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

beforeAll(async () => {
  db = await getKyselyDB();
  await sql`DROP SCHEMA public CASCADE`.execute(db).catch(() => {});
  await sql`CREATE SCHEMA public`.execute(db);
});

describe('cutover of a stock server that has named people', () => {
  it('stops at the people migration until the family exists, then succeeds after family-setup and family-add-member', async () => {
    // a stock database: two accounts, one of them with a named person (as before the fork)
    const first = await migrator().migrateTo(BEFORE_PEOPLE);
    expect(first.error).toBeUndefined();
    const scope = randomUUID();
    const group = randomUUID();
    const admin = randomUUID();
    const relative = randomUUID();
    await sql`INSERT INTO "cluster_group" ("id") VALUES (${scope})`.execute(db);
    await sql`INSERT INTO "user" ("id", "email", "name", "isAdmin", "clusterGroupId") VALUES
      (${admin}, 'admin@test.com', 'Admin', true, ${scope}), (${relative}, 'relative@test.com', 'Relative', false, ${scope})`.execute(
      db,
    );
    await sql`INSERT INTO "person_group" ("id", "clusterGroupId") VALUES (${group}, ${scope})`.execute(db);
    await sql`INSERT INTO "person" ("ownerId", "personGroupId", "name", "birthDate", "isFavorite") VALUES (${admin}, ${group}, 'Mom', '1960-01-01', true)`.execute(
      db,
    );

    // step 5 of the cutover: the first start stops at the people migration, with a message that says what to do
    const stopped = await migrator().migrateToLatest();
    expect(stopped.error).toEqual(expect.objectContaining({ message: expect.stringContaining('no family yet') }));

    // step 6 and 7: the family is created and the existing account joins (the commands run on the database as it is)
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

    // step 8: the next start finishes, and the person is the family's, with its name
    const finished = await migrator().migrateToLatest();
    expect(finished.error).toBeUndefined();
    expect(await db.selectFrom('family_person').select(['name', 'birthDate']).execute()).toEqual([
      { name: 'Mom', birthDate: '1960-01-01' },
    ]);
    expect(await db.selectFrom('family_person_favorite').select('userId').execute()).toEqual([{ userId: admin }]);
  }, 120_000);
});
