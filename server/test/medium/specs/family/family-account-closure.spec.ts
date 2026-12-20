/* eslint-disable unicorn/no-await-expression-member */
import { hash } from 'bcrypt';
import { Kysely } from 'kysely';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetResponseDto } from 'src/dtos/asset-response.dto.js';
import { AlbumUserRole, AssetVisibility, JobName, Permission, UserMetadataKey, UserStatus } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ApiKeyRepository } from 'src/repositories/api-key.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { OcrRepository } from 'src/repositories/ocr.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { SharedLinkAssetRepository } from 'src/repositories/shared-link-asset.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { TelemetryRepository } from 'src/repositories/telemetry.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetService } from 'src/services/asset.service.js';
import { AuthService } from 'src/services/auth.service.js';
import { TagService } from 'src/services/tag.service.js';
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

  const assets = newMediumService(AssetService, {
    database: defaultDatabase,
    real: [
      AssetRepository,
      AssetEditRepository,
      AssetJobRepository,
      AlbumRepository,
      AccessRepository,
      FamilyRepository,
      SharedLinkAssetRepository,
      StackRepository,
      UserRepository,
    ],
    mock: [EventRepository, LoggingRepository, JobRepository, StorageRepository, OcrRepository, WebsocketRepository],
  });

  const tags = newMediumService(TagService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, FamilyRepository, TagRepository],
    mock: [EventRepository, JobRepository, LoggingRepository],
  });
  tags.ctx.getMock(EventRepository).emit.mockResolvedValue();
  tags.ctx.getMock(JobRepository).queue.mockResolvedValue();

  return {
    tags: tags.sut,
    assets: assets.sut,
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

describe('an account with uploads whose family join was cut short and whose deletion is pending', () => {
  it('joins the family as a removed member, closes the normal way, and keeps its uploads', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { user: loner } = await s.ctx.newUser({ name: 'Cut Short' });
    const { asset } = await s.ctx.newAsset({ ownerId: loner.id });
    await s.ctx.newExif({ assetId: asset.id, fileSizeInByte: 500 });
    await defaultDatabase
      .updateTable('user')
      .set({ deletedAt: new Date(Date.now() - 10 * DAY), status: UserStatus.Removing })
      .where('id', '=', loner.id)
      .execute();

    await s.users.handleUserDelete({ id: loner.id, force: true });

    // closed, not purged: the row stays as a former member, sign-in refused, the photo still the family's
    const row = await account(loner.id);
    expect(row.status).toBe(UserStatus.Closed);
    expect(row.name).toBe('Former member');
    const member = await defaultDatabase
      .selectFrom('family_member')
      .select(['familyId', 'removedAt'])
      .where('userId', '=', loner.id)
      .executeTakeFirstOrThrow();
    expect(member.familyId).toBe(f.familyId);
    expect(member.removedAt).not.toBeNull();
    expect(await s.familyRepository.isLoginRefused(loner.id)).toBe(true);
    expect(await canRead(s, f.otherAuth, asset.id)).toBe(true);
    const photo = await defaultDatabase
      .selectFrom('asset')
      .select('deletedAt')
      .where('id', '=', asset.id)
      .executeTakeFirstOrThrow();
    expect(photo.deletedAt).toBeNull();

    // running it again changes nothing (the nightly retry finds a closed account)
    await s.users.handleUserDelete({ id: loner.id, force: true });
    expect((await account(loner.id)).status).toBe(UserStatus.Closed);
  });

  it('is still purged the stock way when it has no uploads', async () => {
    const s = setup();
    await newFamily(s);
    const { user: loner } = await s.ctx.newUser();
    await defaultDatabase
      .updateTable('user')
      .set({ deletedAt: new Date(), status: UserStatus.Removing })
      .where('id', '=', loner.id)
      .execute();

    await s.users.handleUserDelete({ id: loner.id, force: true });

    expect(await defaultDatabase.selectFrom('user').select('id').where('id', '=', loner.id).execute()).toEqual([]);
  });
});

