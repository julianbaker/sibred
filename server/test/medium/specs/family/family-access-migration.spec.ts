/* eslint-disable unicorn/no-await-expression-member */
import { Kysely, sql } from 'kysely';
import { AlbumUserRole } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { down, up } from 'src/schema/migrations/1795690000000-FamilyAccessAllMembers.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe('FamilyAccessAllMembers migration', () => {
  it('takes back the family’s sharing and keeps what people chose', async () => {
    process.env.IMMICH_FAMILY_ENABLED = 'true';
    await defaultDatabase.deleteFrom('family').execute();
    const family = newMediumService(FamilyService, {
      database: defaultDatabase,
      real: [
        AccessRepository,
        AlbumRepository,
        ClusterGroupRepository,
        FamilyRepository,
        PersonRepository,
        UserRepository,
      ],
      mock: [LoggingRepository, EventRepository],
    });
    const { ctx } = family;
    const { user: admin } = await ctx.newUser({ isAdmin: true });
    const { user: ann } = await ctx.newUser();
    const { user: bob } = await ctx.newUser();
    const { user: outsider } = await ctx.newUser();
    const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
    await family.sut.create(adminAuth, {});
    await family.sut.addMember(adminAuth, { userId: ann.id, role: FamilyRole.Member });
    await family.sut.addMember(adminAuth, { userId: bob.id, role: FamilyRole.Member });

    // the state before the migration: the two record tables exist (down recreates them, empty)
    await down(defaultDatabase);
    await defaultDatabase.deleteFrom('partner').execute();

    const { album: managed } = await ctx.newAlbum({ ownerId: ann.id });
    const { album: unrecorded } = await ctx.newAlbum({ ownerId: ann.id });
    const { album: promoted } = await ctx.newAlbum({ ownerId: ann.id });
    const { album: outsiders } = await ctx.newAlbum({ ownerId: outsider.id });
    await ctx.newAlbumUser({ albumId: managed.id, userId: bob.id, role: AlbumUserRole.Viewer });
    await ctx.newAlbumUser({ albumId: unrecorded.id, userId: admin.id, role: AlbumUserRole.Viewer });
    await ctx.newAlbumUser({ albumId: promoted.id, userId: bob.id, role: AlbumUserRole.Editor });
    await ctx.newAlbumUser({ albumId: outsiders.id, userId: bob.id, role: AlbumUserRole.Viewer });
    await sql`INSERT INTO "family_album_grant" ("albumId", "userId", "previousRole") VALUES (${managed.id}, ${bob.id}, NULL), (${promoted.id}, ${bob.id}, NULL)`.execute(
      defaultDatabase,
    );
    await ctx.newPartner({ sharedById: ann.id, sharedWithId: bob.id });
    await sql`INSERT INTO "family_partner_grant" ("sharedById", "sharedWithId", "previousInTimeline") VALUES (${ann.id}, ${bob.id}, NULL)`.execute(
      defaultDatabase,
    );
    await ctx.newPartner({ sharedById: outsider.id, sharedWithId: ann.id });
    const { id: keyId } = await defaultDatabase
      .insertInto('api_key')
      .values({
        name: 'key',
        key: Buffer.from(factory.uuid()),
        userId: ann.id,
        permissions: ['asset.read', 'partner.read', 'partner.create'] as any,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await up(defaultDatabase);

    const roleOf = async (albumId: string, userId: string) =>
      (
        await defaultDatabase
          .selectFrom('album_user')
          .select('role')
          .where('albumId', '=', albumId)
          .where('userId', '=', userId)
          .executeTakeFirst()
      )?.role;
    expect(await roleOf(managed.id, bob.id)).toBeUndefined();
    expect(await roleOf(unrecorded.id, admin.id)).toBeUndefined();
    expect(await roleOf(promoted.id, bob.id)).toBe(AlbumUserRole.Editor);
    expect(await roleOf(promoted.id, ann.id)).toBe(AlbumUserRole.Owner);
    expect(await roleOf(outsiders.id, bob.id)).toBe(AlbumUserRole.Viewer);
    expect(await defaultDatabase.selectFrom('partner').selectAll().execute()).toEqual([]);
    const key = await defaultDatabase
      .selectFrom('api_key')
      .select('permissions')
      .where('id', '=', keyId)
      .executeTakeFirstOrThrow();
    expect(key.permissions).toEqual(['asset.read']);
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables
      WHERE table_name IN ('family_album_grant', 'family_partner_grant')`.execute(defaultDatabase);
    expect(tables.rows).toEqual([]);
  });
});
