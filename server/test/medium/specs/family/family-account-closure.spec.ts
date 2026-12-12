/* eslint-disable unicorn/no-await-expression-member */
import { hash } from 'bcrypt';
import { Kysely } from 'kysely';
import { StorageCore } from 'src/cores/storage.core.js';
import { AlbumUserRole, JobName, Permission, UserMetadataKey, UserStatus } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ApiKeyRepository } from 'src/repositories/api-key.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TelemetryRepository } from 'src/repositories/telemetry.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { AuthService } from 'src/services/auth.service.js';
import { UserAdminService } from 'src/services/user-admin.service.js';
import { UserService } from 'src/services/user.service.js';
import { checkAccess } from 'src/utils/access.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
Delete Account (and Administration's user delete) on a family server keeps the person's uploads with the family:
after the server's delay the account is closed, not purged. It can never sign in, its personal data is gone, its
photos, files and faces stay readable by the family, published albums stay published (now managed by an admin)
and private albums are deleted. Restore before the delay still works.
*/

let defaultDatabase: Kysely<DB>;

const PASSWORD = 'a-good-password';
const DAY = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  StorageCore.setMediaLocation('/data');
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  await defaultDatabase.deleteFrom('family').execute();
});

const setup = () => {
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
    mock: [LoggingRepository, EventRepository, WebsocketRepository, JobRepository],
  });
  family.ctx.getMock(EventRepository).emit.mockResolvedValue();
  family.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  family.ctx.getMock(WebsocketRepository).disconnectUser.mockReturnValue();

  const users = newMediumService(UserService, {
    database: defaultDatabase,
    real: [
      AlbumRepository,
      ClusterGroupRepository,
      ConfigRepository,
      CryptoRepository,
      FamilyRepository,
      SystemMetadataRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, JobRepository, EventRepository, StorageRepository, WebsocketRepository],
  });
  users.ctx.getMock(EventRepository).emit.mockResolvedValue();
  users.ctx.getMock(StorageRepository).unlinkDir.mockResolvedValue();
  users.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  users.ctx.getMock(WebsocketRepository).disconnectUser.mockReturnValue();

  const admin = newMediumService(UserAdminService, {
    database: defaultDatabase,
    real: [
      AlbumRepository,
      AssetRepository,
      ClusterGroupRepository,
      CryptoRepository,
      FamilyRepository,
      SessionRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, JobRepository, EventRepository],
  });
  admin.ctx.getMock(EventRepository).emit.mockResolvedValue();
  admin.ctx.getMock(JobRepository).queue.mockResolvedValue();

  const auth = newMediumService(AuthService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      ApiKeyRepository,
      ClusterGroupRepository,
      ConfigRepository,
      CryptoRepository,
      DatabaseRepository,
      FamilyRepository,
      SessionRepository,
      SystemMetadataRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, StorageRepository, EventRepository, TelemetryRepository],
  });

  return {
    family: family.sut,
    ctx: family.ctx,
    users: users.sut,
    usersCtx: users.ctx,
    storage: users.ctx.getMock(StorageRepository),
    userAdmin: admin.sut,
    auth: auth.sut,
    authCtx: auth.ctx,
    access: family.ctx.get(AccessRepository),
    familyRepository: family.ctx.get(FamilyRepository),
  };
};

type Setup = ReturnType<typeof setup>;