const stranger = async (s: Setup) => {
  const { user } = await s.ctx.newUser({ isAdmin: true });
  return factory.auth({ user: { ...user, isAdmin: true } });
};

describe('the last family admin who can still act', () => {
  it('cannot be left without one by deleting both admins in turn through Administration', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = await stranger(s);

    // the first delete is fine: the other admin stays
    await s.userAdmin.delete(serverAdmin, f.admin2.id, {});
    expect((await account(f.admin2.id)).status).toBe(UserStatus.Deleted);
    // the second would leave nobody: the admin whose deletion is pending no longer counts
    await expect(s.userAdmin.delete(serverAdmin, f.admin.id, {})).rejects.toThrow('at least one admin');
    expect((await account(f.admin.id)).status).toBe(UserStatus.Active);
    await expect(s.userAdmin.delete(serverAdmin, f.admin.id, { force: true })).rejects.toThrow('at least one admin');
  });

  it('cannot be removed or demoted while the other admin is pending deletion', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = await stranger(s);
    await s.userAdmin.delete(serverAdmin, f.admin2.id, {});

    // an Admin is never removed (make them a Member first, P174), and demoting the last one is refused
    await expect(s.familyRepository.removeMemberChecked(f.familyId, f.admin.id, f.admin.id)).resolves.toEqual({
      result: 'admin',
    });
    await expect(
      s.familyRepository.changeMemberRole(f.familyId, f.admin.id, FamilyRole.Member, f.admin.id),
    ).resolves.toEqual({ result: 'last-admin' });
    // and the admin whose deletion is pending can no longer act for the family at all
    await expect(s.familyRepository.removeMemberChecked(f.familyId, f.admin.id, f.admin2.id)).resolves.toEqual({
      result: 'not-admin',
    });
    await expect(
      s.familyRepository.changeMemberRole(f.familyId, f.admin.id, FamilyRole.Member, f.admin2.id),
    ).resolves.toEqual({ result: 'not-admin' });
    // the pending admin is an Admin, so they are made a Member first (P174); then they can be removed
    await expect(s.familyRepository.removeMemberChecked(f.familyId, f.admin2.id, f.admin.id)).resolves.toEqual({
      result: 'admin',
    });
    await expect(
      s.familyRepository.changeMemberRole(f.familyId, f.admin2.id, FamilyRole.Member, f.admin.id),
    ).resolves.toMatchObject({ result: 'changed' });
    await expect(s.familyRepository.removeMemberChecked(f.familyId, f.admin2.id, f.admin.id)).resolves.toMatchObject({
      result: 'removed',
    });
  });

  it('may be deleted again once the pending admin is restored', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = await stranger(s);
    await s.userAdmin.delete(serverAdmin, f.admin2.id, {});
    await s.userAdmin.restore(serverAdmin, f.admin2.id);

    await expect(s.userAdmin.delete(serverAdmin, f.admin.id, {})).resolves.toBeDefined();
  });
});

