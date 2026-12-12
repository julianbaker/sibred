/* eslint-disable unicorn/no-await-expression-member */
import { Kysely } from 'kysely';
import { randomBytes } from 'node:crypto';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetMediaStatus, AssetRejectReason, AssetUploadAction } from 'src/dtos/asset-media-response.dto.js';
import { AssetStatus, AssetType, AssetVisibility, JobName, Permission } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { OcrRepository } from 'src/repositories/ocr.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SharedLinkAssetRepository } from 'src/repositories/shared-link-asset.repository.js';
import { SharedLinkRepository } from 'src/repositories/shared-link.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { AlbumService } from 'src/services/album.service.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetService } from 'src/services/asset.service.js';
import { checkAccess } from 'src/utils/access.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
The same file uploaded by two members is one family photo: the second upload is answered as a duplicate of the first
member's photo and nothing is stored. Edge cases: the uploader's own trash still counts (stock Immich), another
member's trash does not, Locked is never matched across members, and a removed member's photos still count.
*/

let defaultDatabase: Kysely<DB>;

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
  const media = newMediumService(AssetMediaService, {
    database: defaultDatabase,
    real: [AccessRepository, AlbumRepository, AssetRepository, FamilyRepository, SharedLinkRepository, UserRepository],
    mock: [EventRepository, LoggingRepository, JobRepository, StorageRepository],
  });
  media.ctx.getMock(StorageRepository).utimes.mockResolvedValue();
  media.ctx.getMock(EventRepository).emit.mockResolvedValue();
  media.ctx.getMock(JobRepository).queue.mockResolvedValue();
  const albums = newMediumService(AlbumService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      AlbumRepository,
      AlbumUserRepository,
      AssetRepository,
      ClusterGroupRepository,
      FamilyRepository,
      PersonRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, EventRepository],
  });
  albums.ctx.getMock(EventRepository).emit.mockResolvedValue();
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
  assets.ctx.getMock(EventRepository).emit.mockResolvedValue();
  assets.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  assets.ctx.getMock(WebsocketRepository).disconnectUser.mockReturnValue();
  return { family: family.sut, familyCtx: family.ctx, sut: media.sut, ctx: media.ctx, albums: albums.sut, assets };
};

type Setup = ReturnType<typeof setup>;

/** An admin and two members in one family, and a user who is in no family. */
const newFamily = async (s: Setup) => {
  const { user: admin } = await s.ctx.newUser({ isAdmin: true });
  const { user: first } = await s.ctx.newUser();
  const { user: second } = await s.ctx.newUser();
  const { user: outsider } = await s.ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await s.family.create(adminAuth, {});
  await s.family.addMember(adminAuth, { userId: first.id, role: FamilyRole.Member });
  await s.family.addMember(adminAuth, { userId: second.id, role: FamilyRole.Member });
  return {
    admin,
    adminAuth,
    first,
    second,
    outsider,
    firstAuth: factory.auth({ user: first }),
    secondAuth: factory.auth({ user: second }),
    outsiderAuth: factory.auth({ user: outsider }),
  };
};

const upload = (s: Setup, auth: ReturnType<typeof factory.auth>, checksum: Buffer, size: number) =>
  s.sut.uploadAsset(
    auth,
    { fileModifiedAt: new Date(), fileCreatedAt: new Date(), assetData: Buffer.from('some data') },
    mediumFactory.uploadFile({ checksum, size }),
  );

const countWithChecksum = async (checksum: Buffer) =>
  Number(
    (
      await defaultDatabase
        .selectFrom('asset')
        .select((eb) => eb.fn.countAll().as('count'))
        .where('checksum', '=', checksum)
        .executeTakeFirstOrThrow()
    ).count,
  );

const bulkCheck = (s: Setup, auth: ReturnType<typeof factory.auth>, checksums: Buffer[]) =>
  s.sut.bulkUploadCheck(auth, {
    assets: checksums.map((checksum, index) => ({ id: `file-${index}`, checksum: checksum.toString('hex') })),
  });