/**
An admin, a second admin, the member who will leave (with a real password), and another member. The leaving member
has uploads with a face on one, a private and a published album, and everything personal.
*/
const newFamily = async (s: Setup) => {
  const { user: admin } = await s.ctx.newUser({ isAdmin: true });
  const { user: admin2 } = await s.ctx.newUser();
  const { user: leaver } = await s.ctx.newUser({ password: await hash(PASSWORD, 4), name: 'Grandpa Joe' });
  const { user: other } = await s.ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await s.family.create(adminAuth, {});
  await s.family.addMember(adminAuth, { userId: admin2.id, role: FamilyRole.Admin });
  await s.family.addMember(adminAuth, { userId: leaver.id, role: FamilyRole.Member });
  await s.family.addMember(adminAuth, { userId: other.id, role: FamilyRole.Member });

  const { asset } = await s.ctx.newAsset({ ownerId: leaver.id });
  await s.ctx.newExif({ assetId: asset.id, fileSizeInByte: 1000 });
  const familyId = (await s.familyRepository.getMembership(admin.id))!.familyId;
  const { person } = await s.ctx.newPerson({ familyId, name: 'Grandpa' });
  const { assetFace } = await s.ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });

  const { album: privateAlbum } = await s.ctx.newAlbum({ ownerId: leaver.id }, [asset.id]);
  const { album: publishedAlbum } = await s.ctx.newAlbum({ ownerId: leaver.id }, [asset.id]);
  await defaultDatabase
    .insertInto('family_album')
    .values({ albumId: publishedAlbum.id, publishedAt: new Date(), publishedBy: leaver.id })
    .execute();
  // the second admin edits the published album already: the owner row replaces that row
  await s.ctx.newAlbumUser({ albumId: publishedAlbum.id, userId: admin2.id, role: AlbumUserRole.Editor });
  // the leaver edits somebody else's album
  const { album: otherAlbum } = await s.ctx.newAlbum({ ownerId: other.id });
  await s.ctx.newAlbumUser({ albumId: otherAlbum.id, userId: leaver.id, role: AlbumUserRole.Editor });

  // personal things, and the family's history that stays
  const { session } = await s.ctx.newSession({ userId: leaver.id });
  await s.ctx.get(ApiKeyRepository).create({
    key: Buffer.from('closure-test-key'),
    name: 'test key',
    userId: leaver.id,
    permissions: [Permission.All],
  });
  await defaultDatabase.insertInto('family_asset_favorite').values({ userId: leaver.id, assetId: asset.id }).execute();
  await s.ctx.newPersonFavorite({ userId: leaver.id, personGroupId: person.personGroupId });
  await defaultDatabase
    .insertInto('user_metadata')
    .values({ userId: leaver.id, key: UserMetadataKey.Preferences, value: { memories: { enabled: false } } as never })
    .execute();
  await defaultDatabase
    .insertInto('family_comment')
    .values({ familyId, assetId: asset.id, userId: leaver.id, text: 'Lovely day' })
    .execute();
  await defaultDatabase.insertInto('family_asset_like').values({ userId: other.id, assetId: asset.id }).execute();
  await defaultDatabase.insertInto('family_asset_like').values({ userId: leaver.id, assetId: asset.id }).execute();

  return {
    admin,
    admin2,
    leaver,
    other,
    adminAuth,
    admin2Auth: factory.auth({ user: admin2 }),
    otherAuth: factory.auth({ user: other }),
    asset,
    assetFace,
    person,
    privateAlbum,
    publishedAlbum,
    otherAlbum,
    session,
    familyId,
  };
};

/** Delete Account as a family admin starts it, then the server's delay passes and the purge job runs. */
const deleteAccountAndWait = async (s: Setup, f: Awaited<ReturnType<typeof newFamily>>) => {
  await s.family.removeMember(f.adminAuth, f.leaver.id);
  await s.family.deleteMemberAccount(f.adminAuth, f.leaver.id);
  await ageDeletion(f.leaver.id);
  await s.users.handleUserDelete({ id: f.leaver.id });
};

const ageDeletion = (userId: string) =>
  defaultDatabase
    .updateTable('user')
    .set({ deletedAt: new Date(Date.now() - 10 * DAY) })
    .where('id', '=', userId)
    .execute();

const account = (userId: string) =>
  defaultDatabase.selectFrom('user').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();

const count = async (
  table: 'session' | 'api_key' | 'user_metadata' | 'family_asset_favorite' | 'family_person_favorite',
  userId: string,
) => (await defaultDatabase.selectFrom(table).select('userId').where('userId', '=', userId).execute()).length;

const canRead = async (s: Setup, auth: ReturnType<typeof factory.auth>, assetId: string) =>
  (await checkAccess(s.access, { auth, permission: Permission.AssetRead, ids: [assetId] })).has(assetId);