describe('what a closed account leaves behind', () => {
  it('hands a private album somebody edits to its longest-standing editor, and deletes the ones nobody edits', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album: shared } = await s.ctx.newAlbum({ ownerId: f.leaver.id }, [f.asset.id]);
    await s.ctx.newAlbumUser({ albumId: shared.id, userId: f.admin2.id, role: AlbumUserRole.Editor });
    await s.ctx.newAlbumUser({ albumId: shared.id, userId: f.other.id, role: AlbumUserRole.Editor });
    // other has been on it the longest
    await defaultDatabase
      .updateTable('album_user')
      .set({ createdAt: new Date(Date.now() - 5 * DAY) })
      .where('albumId', '=', shared.id)
      .where('userId', '=', f.other.id)
      .execute();
    await defaultDatabase
      .insertInto('family_comment')
      .values({ familyId: f.familyId, assetId: f.asset.id, userId: f.other.id, text: 'On the album' })
      .execute();
    await s.family.removeMember(f.adminAuth, f.leaver.id);
    await s.family.deleteMemberAccount(f.adminAuth, f.leaver.id);

    // while the deletion waits, the album somebody edits stays visible; the one nobody edits is hidden
    const during = await defaultDatabase
      .selectFrom('album')
      .select(['id', 'deletedAt'])
      .where('id', 'in', [shared.id, f.privateAlbum.id])
      .execute();
    expect(during.find(({ id }) => id === shared.id)!.deletedAt).toBeNull();
    expect(during.find(({ id }) => id === f.privateAlbum.id)!.deletedAt).toBeInstanceOf(Date);

    await ageDeletion(f.leaver.id);
    await s.users.handleUserDelete({ id: f.leaver.id });

    expect(
      await defaultDatabase.selectFrom('album').select('id').where('id', '=', f.privateAlbum.id).execute(),
    ).toEqual([]);
    const kept = await defaultDatabase
      .selectFrom('album')
      .select('deletedAt')
      .where('id', '=', shared.id)
      .executeTakeFirstOrThrow();
    expect(kept.deletedAt).toBeNull();
    expect(
      await defaultDatabase
        .selectFrom('album_user')
        .select(['userId', 'role'])
        .where('albumId', '=', shared.id)
        .execute(),
    ).toEqual(
      expect.arrayContaining([
        { userId: f.admin2.id, role: AlbumUserRole.Editor },
        { userId: f.other.id, role: AlbumUserRole.Owner },
      ]),
    );
    expect(
      await defaultDatabase.selectFrom('album_asset').select('assetId').where('albumId', '=', shared.id).execute(),
    ).toEqual([{ assetId: f.asset.id }]);
    expect(
      await defaultDatabase.selectFrom('family_comment').select('text').where('userId', '=', f.other.id).execute(),
    ).toEqual([{ text: 'On the album' }]);
  });

  it('deletes Locked photos with their video halves, and keeps everything else', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: locked } = await s.ctx.newAsset({ ownerId: f.leaver.id, visibility: AssetVisibility.Locked });
    const jobs = s.usersCtx.getMock(JobRepository);
    jobs.queueAll.mockResolvedValue();

    await deleteAccountAndWait(s, f);

    expect(jobs.queueAll).toHaveBeenCalledWith([
      { name: JobName.AssetDelete, data: { id: locked.id, deleteOnDisk: true } },
    ]);
    // the family's photo is not touched
    expect(await canRead(s, f.otherAuth, f.asset.id)).toBe(true);
    // a second run (the account is closed already) finds the Locked photo again if it was not deleted yet
    jobs.queueAll.mockClear();
    await s.users.handleUserDelete({ id: f.leaver.id, force: true });
    expect(jobs.queueAll).toHaveBeenCalledWith([
      { name: JobName.AssetDelete, data: { id: locked.id, deleteOnDisk: true } },
    ]);
  });

  it('keeps its tags and what is tagged: tags are the family’s', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { tag } = await s.ctx.newTag({ userId: f.leaver.id, value: 'holiday' });
    await s.ctx.newTagAsset({ tagIds: [tag.id], assetIds: [f.asset.id] });

    await deleteAccountAndWait(s, f);

    expect(await defaultDatabase.selectFrom('tag').select(['id', 'userId']).where('id', '=', tag.id).execute()).toEqual(
      [{ id: tag.id, userId: f.leaver.id }],
    );
    expect(
      await defaultDatabase.selectFrom('tag_asset').select('assetId').where('tagId', '=', tag.id).execute(),
    ).toEqual([{ assetId: f.asset.id }]);
  });

  it('is never claimed by the purge job again', async () => {
    const s = setup();
    const f = await newFamily(s);
    await deleteAccountAndWait(s, f);

    await expect(s.usersCtx.get(UserRepository).claimForDeletion(f.leaver.id)).resolves.toBeUndefined();
    expect((await account(f.leaver.id)).status).toBe(UserStatus.Closed);
  });

  it('is named "Former member" in a photo’s response, with a placeholder email (still a valid address) and a neutral avatar color', async () => {
    const s = setup();
    const f = await newFamily(s);
    await deleteAccountAndWait(s, f);

    const response = (await s.assets.get(f.otherAuth, f.asset.id)) as AssetResponseDto;

    expect(response.owner).toMatchObject({
      id: f.leaver.id,
      name: 'Former member',
      email: `closed-${f.leaver.id}@closed.invalid`,
      avatarColor: 'primary',
    });
  });

  it('is not in the Administration user list, and Restore says it was deleted', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = factory.auth({ user: { ...f.admin, isAdmin: true } });
    await deleteAccountAndWait(s, f);

    const listed = await s.userAdmin.search(serverAdmin, { withDeleted: true });

    expect(listed.map(({ id }) => id)).not.toContain(f.leaver.id);
    expect(listed.map(({ id }) => id)).toContain(f.other.id);
    await expect(s.userAdmin.restore(serverAdmin, f.leaver.id)).rejects.toThrow(
      'This account was deleted and cannot be restored',
    );
  });
});

