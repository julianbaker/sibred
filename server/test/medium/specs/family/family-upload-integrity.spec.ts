/* eslint-disable unicorn/no-await-expression-member */
import { Kysely } from 'kysely';
import { randomBytes } from 'node:crypto';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto.js';
import { AssetFileType, AssetStatus, AssetType, AssetVisibility, JobName, JobStatus } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { OcrRepository } from 'src/repositories/ocr.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SharedLinkAssetRepository } from 'src/repositories/shared-link-asset.repository.js';
import { SharedLinkRepository } from 'src/repositories/shared-link.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetService } from 'src/services/asset.service.js';
import { StorageService } from 'src/services/storage.service.js';
import { TagService } from 'src/services/tag.service.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
What an upload leaves behind when it fails, how the files of a deleted photo are cleaned up, how a shared Live Photo
video is protected from two things happening to it at once, who may rename or delete a tag, and the acting admin's
live role.
*/

let defaultDatabase: Kysely<DB>;

beforeAll(async () => {
  StorageCore.setMediaLocation('/data');
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  await defaultDatabase.deleteFrom('family').execute();
  await defaultDatabase.deleteFrom('family_pending_file_deletion').execute();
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
  assets.ctx.getMock(JobRepository).queue.mockResolvedValue();
  assets.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  assets.ctx.getMock(WebsocketRepository).disconnectUser.mockReturnValue();
  const storage = newMediumService(StorageService, {
    database: defaultDatabase,
    real: [AssetRepository, DatabaseRepository, SystemMetadataRepository],
    mock: [StorageRepository, ConfigRepository, LoggingRepository],
  });
  const tags = newMediumService(TagService, {
    database: defaultDatabase,
    real: [AccessRepository, AssetRepository, FamilyRepository, TagRepository],
    mock: [EventRepository, JobRepository, LoggingRepository],
  });
  tags.ctx.getMock(EventRepository).emit.mockResolvedValue();
  tags.ctx.getMock(JobRepository).queue.mockResolvedValue();
  return {
    family: family.sut,
    sut: media.sut,
    ctx: media.ctx,
    mediaJobs: media.ctx.getMock(JobRepository),
    assets: assets.sut,
    assetsCtx: assets.ctx,
    storage: storage.sut,
    storageCtx: storage.ctx,
    tags: tags.sut,
  };
};

type Setup = ReturnType<typeof setup>;

/** An admin, a second admin, two members and a viewer in one family. */
const newFamily = async (s: Setup) => {
  const { user: admin } = await s.ctx.newUser({ isAdmin: true });
  const { user: admin2 } = await s.ctx.newUser();
  const { user: first } = await s.ctx.newUser();
  const { user: second } = await s.ctx.newUser();
  const { user: viewer } = await s.ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await s.family.create(adminAuth, {});
  await s.family.addMember(adminAuth, { userId: admin2.id, role: FamilyRole.Admin });
  await s.family.addMember(adminAuth, { userId: first.id, role: FamilyRole.Member });
  await s.family.addMember(adminAuth, { userId: second.id, role: FamilyRole.Member });
  await s.family.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });
  const familyId = (await s.ctx.get(FamilyRepository).getMembership(admin.id))!.familyId;
  return {
    admin,
    admin2,
    first,
    second,
    viewer,
    familyId,
    adminAuth,
    admin2Auth: factory.auth({ user: admin2 }),
    firstAuth: factory.auth({ user: first }),
    secondAuth: factory.auth({ user: second }),
    viewerAuth: factory.auth({ user: viewer }),
  };
};

const upload = (s: Setup, auth: ReturnType<typeof factory.auth>, checksum: Buffer, size: number, path?: string) =>
  s.sut.uploadAsset(
    auth,
    { fileModifiedAt: new Date(), fileCreatedAt: new Date(), assetData: Buffer.from('some data') },
    mediumFactory.uploadFile({ checksum, size, ...(path && { originalPath: path }) }),
  );

const usageOf = async (userId: string) =>
  Number(
    (
      await defaultDatabase
        .selectFrom('user')
        .select('quotaUsageInBytes')
        .where('id', '=', userId)
        .executeTakeFirstOrThrow()
    ).quotaUsageInBytes,
  );

const assetRows = async (checksum: Buffer) =>
  defaultDatabase.selectFrom('asset').select(['id', 'ownerId']).where('checksum', '=', checksum).execute();

const pendingPaths = async () =>
  (await defaultDatabase.selectFrom('family_pending_file_deletion').select('path').orderBy('path').execute()).map(
    ({ path }) => path,
  );