describe('a file uploaded by two members', () => {
  it('is answered as a duplicate of the first upload, stores nothing, and the first uploader stays "uploaded by"', async () => {
    const s = setup();
    const { firstAuth, secondAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);

    const created = await upload(s, firstAuth, checksum, 12_345);
    expect(created.status).toBe(AssetMediaStatus.CREATED);
    s.ctx.getMock(EventRepository).emit.mockClear();
    s.ctx.getMock(JobRepository).queue.mockClear();

    const answer = await upload(s, secondAuth, checksum, 12_345);

    expect(answer).toEqual({ id: created.id, status: AssetMediaStatus.DUPLICATE });
    expect(await countWithChecksum(checksum)).toBe(1);
    const row = await defaultDatabase
      .selectFrom('asset')
      .select('ownerId')
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow();
    expect(row.ownerId).toBe(first.id);
    // the second member's file is thrown away and nothing is announced as a new photo
    expect(s.ctx.getMock(EventRepository).emit).not.toHaveBeenCalledWith('AssetCreate', expect.anything());
    expect(s.ctx.getMock(JobRepository).queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: ['/path/to/file.jpg', undefined] },
    });
  });

  it('matches a photo in Archive and one uploaded by a removed member', async () => {
    const s = setup();
    const { adminAuth, firstAuth, secondAuth, first } = await newFamily(s);
    const archived = randomBytes(20);
    const fromRemoved = randomBytes(20);
    const { asset: archivedAsset } = await s.ctx.newAsset({
      ownerId: first.id,
      checksum: archived,
      visibility: AssetVisibility.Archive,
    });
    const { asset: removedAsset } = await s.ctx.newAsset({ ownerId: first.id, checksum: fromRemoved });
    await s.family.removeMember(adminAuth, first.id);

    await expect(upload(s, secondAuth, archived, 12_345)).resolves.toEqual({
      id: archivedAsset.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    await expect(upload(s, secondAuth, fromRemoved, 12_345)).resolves.toEqual({
      id: removedAsset.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    expect(firstAuth).toBeDefined();
  });

  it('is not a duplicate when the match is in another member’s trash: the new upload is stored', async () => {
    const s = setup();
    const { second, secondAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);
    const { asset: trashed } = await s.ctx.newAsset({ ownerId: first.id, checksum, deletedAt: new Date() });

    const answer = await upload(s, secondAuth, checksum, 12_345);

    expect(answer.status).toBe(AssetMediaStatus.CREATED);
    expect(answer.id).not.toBe(trashed.id);
    expect(await countWithChecksum(checksum)).toBe(2);
    const row = await defaultDatabase
      .selectFrom('asset')
      .select('ownerId')
      .where('id', '=', answer.id)
      .executeTakeFirstOrThrow();
    expect(row.ownerId).toBe(second.id);
  });

  it('stays a duplicate when the match is in the uploader’s own trash (stock Immich)', async () => {
    const s = setup();
    const { second, secondAuth } = await newFamily(s);
    const checksum = randomBytes(20);
    const { asset: own } = await s.ctx.newAsset({ ownerId: second.id, checksum, deletedAt: new Date() });

    await expect(upload(s, secondAuth, checksum, 12_345)).resolves.toEqual({
      id: own.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    expect(await countWithChecksum(checksum)).toBe(1);
  });

  it('never matches a Locked photo of another member: the upload is stored and the Locked photo is not revealed', async () => {
    const s = setup();
    const { secondAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);
    const { asset: locked } = await s.ctx.newAsset({
      ownerId: first.id,
      checksum,
      visibility: AssetVisibility.Locked,
    });

    const answer = await upload(s, secondAuth, checksum, 12_345);

    expect(answer.status).toBe(AssetMediaStatus.CREATED);
    expect(answer.id).not.toBe(locked.id);
    expect(await countWithChecksum(checksum)).toBe(2);
  });

  it('does not match a Hidden video half that no readable still points at', async () => {
    const s = setup();
    const { secondAuth, first } = await newFamily(s);
    const orphan = randomBytes(20);
    const withStill = randomBytes(20);
    await s.ctx.newAsset({ ownerId: first.id, checksum: orphan, visibility: AssetVisibility.Hidden });
    const { asset: video } = await s.ctx.newAsset({
      ownerId: first.id,
      checksum: withStill,
      visibility: AssetVisibility.Hidden,
    });
    await s.ctx.newAsset({ ownerId: first.id, livePhotoVideoId: video.id });

    expect((await upload(s, secondAuth, orphan, 12_345)).status).toBe(AssetMediaStatus.CREATED);
    await expect(upload(s, secondAuth, withStill, 12_345)).resolves.toEqual({
      id: video.id,
      status: AssetMediaStatus.DUPLICATE,
    });
  });

  it('does not match anyone’s photo for an account outside the family', async () => {
    const s = setup();
    const { outsiderAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);
    await s.ctx.newAsset({ ownerId: first.id, checksum });

    expect((await upload(s, outsiderAuth, checksum, 12_345)).status).toBe(AssetMediaStatus.CREATED);
    expect(await countWithChecksum(checksum)).toBe(2);
  });

  it('is found before the file is sent, by the checksum header', async () => {
    const s = setup();
    const { firstAuth, secondAuth } = await newFamily(s);
    const checksum = randomBytes(20);
    const created = await upload(s, firstAuth, checksum, 12_345);

    await expect(s.sut.getUploadAssetIdByChecksum(secondAuth, checksum.toString('hex'))).resolves.toEqual({
      id: created.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    await expect(
      s.sut.getUploadAssetIdByChecksum(secondAuth, randomBytes(20).toString('hex')),
    ).resolves.toBeUndefined();
  });

  describe('bulk upload check', () => {
    it('rejects what another member already uploaded and accepts the rest', async () => {
      const s = setup();
      const { secondAuth, first, second } = await newFamily(s);
      const shared = randomBytes(20);
      const sharedAsset = (await s.ctx.newAsset({ ownerId: first.id, checksum: shared })).asset;
      const theirTrash = randomBytes(20);
      await s.ctx.newAsset({ ownerId: first.id, checksum: theirTrash, deletedAt: new Date() });
      const theirLocked = randomBytes(20);
      await s.ctx.newAsset({ ownerId: first.id, checksum: theirLocked, visibility: AssetVisibility.Locked });
      const ownTrash = randomBytes(20);
      const ownTrashed = (await s.ctx.newAsset({ ownerId: second.id, checksum: ownTrash, deletedAt: new Date() }))
        .asset;
      const fresh = randomBytes(20);

      const { results } = await bulkCheck(s, secondAuth, [shared, theirTrash, theirLocked, ownTrash, fresh]);

      expect(results).toEqual([
        {
          id: 'file-0',
          action: AssetUploadAction.REJECT,
          reason: AssetRejectReason.DUPLICATE,
          assetId: sharedAsset.id,
          isTrashed: false,
        },
        { id: 'file-1', action: AssetUploadAction.ACCEPT },
        { id: 'file-2', action: AssetUploadAction.ACCEPT },
        {
          id: 'file-3',
          action: AssetUploadAction.REJECT,
          reason: AssetRejectReason.DUPLICATE,
          assetId: ownTrashed.id,
          isTrashed: true,
        },
        { id: 'file-4', action: AssetUploadAction.ACCEPT },
      ]);
    });

    it('names the uploader’s own copy when both members have the file', async () => {
      const s = setup();
      const { secondAuth, first, second } = await newFamily(s);
      const checksum = randomBytes(20);
      await s.ctx.newAsset({ ownerId: first.id, checksum });
      const { asset: own } = await s.ctx.newAsset({ ownerId: second.id, checksum });

      const { results } = await bulkCheck(s, secondAuth, [checksum]);

      expect(results[0]).toMatchObject({ action: AssetUploadAction.REJECT, assetId: own.id });
    });
  });

  describe('storage quota', () => {
    it('is counted for the first uploader only, and a duplicate upload needs no room', async () => {
      const s = setup();
      const { first, second, firstAuth } = await newFamily(s);
      // the second member has no room at all, which only a stored file would run into
      await defaultDatabase.updateTable('user').set({ quotaSizeInBytes: 1 }).where('id', '=', second.id).execute();
      const tight = factory.auth({ user: { ...second, quotaSizeInBytes: 1, quotaUsageInBytes: 0 } });
      const checksum = randomBytes(20);
      const created = await upload(s, firstAuth, checksum, 12_345);
      await s.ctx.newExif({ assetId: created.id, fileSizeInByte: 12_345 });

      await expect(upload(s, tight, checksum, 12_345)).resolves.toEqual({
        id: created.id,
        status: AssetMediaStatus.DUPLICATE,
      });
      // a different file does not fit
      await expect(upload(s, tight, randomBytes(20), 12_345)).rejects.toThrow('Quota has been exceeded');

      await s.ctx.get(UserRepository).syncUsage();
      const usage = async (id: string) =>
        (
          await defaultDatabase
            .selectFrom('user')
            .select('quotaUsageInBytes')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).quotaUsageInBytes;
      expect(Number(await usage(first.id))).toBe(12_345);
      expect(Number(await usage(second.id))).toBe(0);
    });
  });
});

describe('the uploader’s own copy comes first everywhere', () => {
  it('upload, pre-upload check and bulk check name the same photo when both members have the file', async () => {
    const s = setup();
    const { secondAuth, first, second } = await newFamily(s);
    const checksum = randomBytes(20);
    // the other member's copy is older, so it would win a plain "oldest first" match
    await s.ctx.newAsset({ ownerId: first.id, checksum, createdAt: new Date(Date.now() - 100_000) });
    const { asset: own } = await s.ctx.newAsset({ ownerId: second.id, checksum });

    await expect(upload(s, secondAuth, checksum, 12_345)).resolves.toEqual({
      id: own.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    await expect(s.sut.getUploadAssetIdByChecksum(secondAuth, checksum.toString('hex'))).resolves.toEqual({
      id: own.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    expect((await bulkCheck(s, secondAuth, [checksum])).results[0]).toMatchObject({ assetId: own.id });
  });

  it('keeps stock own-trash handling when another member also has the file', async () => {
    const s = setup();
    const { secondAuth, first, second } = await newFamily(s);
    const checksum = randomBytes(20);
    await s.ctx.newAsset({ ownerId: first.id, checksum });
    const { asset: ownTrashed } = await s.ctx.newAsset({ ownerId: second.id, checksum, deletedAt: new Date() });

    await expect(upload(s, secondAuth, checksum, 12_345)).resolves.toEqual({
      id: ownTrashed.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    const [result] = (await bulkCheck(s, secondAuth, [checksum])).results;
    expect(result).toMatchObject({ assetId: ownTrashed.id, isTrashed: true });
    expect(await countWithChecksum(checksum)).toBe(2);
  });
});

describe('a Live Photo that reached the family twice', () => {
  it('links a still to the other member’s video half without changing it, and everyone can still read the pair', async () => {
    const s = setup();
    const { firstAuth, secondAuth, adminAuth, first, second } = await newFamily(s);
    const videoChecksum = randomBytes(20);
    const { asset: video } = await s.ctx.newAsset({
      ownerId: first.id,
      checksum: videoChecksum,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    const { asset: firstStill } = await s.ctx.newAsset({ ownerId: first.id, livePhotoVideoId: video.id });

    // the video half is the same file: a duplicate of the other member's video
    await expect(upload(s, secondAuth, videoChecksum, 12_345)).resolves.toEqual({
      id: video.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    // the second member's still is a different file (their own edit), linked to that video
    const answer = await s.sut.uploadAsset(
      secondAuth,
      {
        fileModifiedAt: new Date(),
        fileCreatedAt: new Date(),
        assetData: Buffer.from('some data'),
        livePhotoVideoId: video.id,
      },
      mediumFactory.uploadFile({ checksum: randomBytes(20), size: 12_345 }),
    );

    expect(answer.status).toBe(AssetMediaStatus.CREATED);
    const rows = await defaultDatabase
      .selectFrom('asset')
      .select(['id', 'ownerId', 'visibility', 'livePhotoVideoId'])
      .where('id', 'in', [answer.id, video.id])
      .execute();
    expect(rows.find(({ id }) => id === answer.id)).toMatchObject({ ownerId: second.id, livePhotoVideoId: video.id });
    // the other member's video is untouched
    expect(rows.find(({ id }) => id === video.id)).toMatchObject({
      ownerId: first.id,
      visibility: AssetVisibility.Hidden,
    });
    for (const auth of [firstAuth, secondAuth, adminAuth]) {
      const readable = await checkAccess(s.ctx.get(AccessRepository), {
        auth,
        permission: Permission.AssetRead,
        ids: [video.id, answer.id, firstStill.id],
      });
      expect([...readable].toSorted()).toEqual([video.id, answer.id, firstStill.id].toSorted());
    }
  });

  it('unlinking the second member’s still leaves the first member’s video as it was', async () => {
    const s = setup();
    const { secondAuth, first, second } = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({
      ownerId: first.id,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    await s.ctx.newAsset({ ownerId: first.id, livePhotoVideoId: video.id });
    const { asset: mine } = await s.ctx.newAsset({
      ownerId: second.id,
      livePhotoVideoId: video.id,
      visibility: AssetVisibility.Archive,
    });
    const events = s.assets.ctx.getMock(EventRepository);
    events.emit.mockClear();

    await s.assets.sut.update(secondAuth, mine.id, { livePhotoVideoId: null });

    const row = await defaultDatabase
      .selectFrom('asset')
      .select(['visibility', 'ownerId', 'deletedAt'])
      .where('id', '=', video.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ visibility: AssetVisibility.Hidden, ownerId: first.id, deletedAt: null });
    expect(events.emit).not.toHaveBeenCalledWith('AssetShow', expect.anything());
    expect(
      (
        await defaultDatabase
          .selectFrom('asset')
          .select('livePhotoVideoId')
          .where('id', '=', mine.id)
          .executeTakeFirstOrThrow()
      ).livePhotoVideoId,
    ).toBeNull();
  });

  it('still refuses a video of someone outside the family, and one that is not a hidden motion part', async () => {
    const s = setup();
    const { secondAuth, first, outsider } = await newFamily(s);
    const { asset: plainVideo } = await s.ctx.newAsset({ ownerId: first.id, type: AssetType.Video });
    const { asset: foreignVideo } = await s.ctx.newAsset({
      ownerId: outsider.id,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    await s.ctx.newAsset({ ownerId: outsider.id, livePhotoVideoId: foreignVideo.id });

    for (const livePhotoVideoId of [plainVideo.id, foreignVideo.id]) {
      await expect(
        s.sut.uploadAsset(
          secondAuth,
          {
            fileModifiedAt: new Date(),
            fileCreatedAt: new Date(),
            assetData: Buffer.from('some data'),
            livePhotoVideoId,
          },
          mediumFactory.uploadFile({ checksum: randomBytes(20), size: 12_345 }),
        ),
      ).rejects.toThrow('asset.update access');
    }
  });
});

describe('the id a duplicate answer returns', () => {
  it('goes into the uploader’s album, as the stock upload-into-album flow does', async () => {
    const s = setup();
    const { firstAuth, secondAuth, second } = await newFamily(s);
    const checksum = randomBytes(20);
    const created = await upload(s, firstAuth, checksum, 12_345);
    const answer = await upload(s, secondAuth, checksum, 12_345);
    expect(answer.status).toBe(AssetMediaStatus.DUPLICATE);
    const { album } = await s.ctx.newAlbum({ ownerId: second.id });

    const result = await s.albums.addAssets(secondAuth, album.id, { ids: [answer.id] });

    expect(result).toEqual([{ id: created.id, success: true }]);
    expect(
      await defaultDatabase.selectFrom('album_asset').select('assetId').where('albumId', '=', album.id).execute(),
    ).toEqual([{ assetId: created.id }]);
  });
});

describe('two members uploading the same file at the same moment', () => {
  // Accepted: the check and the insert are not one atomic step across two different owners (the unique key is per
  // owner), so two uploads that overlap can both be stored. The family then has two copies; every later check names
  // the oldest one, so nothing is ever uploaded a third time.
  it('can leave two copies, and later checks and uploads name the oldest', async () => {
    const s = setup();
    const { adminAuth, firstAuth, secondAuth, first, second } = await newFamily(s);
    const checksum = randomBytes(20);
    const { asset: older } = await s.ctx.newAsset({
      ownerId: first.id,
      checksum,
      createdAt: new Date(Date.now() - 100_000),
    });
    const { asset: newer } = await s.ctx.newAsset({ ownerId: second.id, checksum });
    expect(await countWithChecksum(checksum)).toBe(2);
    const { user: third } = await s.ctx.newUser();
    await s.family.addMember(adminAuth, { userId: third.id, role: FamilyRole.Member });
    const thirdAuth = factory.auth({ user: third });

    await expect(upload(s, thirdAuth, checksum, 12_345)).resolves.toEqual({
      id: older.id,
      status: AssetMediaStatus.DUPLICATE,
    });
    expect((await bulkCheck(s, thirdAuth, [checksum])).results[0]).toMatchObject({ assetId: older.id });
    // each of the two still gets their own copy back
    await expect(upload(s, firstAuth, checksum, 12_345)).resolves.toMatchObject({ id: older.id });
    await expect(upload(s, secondAuth, checksum, 12_345)).resolves.toMatchObject({ id: newer.id });
  });
});

describe('uploads that overlap', () => {
  it('two members uploading the same file at once end with one stored photo, one answer naming it, and one charge', async () => {
    const s = setup();
    const { firstAuth, secondAuth, first, second } = await newFamily(s);
    const checksum = randomBytes(20);

    const [a, b] = await Promise.all([upload(s, firstAuth, checksum, 12_345), upload(s, secondAuth, checksum, 12_345)]);

    expect([a.status, b.status].toSorted()).toEqual([AssetMediaStatus.CREATED, AssetMediaStatus.DUPLICATE]);
    expect(a.id).toBe(b.id);
    expect(await countWithChecksum(checksum)).toBe(1);
    expect((await usage(first.id)) + (await usage(second.id))).toBe(12_345);
  });

  it('parallel uploads of different files cannot both fit into the same remaining quota', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    await defaultDatabase.updateTable('user').set({ quotaSizeInBytes: 100 }).where('id', '=', first.id).execute();
    // both requests were authenticated before either file was stored: each sees an empty quota
    const roomy = factory.auth({ user: { ...first, quotaSizeInBytes: 100, quotaUsageInBytes: 0 } });

    const results = await Promise.allSettled([
      upload(s, roomy, randomBytes(20), 60),
      upload(s, roomy, randomBytes(20), 60),
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const refused = results.find(({ status }) => status === 'rejected') as PromiseRejectedResult;
    expect(String(refused.reason)).toContain('Quota has been exceeded');
    const row = await defaultDatabase
      .selectFrom('user')
      .select('quotaUsageInBytes')
      .where('id', '=', first.id)
      .executeTakeFirstOrThrow();
    expect(Number(row.quotaUsageInBytes)).toBe(60);
  });

  it('a member removed while the upload waits for its turn adds nothing', async () => {
    const s = setup();
    const { second } = await newFamily(s);
    const family = await s.ctx.get(FamilyRepository).getMembership(second.id);
    const checksum = randomBytes(20);
    let outcome: Promise<unknown> | undefined;

    // a removal holds the family row; the upload that started meanwhile must see it when it gets its turn
    await defaultDatabase.transaction().execute(async (trx) => {
      await trx.selectFrom('family').select('id').where('id', '=', family!.familyId).forUpdate().executeTakeFirst();
      outcome = s.ctx
        .get(FamilyRepository)
        .insertUploadChecked(second.id, checksum, 10, (inner) =>
          s.ctx.get(AssetRepository).create(mediumFactory.assetInsert({ ownerId: second.id, checksum }), inner),
        );
      await new Promise((resolve) => setTimeout(resolve, 300));
      await trx.updateTable('family_member').set({ removedAt: new Date() }).where('userId', '=', second.id).execute();
    });

    await expect(outcome).resolves.toEqual({ result: 'removed' });
    expect(await countWithChecksum(checksum)).toBe(0);
  });

  it('refuses a Viewer, and a closed or deleted account, when the photo is stored', async () => {
    const s = setup();
    const { adminAuth, first, second } = await newFamily(s);
    await s.family.updateMember(adminAuth, second.id, { role: FamilyRole.Viewer });
    const repo = s.ctx.get(FamilyRepository);
    const store = (userId: string) =>
      repo.insertUploadChecked(userId, randomBytes(20), 10, () => Promise.resolve('stored'));

    await expect(store(second.id)).resolves.toEqual({ result: 'viewer' });
    await defaultDatabase.updateTable('user').set({ deletedAt: new Date() }).where('id', '=', first.id).execute();
    await expect(store(first.id)).resolves.toEqual({ result: 'removed' });
  });
});

describe('a motion video two members share', () => {
  it('survives one still being unlinked and the other deleted: it goes to its owner’s trash, restorable', async () => {
    const s = setup();
    const { firstAuth, first, second } = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({
      ownerId: first.id,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    const { asset: firstStill } = await s.ctx.newAsset({ ownerId: first.id, livePhotoVideoId: video.id });
    const { asset: secondStill } = await s.ctx.newAsset({ ownerId: second.id, livePhotoVideoId: video.id });
    const jobs = s.assets.ctx.getMock(JobRepository);
    jobs.queue.mockResolvedValue();
    s.assets.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();

    // the first member unlinks theirs: the second member's still still needs the video
    await s.assets.sut.update(firstAuth, firstStill.id, { livePhotoVideoId: null });
    expect(await visibilityOf(video.id)).toBe(AssetVisibility.Hidden);

    // the second member's still is deleted for good: the video is not theirs to delete
    await s.assets.sut.handleAssetDeletion({ id: secondStill.id, deleteOnDisk: true });

    expect(jobs.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.AssetDelete }));
    const row = await defaultDatabase
      .selectFrom('asset')
      .select(['ownerId', 'visibility', 'deletedAt', 'status'])
      .where('id', '=', video.id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({
      ownerId: first.id,
      visibility: AssetVisibility.Timeline,
      deletedAt: expect.any(Date),
      status: AssetStatus.Trashed,
    });
  });

  it('a queued cleanup of a motion video is skipped when a still points at it again by the time it runs', async () => {
    const s = setup();
    const { first, second } = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({
      ownerId: first.id,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    await s.ctx.newAsset({ ownerId: second.id, livePhotoVideoId: video.id });

    await expect(
      s.assets.sut.handleAssetDeletion({ id: video.id, deleteOnDisk: true, motionCascade: true }),
    ).resolves.toBe('skipped');
    expect(await defaultDatabase.selectFrom('asset').select('id').where('id', '=', video.id).execute()).toHaveLength(1);
  });
});

const visibilityOf = async (id: string) =>
  (await defaultDatabase.selectFrom('asset').select('visibility').where('id', '=', id).executeTakeFirstOrThrow())
    .visibility;

const usage = async (id: string) =>
  Number(
    (
      await defaultDatabase
        .selectFrom('user')
        .select('quotaUsageInBytes')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).quotaUsageInBytes,
  );