describe('who started an Administration delete', () => {
  it('gets the published albums, when they are a family admin who can still act', async () => {
    const s = setup();
    const f = await newFamily(s);
    // the second admin (younger than the first) deletes the account as a server admin
    const starter = factory.auth({ user: { ...f.admin2, isAdmin: true } });

    await s.userAdmin.delete(starter, f.leaver.id, {});
    await ageDeletion(f.leaver.id);
    await s.users.handleUserDelete({ id: f.leaver.id });

    expect(
      await defaultDatabase
        .selectFrom('album_user')
        .select(['userId', 'role'])
        .where('albumId', '=', f.publishedAlbum.id)
        .execute(),
    ).toEqual([{ userId: f.admin2.id, role: AlbumUserRole.Owner }]);
    expect(await s.family.getHistory(f.adminAuth, { take: 10, skip: 0 })).toContainEqual(
      expect.objectContaining({ action: 'member.delete-account', userId: f.admin2.id, entityId: f.leaver.id }),
    );
  });

  it('is skipped when their own account is pending deletion too: the oldest admin who can act gets them', async () => {
    const s = setup();
    const f = await newFamily(s);
    const starter = factory.auth({ user: { ...f.admin2, isAdmin: true } });
    const { user: other } = await s.ctx.newUser({ isAdmin: true });
    const third = factory.auth({ user: { ...other, isAdmin: true } });

    await s.userAdmin.delete(starter, f.leaver.id, {});
    // the starter themselves is deleted before the account closes
    await s.userAdmin.delete(third, f.admin2.id, {});
    await ageDeletion(f.leaver.id);
    await s.users.handleUserDelete({ id: f.leaver.id });

    expect(
      await defaultDatabase
        .selectFrom('album_user')
        .select(['userId', 'role'])
        .where('albumId', '=', f.publishedAlbum.id)
        .where('role', '=', AlbumUserRole.Owner)
        .execute(),
    ).toEqual([{ userId: f.admin.id, role: AlbumUserRole.Owner }]);
  });
});