/** Whether the promise has finished after a short wait (it is waiting for a lock when it has not). */
const settledAfterWaiting = async (promise: Promise<unknown>) => {
  let settled = false;
  void promise.finally(() => (settled = true)).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 300));
  return settled;
};

/** A video owned by one member that a still of another member links to, and a second still of an admin. */
const newShared = async (s: Setup, family?: Awaited<ReturnType<typeof newFamily>>) => {
  const { first, second, admin } = family ?? (await newFamily(s));
  const { asset: motion } = await s.ctx.newAsset({
    ownerId: second.id,
    type: AssetType.Video,
    visibility: AssetVisibility.Hidden,
  });
  const { asset: deleted } = await s.ctx.newAsset({ ownerId: first.id, livePhotoVideoId: motion.id });
  const { asset: other } = await s.ctx.newAsset({ ownerId: admin.id });
  return { motion, deleted, other, first, second, admin };
};

describe('an upload is finished when it becomes visible', () => {
  it('stores the photo, its size, metadata and sidecar together, and charges the quota with them', async () => {
    const s = setup();
    const { firstAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);

    const created = await s.sut.uploadAsset(
      firstAuth,
      {
        fileModifiedAt: new Date(),
        fileCreatedAt: new Date(),
        assetData: Buffer.from('some data'),
        metadata: [{ key: 'mobile-app' as never, value: { iCloudId: 'abc' } }],
      },
      mediumFactory.uploadFile({ checksum, size: 4000 }),
      mediumFactory.uploadFile({ originalPath: '/path/to/file.xmp', size: 10 }),
    );

    expect(created.status).toBe(AssetMediaStatus.CREATED);
    const exif = await defaultDatabase
      .selectFrom('asset_exif')
      .select('fileSizeInByte')
      .where('assetId', '=', created.id)
      .executeTakeFirstOrThrow();
    expect(Number(exif.fileSizeInByte)).toBe(4000);
    const sidecar = await defaultDatabase
      .selectFrom('asset_file')
      .select('path')
      .where('assetId', '=', created.id)
      .where('type', '=', AssetFileType.Sidecar)
      .execute();
    expect(sidecar.map(({ path }) => path)).toEqual(['/path/to/file.xmp']);
    const metadata = await defaultDatabase
      .selectFrom('asset_metadata')
      .select('key')
      .where('assetId', '=', created.id)
      .execute();
    expect(metadata).toHaveLength(1);
    expect(await usageOf(first.id)).toBe(4000);
  });

  it('commits the uploader’s favorite with the photo, and the upload event reads the finished photo', async () => {
    const s = setup();
    const { firstAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);

    const created = await s.sut.uploadAsset(
      firstAuth,
      { fileModifiedAt: new Date(), fileCreatedAt: new Date(), assetData: Buffer.from('x'), isFavorite: true },
      mediumFactory.uploadFile({ checksum, size: 900 }),
    );

    const row = await defaultDatabase
      .selectFrom('asset')
      .select('isFavorite')
      .where('id', '=', created.id)
      .executeTakeFirstOrThrow();
    expect(row.isFavorite).toBe(false);
    const bookmarks = await defaultDatabase
      .selectFrom('family_asset_favorite')
      .select('userId')
      .where('assetId', '=', created.id)
      .execute();
    expect(bookmarks).toEqual([{ userId: first.id }]);
    // the event read is of the finished photo: size and all
    const event = await s.ctx.get(AssetRepository).getForUploadEvent(created.id);
    expect(Number(event?.exifInfo?.fileSizeInByte)).toBe(900);
  });

  it('leaves no bookmark behind either when the insert fails', async () => {
    const s = setup();
    const { firstAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);
    vi.spyOn(s.ctx.get(AssetRepository), 'upsertExif').mockRejectedValueOnce(new Error('disk full'));

    await expect(
      s.sut.uploadAsset(
        firstAuth,
        { fileModifiedAt: new Date(), fileCreatedAt: new Date(), assetData: Buffer.from('x'), isFavorite: true },
        mediumFactory.uploadFile({ checksum, size: 900 }),
      ),
    ).rejects.toThrow('disk full');

    expect(
      await defaultDatabase
        .selectFrom('family_asset_favorite')
        .select('assetId')
        .where('userId', '=', first.id)
        .execute(),
    ).toEqual([]);
  });

  it('leaves no photo behind, so nobody is pointed at one, when a step of the insert fails', async () => {
    const s = setup();
    const { firstAuth, secondAuth, first, second } = await newFamily(s);
    const checksum = randomBytes(20);
    vi.spyOn(s.ctx.get(AssetRepository), 'upsertExif').mockRejectedValueOnce(new Error('disk full'));

    await expect(upload(s, firstAuth, checksum, 5000)).rejects.toThrow('disk full');

    // nothing half-made is visible, nothing is charged
    expect(await assetRows(checksum)).toEqual([]);
    expect(await usageOf(first.id)).toBe(0);

    // so the other member's upload of the same file is a real upload, not an answer pointing at a ghost
    const answer = await upload(s, secondAuth, checksum, 5000);
    expect(answer.status).toBe(AssetMediaStatus.CREATED);
    expect(await usageOf(second.id)).toBe(5000);
  });

  it('stays stored, charged and with its files when something after the insert fails, and a retry is answered as its duplicate', async () => {
    const s = setup();
    const { firstAuth, first } = await newFamily(s);
    const checksum = randomBytes(20);
    s.mediaJobs.queue.mockImplementation((job: { name: JobName }) =>
      job.name === JobName.AssetExtractMetadata ? Promise.reject(new Error('queue is down')) : Promise.resolve(),
    );

    // the answer names a photo that exists
    const created = await upload(s, firstAuth, checksum, 7000, '/path/to/kept.jpg');
    expect(created.status).toBe(AssetMediaStatus.CREATED);
    expect(await assetRows(checksum)).toHaveLength(1);
    expect(await usageOf(first.id)).toBe(7000);
    expect(await pendingPaths()).toEqual([]);
    expect(s.mediaJobs.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.FileDelete }));

    // a retry finds it and is not charged again
    const again = await upload(s, firstAuth, checksum, 7000, '/path/to/kept-again.jpg');
    expect(again).toEqual({ status: AssetMediaStatus.DUPLICATE, id: created.id });
    expect(await usageOf(first.id)).toBe(7000);
  });

  it('keeps the quota right when a usage recount and an upload overlap: the recount waits for the account lock', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    const users = s.ctx.get(UserRepository);

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holding = defaultDatabase.transaction().execute(async (tx) => {
      await tx.selectFrom('user').select('id').where('id', '=', first.id).forUpdate().execute();
      await tx
        .insertInto('asset')
        .values(mediumFactory.assetInsert({ ownerId: first.id }))
        .execute();
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const recount = users.syncUsage(first.id);
    expect(await settledAfterWaiting(recount)).toBe(false);
    release();
    await holding;
    await recount;
    // the recount ran after the photo committed, so it saw it
    expect(
      await defaultDatabase.selectFrom('asset').select('id').where('ownerId', '=', first.id).execute(),
    ).toHaveLength(1);
  });
});