describe('Delete Account closes the account after the delay and keeps the uploads with the family', () => {
  it('keeps the uploads readable by every current member, with their faces and file records', async () => {
    const s = setup();
    const f = await newFamily(s);

    await deleteAccountAndWait(s, f);

    const row = await defaultDatabase
      .selectFrom('asset')
      .selectAll()
      .where('id', '=', f.asset.id)
      .executeTakeFirstOrThrow();
    expect(row.ownerId).toBe(f.leaver.id);
    expect(row.deletedAt).toBeNull();
    expect(await canRead(s, f.otherAuth, f.asset.id)).toBe(true);
    expect(await canRead(s, f.admin2Auth, f.asset.id)).toBe(true);
    expect(await canRead(s, f.adminAuth, f.asset.id)).toBe(true);
    // the face is still on the photo, still the family's person
    const face = await defaultDatabase
      .selectFrom('asset_face')
      .select(['personGroupId', 'deletedAt'])
      .where('id', '=', f.assetFace.id)
      .executeTakeFirstOrThrow();
    expect(face).toEqual({ personGroupId: f.person.personGroupId, deletedAt: null });
    expect(
      await defaultDatabase
        .selectFrom('family_person')
        .select('name')
        .where('personGroupId', '=', f.person.personGroupId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ name: 'Grandpa' });
  });

  it('removes only the profile picture folder from disk: the photos and their files stay', async () => {
    const s = setup();
    const f = await newFamily(s);

    await deleteAccountAndWait(s, f);

    const removed = s.storage.unlinkDir.mock.calls.map(([folder]) => folder);
    expect(removed).toEqual([expect.stringContaining(`/profile/${f.leaver.id}`)]);
  });

  it('can never sign in again, and the email can be used for a new account', async () => {
    const s = setup();
    const f = await newFamily(s);
    const before = await account(f.leaver.id);

    await deleteAccountAndWait(s, f);

    const closed = await account(f.leaver.id);
    expect(closed.status).toBe(UserStatus.Closed);
    expect(closed.deletedAt).toBeInstanceOf(Date);
    expect([closed.password, closed.pinCode, closed.oauthId, closed.isAdmin]).toEqual([null, null, null, false]);
    expect(closed.email).not.toBe(before.email);
    await expect(
      s.auth.login({ email: before.email, password: PASSWORD }, mediumFactory.loginDetails()),
    ).rejects.toThrow('Incorrect email or password');
    await expect(
      s.auth.login({ email: closed.email, password: PASSWORD }, mediumFactory.loginDetails()),
    ).rejects.toThrow('Incorrect email or password');
    // the address is free: a new account takes it
    const { user: reborn } = await s.ctx.newUser({ email: before.email });
    expect(reborn.email).toBe(before.email);
  });

  it('is shown as a former member where it names who uploaded', async () => {
    const s = setup();
    const f = await newFamily(s);

    await deleteAccountAndWait(s, f);

    expect((await account(f.leaver.id)).name).toBe('Former member');
  });

  it('drops sessions, API keys, preferences, bookmarks and person stars, and keeps likes and comments', async () => {
    const s = setup();
    const f = await newFamily(s);
    expect(await count('session', f.leaver.id)).toBe(1);

    await deleteAccountAndWait(s, f);

    for (const table of [
      'session',
      'api_key',
      'user_metadata',
      'family_asset_favorite',
      'family_person_favorite',
    ] as const) {
      expect(await count(table, f.leaver.id)).toBe(0);
    }
    expect(
      await defaultDatabase.selectFrom('family_comment').select('text').where('userId', '=', f.leaver.id).execute(),
    ).toEqual([{ text: 'Lovely day' }]);
    expect(
      (
        await defaultDatabase
          .selectFrom('family_asset_like')
          .select('userId')
          .where('assetId', '=', f.asset.id)
          .execute()
      )
        .map(({ userId }) => userId)
        .toSorted(),
    ).toEqual([f.leaver.id, f.other.id].toSorted());
  });

  it('deletes private albums, keeps published ones published and gives them to the admin who deleted the account', async () => {
    const s = setup();
    const f = await newFamily(s);
    // the second admin starts it, so they get the album even though the first admin is older
    await s.family.removeMember(f.adminAuth, f.leaver.id);
    await s.family.deleteMemberAccount(f.admin2Auth, f.leaver.id);
    await ageDeletion(f.leaver.id);

    await s.users.handleUserDelete({ id: f.leaver.id });

    expect(
      await defaultDatabase.selectFrom('album').select('id').where('id', '=', f.privateAlbum.id).execute(),
    ).toEqual([]);
    const published = await defaultDatabase
      .selectFrom('album')
      .select('deletedAt')
      .where('id', '=', f.publishedAlbum.id)
      .executeTakeFirstOrThrow();
    expect(published.deletedAt).toBeNull();
    expect(
      await defaultDatabase
        .selectFrom('family_album')
        .select('publishedAt')
        .where('albumId', '=', f.publishedAlbum.id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ publishedAt: expect.any(Date) });
    expect(
      await defaultDatabase
        .selectFrom('album_user')
        .select(['userId', 'role'])
        .where('albumId', '=', f.publishedAlbum.id)
        .execute(),
    ).toEqual([{ userId: f.admin2.id, role: AlbumUserRole.Owner }]);
    // the photos are still in it, and their place on someone else's album is gone
    expect(
      await defaultDatabase
        .selectFrom('album_asset')
        .select('assetId')
        .where('albumId', '=', f.publishedAlbum.id)
        .execute(),
    ).toEqual([{ assetId: f.asset.id }]);
    expect(
      await defaultDatabase.selectFrom('album_user').select('userId').where('albumId', '=', f.otherAlbum.id).execute(),
    ).toEqual([{ userId: f.other.id }]);
  });

  it('leaves the removed list, cannot be restored or deleted again, and is recorded in the history', async () => {
    const s = setup();
    const f = await newFamily(s);

    await deleteAccountAndWait(s, f);

    const family = await s.family.getMyFamily(f.adminAuth);
    expect(family.removedMembers).toEqual([]);
    expect(family.members.map(({ userId }) => userId)).not.toContain(f.leaver.id);
    await expect(s.family.restoreMember(f.adminAuth, f.leaver.id)).rejects.toThrow('cannot be restored');
    await expect(s.family.deleteMemberAccount(f.adminAuth, f.leaver.id)).rejects.toThrow('cannot be restored');
    const history = await s.family.getHistory(f.adminAuth, { take: 5, skip: 0 });
    expect(history).toContainEqual(expect.objectContaining({ action: 'member.account-close', entityId: f.leaver.id }));
    // closing is final: the daily check does not queue it again, and a second run changes nothing
    s.usersCtx.getMock(JobRepository).queueAll.mockResolvedValue();
    await s.users.handleUserDeleteCheck();
    expect(s.usersCtx.getMock(JobRepository).queueAll).toHaveBeenCalledWith(
      expect.not.arrayContaining([{ name: JobName.UserDelete, data: { id: f.leaver.id } }]),
    );
    s.storage.unlinkDir.mockClear();
    await s.users.handleUserDelete({ id: f.leaver.id, force: true });
    expect((await account(f.leaver.id)).status).toBe(UserStatus.Closed);
  });

  it('waits for the delay, and Restore before then brings everything back', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.family.removeMember(f.adminAuth, f.leaver.id);
    await s.family.deleteMemberAccount(f.adminAuth, f.leaver.id);

    // not yet old enough: nothing happens
    await s.users.handleUserDelete({ id: f.leaver.id });
    expect((await account(f.leaver.id)).status).toBe(UserStatus.Deleted);
    expect(s.storage.unlinkDir).not.toHaveBeenCalled();
    // the published album stays readable during the wait; only the private one is hidden
    const during = await defaultDatabase
      .selectFrom('album')
      .select(['id', 'deletedAt'])
      .where('id', 'in', [f.privateAlbum.id, f.publishedAlbum.id])
      .execute();
    expect(during.find(({ id }) => id === f.publishedAlbum.id)!.deletedAt).toBeNull();
    expect(during.find(({ id }) => id === f.privateAlbum.id)!.deletedAt).toBeInstanceOf(Date);

    await s.family.restoreMember(f.adminAuth, f.leaver.id);

    const restored = await account(f.leaver.id);
    expect([restored.status, restored.deletedAt, restored.name]).toEqual([UserStatus.Active, null, 'Grandpa Joe']);
    expect(await count('session', f.leaver.id)).toBe(0);
    await expect(
      s.auth.login({ email: restored.email, password: PASSWORD }, mediumFactory.loginDetails()),
    ).resolves.toEqual(expect.objectContaining({ userId: f.leaver.id }));
    expect(await count('family_asset_favorite', f.leaver.id)).toBe(1);
    expect(
      (
        await defaultDatabase
          .selectFrom('album')
          .select('deletedAt')
          .where('id', '=', f.privateAlbum.id)
          .executeTakeFirstOrThrow()
      ).deletedAt,
    ).toBeNull();
  });
});