describe('closing an account and what was queued for it', () => {
  it('locks the closed account like a removed one, so a queued album mail is dropped at send time', async () => {
    const s = setup();
    const f = await newFamily(s);
    await deleteAccountAndWait(s, f);

    expect(await s.familyRepository.isSignInLocked(f.leaver.id)).toBe(true);
  });

  it('leaves a transferred album with a valid cover: a trashed or hidden cover is replaced, else cleared', async () => {
    const s = setup();
    const f = await newFamily(s);
    // the published album's cover photo is in the trash when the account closes; another live photo is in it
    const { asset: live } = await s.ctx.newAsset({ ownerId: f.leaver.id });
    const { asset: trashed } = await s.ctx.newAsset({ ownerId: f.leaver.id, deletedAt: new Date() });
    await s.ctx.newAlbumAsset({ albumId: f.publishedAlbum.id, assetId: live.id });
    await s.ctx.newAlbumAsset({ albumId: f.publishedAlbum.id, assetId: trashed.id });
    await defaultDatabase
      .updateTable('album')
      .set({ albumThumbnailAssetId: trashed.id })
      .where('id', '=', f.publishedAlbum.id)
      .execute();
    // a private album with an editor whose only cover candidate is hidden
    const { album: shared } = await s.ctx.newAlbum({ ownerId: f.leaver.id });
    const { asset: hidden } = await s.ctx.newAsset({ ownerId: f.leaver.id, visibility: AssetVisibility.Hidden });
    await s.ctx.newAlbumAsset({ albumId: shared.id, assetId: hidden.id });
    await s.ctx.newAlbumUser({ albumId: shared.id, userId: f.other.id, role: AlbumUserRole.Editor });
    await defaultDatabase
      .updateTable('album')
      .set({ albumThumbnailAssetId: hidden.id })
      .where('id', '=', shared.id)
      .execute();

    await deleteAccountAndWait(s, f);

    const cover = (id: string) =>
      defaultDatabase
        .selectFrom('album')
        .select('albumThumbnailAssetId')
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
    const published = (await cover(f.publishedAlbum.id)).albumThumbnailAssetId;
    expect([f.asset.id, live.id]).toContain(published);
    expect((await cover(shared.id)).albumThumbnailAssetId).toBeNull();
  });
});

describe('review round: races and interrupted closing', () => {
  it('two Administration deletes of the only two admins at once leave one of them standing', async () => {
    const s = setup();
    const f = await newFamily(s);
    const serverAdmin = await stranger(s);

    const results = await Promise.allSettled([
      s.userAdmin.delete(serverAdmin, f.admin.id, {}),
      s.userAdmin.delete(serverAdmin, f.admin2.id, {}),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const refused = results.find(({ status }) => status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason)).toContain('at least one admin');
    const live = await defaultDatabase
      .selectFrom('family_member')
      .innerJoin('user', 'user.id', 'family_member.userId')
      .select('family_member.userId')
      .where('family_member.role', '=', FamilyRole.Admin)
      .where('family_member.familyId', '=', f.familyId)
      .where('user.deletedAt', 'is', null)
      .execute();
    expect(live).toHaveLength(1);
  });

  it('finishes a closing that was cut short after it committed: Locked photos and the profile folder, from the nightly check', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: locked } = await s.ctx.newAsset({ ownerId: f.leaver.id, visibility: AssetVisibility.Locked });
    await defaultDatabase
      .updateTable('user')
      .set({ profileImagePath: `/data/profile/${f.leaver.id}/me.jpg` })
      .where('id', '=', f.leaver.id)
      .execute();
    const jobs = s.usersCtx.getMock(JobRepository);
    jobs.queueAll.mockRejectedValueOnce(new Error('queue is down'));

    // the job dies after the closing committed
    await expect(deleteAccountAndWait(s, f)).rejects.toThrow('queue is down');
    const cut = await account(f.leaver.id);
    expect(cut.status).toBe(UserStatus.Closed);
    expect(cut.profileImagePath).not.toBe('');
    expect(s.storage.unlinkDir).not.toHaveBeenCalled();
    expect(await s.familyRepository.getClosedAccountsPendingCleanup()).toContain(f.leaver.id);

    // a retry of the job itself picks the cleanup up (the account is closed already: nothing is claimed again)
    jobs.queueAll.mockResolvedValue();
    await s.users.handleUserDelete({ id: f.leaver.id });

    expect(jobs.queueAll).toHaveBeenCalledWith([
      { name: JobName.AssetDelete, data: { id: locked.id, deleteOnDisk: true } },
    ]);
    expect(s.storage.unlinkDir).toHaveBeenCalledWith(
      expect.stringContaining(`/profile/${f.leaver.id}`),
      expect.anything(),
    );
    expect((await account(f.leaver.id)).profileImagePath).toBe('');
  });

  it('the nightly check also finishes it when the job is never retried', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: locked } = await s.ctx.newAsset({ ownerId: f.leaver.id, visibility: AssetVisibility.Locked });
    await defaultDatabase
      .updateTable('user')
      .set({ profileImagePath: `/data/profile/${f.leaver.id}/me.jpg` })
      .where('id', '=', f.leaver.id)
      .execute();
    const jobs = s.usersCtx.getMock(JobRepository);
    jobs.queueAll.mockRejectedValueOnce(new Error('queue is down'));
    await expect(deleteAccountAndWait(s, f)).rejects.toThrow('queue is down');
    jobs.queueAll.mockClear();
    jobs.queueAll.mockResolvedValue();

    await s.users.handleUserDeleteCheck();

    expect(jobs.queueAll).toHaveBeenCalledWith([
      { name: JobName.AssetDelete, data: { id: locked.id, deleteOnDisk: true } },
    ]);
    // the Locked photo is gone once its job has run; the profile picture's path is cleared
    expect((await account(f.leaver.id)).profileImagePath).toBe('');
  });

  it('never purges an account without a membership row while a family exists and it has uploads: it is closed instead', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { user: lost } = await s.ctx.newUser();
    const { asset } = await s.ctx.newAsset({ ownerId: lost.id });
    await defaultDatabase
      .updateTable('user')
      .set({ status: UserStatus.Deleted, deletedAt: new Date(Date.now() - 10 * DAY) })
      .where('id', '=', lost.id)
      .execute();
    expect(f.familyId).toBeDefined();

    await s.users.handleUserDelete({ id: lost.id });

    expect(await defaultDatabase.selectFrom('asset').select('id').where('id', '=', asset.id).execute()).toHaveLength(1);
    expect(await defaultDatabase.selectFrom('user').select('id').where('id', '=', lost.id).execute()).toHaveLength(1);
    // closed (only its profile folder goes), never purged, and not left waiting to be retried forever
    expect((await account(lost.id)).status).toBe(UserStatus.Closed);
    expect(s.storage.unlinkDir).toHaveBeenCalledTimes(1);
  });
});