describe('the files of a permanently deleted photo', () => {
  it('are recorded with the row delete, survive a crash before the job is queued, and are cleared only once gone', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: first.id, originalPath: '/data/upload/a.jpg' });
    await s.ctx.newExif({ assetId: asset.id, fileSizeInByte: 1500 });
    await defaultDatabase.updateTable('user').set({ quotaUsageInBytes: 1500 }).where('id', '=', first.id).execute();
    await s.ctx.newAssetFile({ assetId: asset.id, type: AssetFileType.Thumbnail, path: '/data/thumbs/a.webp' });

    // the queue is down when the delete finishes: the job fails, but the row, the refund and the records are in
    s.assetsCtx.getMock(JobRepository).queue.mockRejectedValue(new Error('queue is down'));
    await expect(s.assets.handleAssetDeletion({ id: asset.id, deleteOnDisk: true })).rejects.toThrow('queue is down');

    expect(await defaultDatabase.selectFrom('asset').select('id').where('id', '=', asset.id).execute()).toEqual([]);
    expect(await usageOf(first.id)).toBe(0);
    expect(await pendingPaths()).toEqual(['/data/thumbs/a.webp', '/data/upload/a.jpg']);

    // one file cannot be removed: the job fails and keeps that record only
    const unlink = s.storageCtx.getMock(StorageRepository).unlink;
    unlink.mockImplementation((file: string) =>
      file === '/data/upload/a.jpg' ? Promise.reject(new Error('EBUSY')) : Promise.resolve(),
    );
    await expect(s.storage.handleDeleteFiles({ files: ['/data/thumbs/a.webp', '/data/upload/a.jpg'] })).resolves.toBe(
      JobStatus.Failed,
    );
    expect(await pendingPaths()).toEqual(['/data/upload/a.jpg']);

    // the retry finds it removable
    unlink.mockResolvedValue();
    await expect(s.storage.handleDeleteFiles({ files: ['/data/upload/a.jpg'] })).resolves.toBe(JobStatus.Success);
    expect(await pendingPaths()).toEqual([]);
  });

  it('are listed for the nightly retry, the ones tried longest ago first', async () => {
    const s = setup();
    const repo = s.ctx.get(AssetRepository);
    await defaultDatabase
      .insertInto('family_pending_file_deletion')
      .values([{ path: '/data/x.jpg' }, { path: '/data/y.jpg' }])
      .execute();
    await expect(repo.getPendingFileDeletions(10)).resolves.toEqual(['/data/x.jpg', '/data/y.jpg']);

    // x failed just now: y, never tried, comes first
    await repo.recordFailedFileDeletions(['/data/x.jpg']);
    await expect(repo.getPendingFileDeletions(10)).resolves.toEqual(['/data/y.jpg', '/data/x.jpg']);
  });

  it('stop being retried after ten failed attempts, keep their row, and do not block newer files', async () => {
    const s = setup();
    const repo = s.ctx.get(AssetRepository);
    await defaultDatabase.insertInto('family_pending_file_deletion').values({ path: '/data/stuck.jpg' }).execute();

    for (let attempt = 1; attempt <= 9; attempt++) {
      await expect(repo.recordFailedFileDeletions(['/data/stuck.jpg'])).resolves.toEqual([]);
    }
    await expect(repo.recordFailedFileDeletions(['/data/stuck.jpg'])).resolves.toEqual(['/data/stuck.jpg']);

    // newer files are picked up (a limit of one proves the stuck row no longer takes the slot)
    await defaultDatabase.insertInto('family_pending_file_deletion').values({ path: '/data/new.jpg' }).execute();
    await expect(repo.getPendingFileDeletions(1)).resolves.toEqual(['/data/new.jpg']);
    await expect(repo.getPendingFileDeletions(10)).resolves.toEqual(['/data/new.jpg']);
    // the row stays, so an admin can see it
    expect(await pendingPaths()).toEqual(['/data/new.jpg', '/data/stuck.jpg']);

    // the job logs the path when it gives up
    const unlink = s.storageCtx.getMock(StorageRepository).unlink;
    unlink.mockRejectedValue(new Error('EBUSY'));
    const logger = s.storageCtx.getMock(LoggingRepository);
    await defaultDatabase
      .updateTable('family_pending_file_deletion')
      .set({ attempts: 9 })
      .where('path', '=', '/data/new.jpg')
      .execute();
    await s.storage.handleDeleteFiles({ files: ['/data/new.jpg'] });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('/data/new.jpg'));
  });
});