describe("Administration's user delete closes the account the same way", () => {
  it('after the delay: a current member who is deleted keeps their uploads with the family', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = factory.auth({ user: { ...f.admin, isAdmin: true } });

    await s.userAdmin.delete(serverAdmin, f.leaver.id, {});
    // signed out at once, photos still there
    expect((await account(f.leaver.id)).status).toBe(UserStatus.Deleted);
    await ageDeletion(f.leaver.id);
    await s.users.handleUserDelete({ id: f.leaver.id });

    const closed = await account(f.leaver.id);
    expect([closed.status, closed.name, closed.password]).toEqual([UserStatus.Closed, 'Former member', null]);
    expect(await canRead(s, f.otherAuth, f.asset.id)).toBe(true);
    expect(
      await defaultDatabase.selectFrom('album').select('id').where('id', '=', f.privateAlbum.id).execute(),
    ).toEqual([]);
    // no admin started a Delete Account: the oldest current family admin gets the published album
    expect(
      await defaultDatabase
        .selectFrom('album_user')
        .select(['userId', 'role'])
        .where('albumId', '=', f.publishedAlbum.id)
        .execute(),
    ).toEqual(expect.arrayContaining([{ userId: f.admin.id, role: AlbumUserRole.Owner }]));
    const member = await defaultDatabase
      .selectFrom('family_member')
      .select('removedAt')
      .where('userId', '=', f.leaver.id)
      .executeTakeFirstOrThrow();
    expect(member.removedAt).toBeInstanceOf(Date);
    // the open pages of a member who was still signed in are told
    expect(await count('session', f.leaver.id)).toBe(0);
    await expect(s.userAdmin.restore(serverAdmin, f.leaver.id)).rejects.toThrow('cannot be restored');
  });

  it('a forced delete closes it at once', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = factory.auth({ user: { ...f.admin, isAdmin: true } });

    await s.userAdmin.delete(serverAdmin, f.leaver.id, { force: true });
    await s.users.handleUserDelete({ id: f.leaver.id, force: true });

    expect((await account(f.leaver.id)).status).toBe(UserStatus.Closed);
    expect(await canRead(s, f.otherAuth, f.asset.id)).toBe(true);
  });

  it('refuses to delete the last family admin', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.family.updateMember(f.adminAuth, f.admin2.id, { role: FamilyRole.Member });

    // the only family admin left is the first one
    const { user: stranger } = await s.ctx.newUser({ isAdmin: true });
    await expect(
      s.userAdmin.delete(factory.auth({ user: { ...stranger, isAdmin: true } }), f.admin.id, {}),
    ).rejects.toThrow('at least one admin');
  });
});

describe('an account that belongs to no family', () => {
  it('is purged the stock way: the user row and its folders go', async () => {
    const s = setup();
    const { user: loner } = await s.ctx.newUser();
    // forced: no delay
    await defaultDatabase
      .updateTable('user')
      .set({ deletedAt: new Date(), status: UserStatus.Removing })
      .where('id', '=', loner.id)
      .execute();
    await s.users.handleUserDelete({ id: loner.id, force: true });

    expect(await defaultDatabase.selectFrom('user').select('id').where('id', '=', loner.id).execute()).toEqual([]);
    expect(s.storage.unlinkDir).toHaveBeenCalledTimes(5);
  });
});