describe('tags of a closed account', () => {
  it('stay with the family: every current member lists and uses them, and nobody else’s tags are shared', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { tag } = await s.ctx.newTag({ userId: f.leaver.id, value: 'holiday' });
    const { tag: adminsTag } = await s.ctx.newTag({ userId: f.admin.id, value: 'private-to-admin' });
    const { asset: otherAsset } = await s.ctx.newAsset({ ownerId: f.other.id });
    await deleteAccountAndWait(s, f);

    const listed = await s.tags.getAll(f.otherAuth);
    expect(listed.map(({ id }) => id)).toContain(tag.id);
    expect(listed.map(({ id }) => id)).not.toContain(adminsTag.id);
    await expect(s.tags.get(f.otherAuth, tag.id)).resolves.toMatchObject({ value: 'holiday' });
    await expect(s.tags.get(f.otherAuth, adminsTag.id)).rejects.toThrow();
    const done = await s.tags.bulkTagAssets(f.otherAuth, { tagIds: [tag.id], assetIds: [otherAsset.id] });
    expect(done.count).toBe(1);
    // a removed member's tags are shared the same way
    const { tag: removedTag } = await s.ctx.newTag({ userId: f.other.id, value: 'from-a-removed-member' });
    await s.family.removeMember(f.adminAuth, f.other.id);
    expect((await s.tags.getAll(f.admin2Auth)).map(({ id }) => id)).toContain(removedTag.id);
    // and a person who is in no family sees none of it
    const { user: outsider } = await s.ctx.newUser();
    expect((await s.tags.getAll(factory.auth({ user: outsider }))).map(({ id }) => id)).toEqual([]);
  });
});