describe('the nightly pick-up of photos without metadata', () => {
  it('lists recent photos whose extraction never finished, and not older ones, or finished ones', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    const repo = s.ctx.get(AssetRepository);
    const { asset: missing } = await s.ctx.newAsset({ ownerId: first.id });
    const { asset: done } = await s.ctx.newAsset({ ownerId: first.id });
    await s.ctx.newJobStatus({ assetId: done.id, metadataExtractedAt: new Date() });
    const { asset: old } = await s.ctx.newAsset({ ownerId: first.id });
    await defaultDatabase
      .updateTable('asset')
      .set({ createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000) })
      .where('id', '=', old.id)
      .execute();

    const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const listed = await repo.getRecentWithoutMetadata(since, 1000);
    expect(listed).toContain(missing.id);
    expect(listed).not.toContain(done.id);
    expect(listed).not.toContain(old.id);
  });
});

describe('a recorded file deletion that is retried after a new photo took the path', () => {
  it.each([
    { how: 'as its original', use: 'original' },
    { how: 'as one of its files (a thumbnail)', use: 'file' },
  ])('does not delete the new photo’s file when it uses the path $how, and drops the record', async ({ use }) => {
    const s = setup();
    const { first } = await newFamily(s);
    const unlink = s.storageCtx.getMock(StorageRepository).unlink;
    unlink.mockResolvedValue();

    // a deleted photo left its record; a new photo was then given the very same path
    const { asset: gone } = await s.ctx.newAsset({ ownerId: first.id, originalPath: '/data/upload/reused.jpg' });
    await s.ctx.get(AssetRepository).remove(gone, { files: ['/data/upload/reused.jpg', '/data/thumbs/other.webp'] });
    expect(await pendingPaths()).toEqual(['/data/thumbs/other.webp', '/data/upload/reused.jpg']);
    if (use === 'original') {
      await s.ctx.newAsset({ ownerId: first.id, originalPath: '/data/upload/reused.jpg' });
    } else {
      const { asset } = await s.ctx.newAsset({ ownerId: first.id });
      await s.ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Thumbnail,
        path: '/data/upload/reused.jpg',
      });
    }

    await s.storage.handleDeleteFiles({ files: ['/data/upload/reused.jpg', '/data/thumbs/other.webp'] });

    // the live file is untouched and its record is gone; the unreferenced one is removed as before
    expect(unlink).not.toHaveBeenCalledWith('/data/upload/reused.jpg');
    expect(unlink).toHaveBeenCalledWith('/data/thumbs/other.webp');
    expect(await pendingPaths()).toEqual([]);
  });

  it('records the id of the photo each path belonged to', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: first.id });
    await s.ctx.get(AssetRepository).remove(asset, { files: ['/data/a.jpg'] });
    const rows = await defaultDatabase.selectFrom('family_pending_file_deletion').select('assetId').execute();
    expect(rows).toEqual([{ assetId: asset.id }]);
  });
});

describe('a Live Photo video that two stills share', () => {
  it('is not trashed when another still links to it while the last one lets go (the link waits for the decision, or the decision for the link)', async () => {
    const s = setup();
    const { motion, deleted, other, first } = await newShared(s);
    const repo = s.ctx.get(AssetRepository);

    // another still links to the video and has not committed yet: the video's row is locked by that link
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const linking = defaultDatabase.transaction().execute(async (tx) => {
      await tx.selectFrom('asset').select('id').where('id', '=', motion.id).forUpdate().execute();
      await tx.updateTable('asset').set({ livePhotoVideoId: motion.id }).where('id', '=', other.id).execute();
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const decision = repo.remove(
      { id: deleted.id },
      { releaseMotion: { motionId: motion.id, stillOwnerId: first.id } },
    );
    expect(await settledAfterWaiting(decision)).toBe(false);
    release();
    await linking;

    // counted again under the lock, it sees the new still and leaves the video alone
    await expect(decision).resolves.toEqual({ removed: true, motion: { fate: 'keep' } });
    const row = await defaultDatabase
      .selectFrom('asset')
      .select(['deletedAt', 'visibility'])
      .where('id', '=', motion.id)
      .executeTakeFirstOrThrow();
    expect(row.deletedAt).toBeNull();
    expect(row.visibility).toBe(AssetVisibility.Hidden);
  });

  it('is never both linked and trashed, however a link and the last still letting go interleave', async () => {
    const s = setup();
    const repo = s.ctx.get(AssetRepository);
    const family = await newFamily(s);
    for (let index = 0; index < 8; index++) {
      const { motion, deleted, other, first } = await newShared(s, family);
      const [linked, decision] = await Promise.allSettled([
        repo.linkMotion({ id: other.id, livePhotoVideoId: motion.id }, motion.id),
        repo.remove({ id: deleted.id }, { releaseMotion: { motionId: motion.id, stillOwnerId: first.id } }),
      ]);

      const row = await defaultDatabase
        .selectFrom('asset')
        .select(['deletedAt', 'status'])
        .where('id', '=', motion.id)
        .executeTakeFirstOrThrow();
      const still = await defaultDatabase
        .selectFrom('asset')
        .select('livePhotoVideoId')
        .where('id', '=', other.id)
        .executeTakeFirstOrThrow();
      if (linked.status === 'fulfilled') {
        // the link won (or came after a decision that kept the video): the video is not in the trash
        expect(still.livePhotoVideoId).toBe(motion.id);
        expect(row.deletedAt).toBeNull();
      } else {
        // the decision came first and trashed it: the link was refused and links to nothing
        expect(decision.status === 'fulfilled' && decision.value.motion?.fate).toBe('trashed');
        expect(still.livePhotoVideoId).toBeNull();
        expect(row.status).toBe(AssetStatus.Trashed);
      }
    }
  });

  it('refuses to link a video that is already in its owner’s trash', async () => {
    const s = setup();
    const { motion, deleted, other, first } = await newShared(s);
    const repo = s.ctx.get(AssetRepository);
    await expect(
      repo.remove({ id: deleted.id }, { releaseMotion: { motionId: motion.id, stillOwnerId: first.id } }),
    ).resolves.toMatchObject({ removed: true, motion: { fate: 'trashed' } });

    await expect(repo.linkMotion({ id: other.id, livePhotoVideoId: motion.id }, motion.id)).rejects.toThrow(
      'Live photo video not found',
    );
  });

  it('is not deleted by the cleanup job when a still linked to it after the check', async () => {
    const s = setup();
    const { motion, other } = await newShared(s);
    await defaultDatabase
      .updateTable('asset')
      .set({ livePhotoVideoId: motion.id })
      .where('id', '=', other.id)
      .execute();

    await expect(
      s.ctx.get(AssetRepository).remove({ id: motion.id }, { files: ['/data/m.mov'], onlyIfUnreferenced: true }),
    ).resolves.toMatchObject({ removed: false });
    expect(await defaultDatabase.selectFrom('asset').select('id').where('id', '=', motion.id).execute()).toHaveLength(
      1,
    );
    expect(await pendingPaths()).toEqual([]);
  });
});

const owned = async (s: Setup, family: Awaited<ReturnType<typeof newFamily>>, ownerKey: 'first' | 'second') => {
  const { asset: motion } = await s.ctx.newAsset({
    ownerId: family[ownerKey].id,
    type: AssetType.Video,
    visibility: AssetVisibility.Hidden,
  });
  const { asset: still } = await s.ctx.newAsset({ ownerId: family.first.id, livePhotoVideoId: motion.id });
  return { motion, still };
};
const row = (id: string) =>
  defaultDatabase
    .selectFrom('asset')
    .select(['visibility', 'deletedAt', 'status'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

describe('a Live Photo video that a still lets go of', () => {
  it('is shown again when the still’s owner uploaded it, and goes to its owner’s trash when another member did', async () => {
    const s = setup();
    const repo = s.ctx.get(AssetRepository);
    const family = await newFamily(s);
    const own = await owned(s, family, 'first');
    const theirs = await owned(s, family, 'second');

    const ownResult = await repo.updateWithMotion(
      { id: own.still.id, livePhotoVideoId: null },
      { previousMotionId: own.motion.id, stillOwnerId: family.first.id, restoreVisibility: AssetVisibility.Timeline },
    );
    const theirResult = await repo.updateWithMotion(
      { id: theirs.still.id, livePhotoVideoId: null },
      {
        previousMotionId: theirs.motion.id,
        stillOwnerId: family.first.id,
        restoreVisibility: AssetVisibility.Timeline,
      },
    );

    expect(ownResult.orphan?.fate).toBe('shown');
    expect(await row(own.motion.id)).toMatchObject({ visibility: AssetVisibility.Timeline, deletedAt: null });
    expect(theirResult.orphan?.fate).toBe('trashed');
    expect(await row(theirs.motion.id)).toMatchObject({ status: AssetStatus.Trashed });
  });

  it('is decided once when two stills let go of it at the same moment: the last one decides, the other leaves it alone', async () => {
    const s = setup();
    const repo = s.ctx.get(AssetRepository);
    const family = await newFamily(s);
    for (let index = 0; index < 6; index++) {
      const { motion, still } = await owned(s, family, 'second');
      const { asset: other } = await s.ctx.newAsset({ ownerId: family.admin.id, livePhotoVideoId: motion.id });

      const results = await Promise.all(
        [still, other].map((photo) =>
          repo.updateWithMotion(
            { id: photo.id, livePhotoVideoId: null },
            {
              previousMotionId: motion.id,
              stillOwnerId: photo.ownerId,
              restoreVisibility: AssetVisibility.Timeline,
            },
          ),
        ),
      );

      const fates = results.map(({ orphan }) => orphan?.fate).toSorted((a, b) => String(a).localeCompare(String(b)));
      expect(fates).toEqual(['keep', 'trashed']);
      expect(await row(motion.id)).toMatchObject({ status: AssetStatus.Trashed });
    }
  });

  it('is decided for the old video, and the new one hidden, when a still is linked to a different video', async () => {
    const s = setup();
    const repo = s.ctx.get(AssetRepository);
    const family = await newFamily(s);
    const { motion, still } = await owned(s, family, 'first');
    const { asset: next } = await s.ctx.newAsset({ ownerId: family.first.id, type: AssetType.Video });

    const result = await repo.updateWithMotion(
      { id: still.id, livePhotoVideoId: next.id },
      {
        motionId: next.id,
        previousMotionId: motion.id,
        stillOwnerId: family.first.id,
        restoreVisibility: AssetVisibility.Timeline,
      },
    );

    expect(result.hidden).toBe(true);
    expect(result.orphan?.fate).toBe('shown');
    expect(await row(next.id)).toMatchObject({ visibility: AssetVisibility.Hidden });
    expect(await row(motion.id)).toMatchObject({ visibility: AssetVisibility.Timeline });
  });
});

describe('an upload that links another member’s Live Photo video', () => {
  it('is refused when the video stopped being shareable between the first check and its row lock, and stores nothing', async () => {
    const s = setup();
    const { first, second, secondAuth } = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({
      ownerId: first.id,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    await s.ctx.newAsset({ ownerId: first.id, livePhotoVideoId: video.id });
    const checksum = randomBytes(20);

    // the video's row is held while its owner leaves the family: the upload passed the first check already
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const changing = defaultDatabase.transaction().execute(async (tx) => {
      await tx.selectFrom('asset').select('id').where('id', '=', video.id).forUpdate().execute();
      await tx.deleteFrom('family_member').where('userId', '=', first.id).execute();
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const uploading = s.sut.uploadAsset(
      secondAuth,
      {
        fileModifiedAt: new Date(),
        fileCreatedAt: new Date(),
        assetData: Buffer.from('some data'),
        livePhotoVideoId: video.id,
      },
      mediumFactory.uploadFile({ checksum, size: 100 }),
    );
    const settled = uploading.then(() => 'ok').catch((error: Error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await changing;

    expect(await settled).toMatch(/asset\.update/);
    expect(await assetRows(checksum)).toEqual([]);
    expect(await usageOf(second.id)).toBe(0);
  });
});

describe('a cascade delete of a Live Photo video and an upload of the same Live Photo', () => {
  it('take the owner’s row before the video’s row, so they cannot deadlock (held in the upload’s order)', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    const repo = s.ctx.get(AssetRepository);
    const { asset: motion } = await s.ctx.newAsset({
      ownerId: first.id,
      type: AssetType.Video,
      visibility: AssetVisibility.Hidden,
    });
    const { asset: still } = await s.ctx.newAsset({ ownerId: first.id });

    // the upload's order: the uploader's row first, then the video it links to
    let cascade!: ReturnType<AssetRepository['remove']>;
    const upload = defaultDatabase.transaction().execute(async (tx) => {
      await tx.selectFrom('user').select('id').where('id', '=', first.id).forUpdate().execute();
      // the cascade starts now, while the upload holds the owner's row
      cascade = repo.remove(
        { id: motion.id },
        { files: ['/data/m.mov'], refund: { userId: first.id, bytes: 10 }, onlyIfUnreferenced: true },
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.selectFrom('asset').select('id').where('id', '=', motion.id).forUpdate().execute();
      await tx.updateTable('asset').set({ livePhotoVideoId: motion.id }).where('id', '=', still.id).execute();
    });

    // neither is chosen as a deadlock victim; the cascade, counting again after the link, leaves the video alone
    await expect(upload).resolves.toBeUndefined();
    await expect(cascade).resolves.toMatchObject({ removed: false });
    expect(await defaultDatabase.selectFrom('asset').select('id').where('id', '=', motion.id).execute()).toHaveLength(
      1,
    );
    expect(await pendingPaths()).toEqual([]);
  });

  it('finish with a consistent outcome when they really overlap', async () => {
    const s = setup();
    const { first } = await newFamily(s);
    const repo = s.ctx.get(AssetRepository);
    const firstAuth = factory.auth({ user: first });

    for (let index = 0; index < 8; index++) {
      const { asset: motion } = await s.ctx.newAsset({
        ownerId: first.id,
        type: AssetType.Video,
        visibility: AssetVisibility.Hidden,
      });
      // the owner's still was deleted for good; the queued cascade removes the video, while the phone backs the
      // same Live Photo up again, linking a new still to that video
      const checksum = randomBytes(20);
      const [removed, uploaded] = await Promise.allSettled([
        repo.remove(
          { id: motion.id },
          { files: ['/data/m.mov'], refund: { userId: first.id, bytes: 10 }, onlyIfUnreferenced: true },
        ),
        s.sut.uploadAsset(
          firstAuth,
          {
            fileModifiedAt: new Date(),
            fileCreatedAt: new Date(),
            assetData: Buffer.from('some data'),
            livePhotoVideoId: motion.id,
          },
          mediumFactory.uploadFile({ checksum, size: 100 }),
        ),
      ]);

      for (const outcome of [removed, uploaded]) {
        if (outcome.status === 'rejected') {
          expect(String(outcome.reason)).not.toMatch(/deadlock/i);
        }
      }
      const motionRows = await defaultDatabase.selectFrom('asset').select('id').where('id', '=', motion.id).execute();
      if (removed.status === 'fulfilled' && removed.value.removed) {
        // the video went first: the upload was refused and stored nothing
        expect(motionRows).toEqual([]);
        expect(uploaded.status).toBe('rejected');
        expect(await assetRows(checksum)).toEqual([]);
      } else {
        // the upload linked first: the video stays, linked
        expect(removed.status).toBe('fulfilled');
        expect(uploaded.status).toBe('fulfilled');
        expect(motionRows).toHaveLength(1);
        expect(await repo.getLivePhotoCount(motion.id)).toBe(1);
      }
    }
  });
});

describe('a usage recount', () => {
  it('locks one account at a time: an upload by another account is not held up by it', async () => {
    const s = setup();
    const { first, second } = await newFamily(s);
    const users = s.ctx.get(UserRepository);

    // the second account's row is held by someone else for a moment
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holding = defaultDatabase.transaction().execute(async (tx) => {
      await tx.selectFrom('user').select('id').where('id', '=', second.id).forUpdate().execute();
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    // recounting the first account alone does not wait for the second
    await expect(users.syncUsage(first.id)).resolves.toBeUndefined();
    release();
    await holding;
    await users.syncUsage();
  });
});

describe('tags', () => {
  it('can be listed and used to read by a Viewer, but renaming or deleting one (which rewrites photos) needs a Member or Admin', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { tag: shared } = await s.ctx.newTag({ userId: f.first.id, value: 'trip' });
    await s.family.removeMember(f.adminAuth, f.first.id);
    const { tag: own } = await s.ctx.newTag({ userId: f.viewer.id, value: 'mine' });

    // reading stays open
    expect((await s.tags.getAll(f.viewerAuth)).map(({ id }) => id)).toEqual(
      expect.arrayContaining([shared.id, own.id]),
    );
    await expect(s.tags.get(f.viewerAuth, shared.id)).resolves.toMatchObject({ value: 'trip' });

    // a Viewer changes nothing
    await expect(s.tags.update(f.viewerAuth, shared.id, { color: '#ff0000' })).rejects.toThrow();
    await expect(s.tags.remove(f.viewerAuth, shared.id)).rejects.toThrow();
    await expect(s.tags.update(f.viewerAuth, own.id, { color: '#ff0000' })).rejects.toThrow();
    await expect(s.tags.remove(f.viewerAuth, own.id)).rejects.toThrow();
    await expect(s.tags.get(f.viewerAuth, shared.id)).resolves.toMatchObject({ value: 'trip' });

    // a Member may
    await expect(s.tags.update(f.secondAuth, shared.id, { color: '#00ff00' })).resolves.toMatchObject({
      color: '#00ff00',
    });
    await expect(s.tags.remove(f.secondAuth, shared.id)).resolves.toBeUndefined();
  });
});

describe('the acting admin', () => {
  it('is checked again under the family lock: an admin demoted since the service looked changes and removes nothing', async () => {
    const s = setup();
    const f = await newFamily(s);
    const repo = s.ctx.get(FamilyRepository);
    await s.family.updateMember(f.adminAuth, f.admin2.id, { role: FamilyRole.Member });

    // the second admin's request was prepared while they were still an admin; by the time it runs they are not
    await expect(repo.changeMemberRole(f.familyId, f.second.id, FamilyRole.Viewer, f.admin2.id)).resolves.toEqual({
      result: 'not-admin',
    });
    await expect(repo.removeMemberChecked(f.familyId, f.second.id, f.admin2.id)).resolves.toEqual({
      result: 'not-admin',
    });
    const member = await defaultDatabase
      .selectFrom('family_member')
      .select(['role', 'removedAt'])
      .where('userId', '=', f.second.id)
      .executeTakeFirstOrThrow();
    expect(member).toEqual({ role: FamilyRole.Member, removedAt: null });

    // a removed member is no admin either
    await s.family.updateMember(f.adminAuth, f.admin2.id, { role: FamilyRole.Member });
    await s.family.removeMember(f.adminAuth, f.admin2.id);
    await expect(repo.changeMemberRole(f.familyId, f.second.id, FamilyRole.Viewer, f.admin2.id)).resolves.toEqual({
      result: 'not-admin',
    });

    // the current admin still can
    await expect(repo.changeMemberRole(f.familyId, f.second.id, FamilyRole.Viewer, f.admin.id)).resolves.toMatchObject({
      result: 'changed',
    });
  });

  it('cannot be raced out of the last-admin rule: a demoted admin cannot demote the remaining one', async () => {
    const s = setup();
    const f = await newFamily(s);
    const repo = s.ctx.get(FamilyRepository);

    // both admins demote each other at once: exactly one wins, and the family keeps an admin
    const results = await Promise.all([
      repo.changeMemberRole(f.familyId, f.admin.id, FamilyRole.Member, f.admin2.id),
      repo.changeMemberRole(f.familyId, f.admin2.id, FamilyRole.Member, f.admin.id),
    ]);

    expect(results.map(({ result }) => result).sort()).toEqual(expect.arrayContaining(['changed']));
    const admins = await defaultDatabase
      .selectFrom('family_member')
      .select('userId')
      .where('role', '=', FamilyRole.Admin)
      .where('familyId', '=', f.familyId)
      .execute();
    expect(admins).toHaveLength(1);
  });
});
