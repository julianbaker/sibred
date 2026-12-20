/* eslint-disable unicorn/consistent-function-scoping, unicorn/no-await-expression-member */
import { Kysely } from 'kysely';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import {
  AlbumUserRole,
  AssetFileType,
  AssetVisibility,
  JobName,
  Permission,
  SyncEntityType,
  SyncRequestType,
} from 'src/enum.js';
import { FamilyAlbumService } from 'src/family/family-album.service.js';
import { familyApplyFavorites, familyMaskMotionIds } from 'src/family/family-favorites.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { ActivityRepository } from 'src/repositories/activity.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { DownloadRepository } from 'src/repositories/download.repository.js';
import { EmailRepository } from 'src/repositories/email.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { MemoryRepository } from 'src/repositories/memory.repository.js';
import { NotificationRepository } from 'src/repositories/notification.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { ActivityService } from 'src/services/activity.service.js';
import { AlbumService } from 'src/services/album.service.js';
import { AssetService } from 'src/services/asset.service.js';
import { DownloadService } from 'src/services/download.service.js';
import { DuplicateService } from 'src/services/duplicate.service.js';
import { NotificationService } from 'src/services/notification.service.js';
import { SearchService } from 'src/services/search.service.js';
import { StackService } from 'src/services/stack.service.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { TrashService } from 'src/services/trash.service.js';
import { checkAccess } from 'src/utils/access.js';
import { SyncTestContext, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
Album grants never widen the family rule (a Hidden Live Photo video whose still is gone, a trashed photo of
someone else), album-filtered searches keep trash and Hidden private, Viewers change only their own unpublished albums, and the people
filter cannot widen a personal list.
*/

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  ActivityRepository,
  AlbumRepository,
  AlbumUserRepository,
  AssetJobRepository,
  AssetRepository,
  ConfigRepository,
  SystemMetadataRepository,
  ClusterGroupRepository,
  DatabaseRepository,
  DownloadRepository,
  FamilyRepository,
  MapRepository,
  PersonRepository,
  SearchRepository,
  StackRepository,
  UserRepository,
];
const mock = [
  LoggingRepository,
  EventRepository,
  EmailRepository,
  JobRepository,
  NotificationRepository,
  WebsocketRepository,
];

const make = <T extends new (...args: any[]) => any>(service: T) =>
  newMediumService(service, { database: defaultDatabase, real, mock });

const setup = () => {
  const family = make(FamilyService);
  const albumService = make(AlbumService);
  const emit = albumService.ctx.getMock(EventRepository).emit.mockResolvedValue();
  const { ctx } = family;
  return {
    ctx,
    emit,
    family: family.sut as FamilyService,
    albums: albumService.sut as AlbumService,
    familyAlbums: make(FamilyAlbumService).sut as FamilyAlbumService,
    downloads: make(DownloadService).sut as DownloadService,
    timeline: make(TimelineService).sut as TimelineService,
    search: make(SearchService).sut as SearchService,
    stacks: make(StackService).sut as StackService,
    access: ctx.get(AccessRepository),
    notifications: make(NotificationService),
    assets: make(AssetService).sut as AssetService,
    activity: make(ActivityService).sut as ActivityService,
    trash: make(TrashService).sut as TrashService,
    duplicates: make(DuplicateService).sut as DuplicateService,
  };
};

type Setup = ReturnType<typeof setup>;

const newFamily = async (s: Setup) => {
  const { ctx, family } = s;
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: ann } = await ctx.newUser({ name: 'Ann' });
  const { user: bob } = await ctx.newUser({ name: 'Bob' });
  const { user: viewer } = await ctx.newUser({ name: 'Vi' });
  const { user: carol } = await ctx.newUser({ name: 'Carol' });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  await family.create(adminAuth, {});
  for (const [user, role] of [
    [ann, FamilyRole.Member],
    [bob, FamilyRole.Member],
    [viewer, FamilyRole.Viewer],
    [carol, FamilyRole.Member],
  ] as const) {
    await family.addMember(adminAuth, { userId: user.id, role });
  }
  return {
    admin,
    ann,
    bob,
    viewer,
    carol,
    adminAuth,
    annAuth: factory.auth({ user: ann }),
    bobAuth: factory.auth({ user: bob }),
    viewerAuth: factory.auth({ user: viewer }),
    carolAuth: factory.auth({ user: carol }),
  };
};

type Auth = ReturnType<typeof factory.auth>;

const canDo = async (s: Setup, auth: Auth, permission: Permission, id: string) => {
  const allowed = await checkAccess(s.access, { auth, permission, ids: [id] });
  return allowed.has(id);
};

const sum = (buckets: { count: number }[]) => buckets.reduce((total, { count }) => total + count, 0);

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  await defaultDatabase.deleteFrom('family').execute();
});

describe('album grants and the family rule', () => {
  // ann uploads a video; bob adds it to his album; ann later links it to a still and trashes the still
  const videoUnderATrashedStill = async (s: Setup) => {
    const f = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id });
    await s.ctx.newExif({ assetId: video.id, latitude: 52.5, longitude: 13.4, fileSizeInByte: 10 });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id });
    await s.ctx.newAlbumAsset({ albumId: album.id, assetId: video.id });
    expect(await canDo(s, f.bobAuth, Permission.AssetDownload, video.id)).toBe(true);

    await defaultDatabase
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Hidden })
      .where('id', '=', video.id)
      .execute();
    const { asset: still } = await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: video.id });
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', still.id).execute();
    return { f, video, album };
  };

  it('stops an album from granting a Hidden video once its still is trashed', async () => {
    const s = setup();
    const { f, video } = await videoUnderATrashedStill(s);

    for (const permission of [Permission.AssetRead, Permission.AssetView, Permission.AssetDownload]) {
      expect(await canDo(s, f.bobAuth, permission, video.id)).toBe(false);
    }
    await expect(s.downloads.getDownloadInfo(f.bobAuth, { assetIds: [video.id] })).rejects.toThrow('no asset.download');
  });

  it('keeps the album’s Hidden video readable while its still is live', async () => {
    const s = setup();
    const { f, video } = await videoUnderATrashedStill(s);
    await defaultDatabase
      .updateTable('asset')
      .set({ deletedAt: null })
      .where('livePhotoVideoId', '=', video.id)
      .execute();

    expect(await canDo(s, f.bobAuth, Permission.AssetDownload, video.id)).toBe(true);
  });

  it('leaves such a video out of the album’s map pins and download manifest', async () => {
    const s = setup();
    const { f, video, album } = await videoUnderATrashedStill(s);
    const { asset: visible } = await s.ctx.newAsset({ ownerId: f.ann.id });
    await s.ctx.newExif({ assetId: visible.id, latitude: 1, longitude: 2, fileSizeInByte: 10 });
    await s.ctx.newAlbumAsset({ albumId: album.id, assetId: visible.id });

    const pins = await s.albums.getMapMarkers(f.bobAuth, album.id);
    expect(pins.map(({ id }) => id)).toEqual([visible.id]);
    const info = await s.downloads.getDownloadInfo(f.bobAuth, { albumId: album.id });
    expect(info.archives.flatMap(({ assetIds }) => assetIds)).toEqual([visible.id]);
    expect(video.id).not.toBe(visible.id);
  });

  it('never grants a Locked photo through an album', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id });
    await s.ctx.newAlbumAsset({ albumId: album.id, assetId: asset.id });
    await defaultDatabase
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Locked })
      .where('id', '=', asset.id)
      .execute();

    expect(await canDo(s, f.bobAuth, Permission.AssetRead, asset.id)).toBe(false);
  });
});

describe('album-filtered search', () => {
  const setupAlbum = async (s: Setup) => {
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id });
    const { asset: live } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: theirTrash } = await s.ctx.newAsset({ ownerId: f.ann.id, deletedAt: new Date() });
    const { asset: myTrash } = await s.ctx.newAsset({ ownerId: f.bob.id, deletedAt: new Date() });
    const { asset: theirHidden } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
    for (const { id } of [live, theirTrash, myTrash, theirHidden]) {
      await s.ctx.newAlbumAsset({ albumId: album.id, assetId: id });
    }
    return { f, album, live, theirTrash, myTrash, theirHidden };
  };

  it('keeps others’ trashed and Hidden photos out of a legacy search with an album', async () => {
    const s = setup();
    const { f, album, live, myTrash } = await setupAlbum(s);
    const auth = factory.auth({ user: f.bob, session: { hasElevatedPermission: true } });

    const response = await s.search.searchMetadata(auth, { size: 250, albumIds: [album.id], withDeleted: true });
    expect(response.assets.items.map(({ id }) => id).toSorted()).toEqual([live.id, myTrash.id].toSorted());
    const random = await s.search.searchRandom(auth, { size: 250, albumIds: [album.id], withDeleted: true });
    // random covers only your own uploads once trash is asked for
    expect(random.map(({ id }) => id)).toEqual([myTrash.id]);
  });

  it('keeps them out of a V3 search confined to an album, and out of a mixed `or`', async () => {
    const s = setup();
    const { f, album, live, myTrash } = await setupAlbum(s);
    const auth = factory.auth({ user: f.bob, session: { hasElevatedPermission: true } });

    const confined = await s.search.searchMetadata(auth, {
      size: 250,
      filter: { albumIds: { any: [album.id] } } as any,
    });
    expect(confined.assets.items.map(({ id }) => id)).toEqual(expect.arrayContaining([live.id]));
    expect(confined.assets.items.map(({ id }) => id)).not.toContain(
      (
        await defaultDatabase
          .selectFrom('asset')
          .select('id')
          .where('ownerId', '=', f.ann.id)
          .where('deletedAt', 'is not', null)
          .executeTakeFirstOrThrow()
      ).id,
    );
    const mixed = await s.search.searchMetadata(auth, {
      size: 250,
      filter: { or: [{ albumIds: { any: [album.id] } }, { visibility: { eq: AssetVisibility.Timeline } }] } as any,
    });
    const ids = mixed.assets.items.map(({ id }) => id);
    const others = await defaultDatabase
      .selectFrom('asset')
      .select('id')
      .where('ownerId', '=', f.ann.id)
      .where((eb) => eb.or([eb('deletedAt', 'is not', null), eb('visibility', '=', AssetVisibility.Hidden)]))
      .execute();
    for (const { id } of others) {
      expect(ids).not.toContain(id);
    }
    expect(ids).toEqual(expect.arrayContaining([live.id]));
    expect(myTrash.id).toBeDefined();
  });
});

describe('the people filter on personal lists', () => {
  it('does not widen Trash through an album the caller owns', async () => {
    const s = setup();
    const f = await newFamily(s);
    const past = new Date('2020-06-15T12:00:00.000Z');
    const { asset: trashed } = await s.ctx.newAsset({
      ownerId: f.ann.id,
      deletedAt: new Date(),
      localDateTime: past,
      fileCreatedAt: past,
    });
    const { asset: mine } = await s.ctx.newAsset({
      ownerId: f.bob.id,
      deletedAt: new Date(),
      localDateTime: past,
      fileCreatedAt: past,
    });
    for (const { id } of [trashed, mine]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
    }
    const { person } = await s.ctx.newPerson({ ownerId: f.ann.id, name: 'Grandma' });
    const { person: myPerson } = await s.ctx.newPerson({ ownerId: f.bob.id, name: 'Grandma' });
    await s.ctx.newAssetFace({ assetId: trashed.id, personGroupId: person.personGroupId });
    await s.ctx.newAssetFace({ assetId: mine.id, personGroupId: myPerson.personGroupId });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id });
    await s.ctx.newAlbumAsset({ albumId: album.id, assetId: trashed.id });

    for (const personId of [person.personGroupId, myPerson.personGroupId]) {
      const buckets = await s.timeline.getTimeBuckets(f.bobAuth, { isTrashed: true, personId });
      const ids: string[] = [];
      for (const { timeBucket } of buckets) {
        const day = JSON.parse(await s.timeline.getTimeBucket(f.bobAuth, { isTrashed: true, personId, timeBucket }));
        ids.push(...day.id);
      }
      expect(sum(buckets)).toBe(ids.length);
      expect(ids).not.toContain(trashed.id);
    }
  });
});

describe('a Viewer changes no published album', () => {
  it('hands a demoted owner’s published album to the admin, and the owner can no longer rename, delete or change it', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    const { asset } = await s.ctx.newAsset({ ownerId: f.bob.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);
    await s.family.updateMember(f.adminAuth, f.ann.id, { role: FamilyRole.Viewer });

    // with no editors the album passes to the admin making the change, so it is no longer hers
    expect(await s.familyAlbums.get(f.adminAuth, album.id)).toMatchObject({ ownerId: f.admin.id });
    await expect(s.albums.update(f.annAuth, album.id, { albumName: 'Mine' })).rejects.toThrow();
    await expect(s.albums.addAssets(f.annAuth, album.id, { ids: [asset.id] })).rejects.toThrow();
    await expect(s.albums.removeAssets(f.annAuth, album.id, { ids: [asset.id] })).rejects.toThrow();
    await expect(s.albums.addUsers(f.annAuth, album.id, { albumUsers: [] } as any)).rejects.toThrow('Viewers');
    await expect(s.albums.delete(f.annAuth, album.id)).rejects.toThrow();
    await expect(s.familyAlbums.makePrivate(f.annAuth, album.id)).rejects.toThrow();
    // comments and likes stay open, and the album stays readable
    expect(await canDo(s, f.annAuth, Permission.AlbumRead, album.id)).toBe(true);
    expect(await canDo(s, f.annAuth, Permission.ActivityCreate, album.id)).toBe(true);
  });

  it('stops a demoted editor from adding to an album they edited', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [f.bob.id] } as any);
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
    expect(await s.albums.addAssets(f.bobAuth, album.id, { ids: [asset.id] })).toEqual([
      { id: asset.id, success: true },
    ]);

    await s.family.updateMember(f.adminAuth, f.bob.id, { role: FamilyRole.Viewer });
    const { asset: another } = await s.ctx.newAsset({ ownerId: f.ann.id });

    await expect(s.albums.addAssets(f.bobAuth, album.id, { ids: [another.id] })).rejects.toThrow();
    await expect(s.albums.removeAssets(f.bobAuth, album.id, { ids: [asset.id] })).rejects.toThrow();
  });

  it('shows a Viewer reading a published album no adding or removing controls, even after they owned it', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);
    expect((await s.familyAlbums.get(f.annAuth, album.id)).canRemoveAny).toBe(true);
    expect((await s.familyAlbums.getAll(f.annAuth)).find((a) => a.albumId === album.id)?.canAdd).toBe(true);

    await s.family.updateMember(f.adminAuth, f.ann.id, { role: FamilyRole.Viewer });

    const detail = await s.familyAlbums.get(f.annAuth, album.id);
    expect(detail.canAdd).toBe(false);
    expect(detail.canRemoveAny).toBe(false);
    expect((await s.familyAlbums.getAll(f.annAuth)).find((a) => a.albumId === album.id)?.canAdd).toBe(false);
  });
});

describe('a Viewer’s own albums, trash and duplicates (owner 2026-12-20)', () => {
  it('makes an album of their own, renames it, adds and removes family photos in it, and never publishes or shares it', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });

    const album = await s.albums.create(f.viewerAuth, { albumName: 'Mine' } as any);
    expect(await s.albums.addAssets(f.viewerAuth, album.id, { ids: [asset.id] })).toEqual([
      { id: asset.id, success: true },
    ]);
    const mine = (await s.familyAlbums.getAll(f.viewerAuth)).find(({ albumId }) => albumId === album.id);
    expect(mine).toMatchObject({ isOwner: true, published: false, canAdd: true });
    expect(await s.familyAlbums.get(f.viewerAuth, album.id)).toMatchObject({ canAdd: true, canRemoveAny: true });
    expect(await s.albums.removeAssets(f.viewerAuth, album.id, { ids: [asset.id] })).toEqual([
      { id: asset.id, success: true },
    ]);
    expect(await s.albums.update(f.viewerAuth, album.id, { albumName: 'Renamed' })).toMatchObject({
      albumName: 'Renamed',
    });

    await expect(s.familyAlbums.publish(f.viewerAuth, album.id, { userIds: [] } as any)).rejects.toThrow();
    await expect(
      s.albums.create(f.viewerAuth, { albumName: 'Shared', albumUsers: [{ userId: f.ann.id }] } as any),
    ).rejects.toThrow('Viewers');
    // nobody else reads or adds to a Viewer's album
    expect(await canDo(s, f.annAuth, Permission.AlbumRead, album.id)).toBe(false);
    expect(await canDo(s, f.annAuth, Permission.AlbumAssetCreate, album.id)).toBe(false);

    await s.albums.delete(f.viewerAuth, album.id);
    await expect(s.albums.get(f.viewerAuth, album.id)).rejects.toThrow();
  });

  it('adds nothing to, renames and deletes no album that is not their own', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });

    await expect(s.albums.addAssets(f.viewerAuth, album.id, { ids: [asset.id] })).rejects.toThrow();
    expect(await canDo(s, f.viewerAuth, Permission.AlbumAssetDelete, album.id)).toBe(false);
    expect(await canDo(s, f.viewerAuth, Permission.AlbumUpdate, album.id)).toBe(false);
    expect(await canDo(s, f.viewerAuth, Permission.AlbumDelete, album.id)).toBe(false);
  });

  it('sees and downloads their own trash but restores none of it', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.viewer.id, deletedAt: new Date() });

    expect(await canDo(s, f.viewerAuth, Permission.AssetRead, asset.id)).toBe(true);
    expect(await canDo(s, f.viewerAuth, Permission.AssetDownload, asset.id)).toBe(true);
    await expect(s.trash.restoreAssets(f.viewerAuth, { ids: [asset.id] })).rejects.toThrow('Viewers');
    await expect(s.trash.restore(f.viewerAuth)).rejects.toThrow('Viewers');
    await expect(s.trash.empty(f.viewerAuth)).rejects.toThrow('Viewers');
  });

  it('clears no duplicate mark', async () => {
    const s = setup();
    const f = await newFamily(s);
    const duplicateId = crypto.randomUUID();
    await s.ctx.newAsset({ ownerId: f.viewer.id, duplicateId });
    await s.ctx.newAsset({ ownerId: f.viewer.id, duplicateId });

    await expect(s.duplicates.delete(f.viewerAuth, duplicateId)).rejects.toThrow('Viewers');
  });
});

describe('becoming a Viewer hands over published albums (owner 2026-12-20)', () => {
  it('gives a published album to its longest-standing editor, keeps its photos and the other editors', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [f.bob.id] } as any);
    await s.familyAlbums.setEditors(f.annAuth, album.id, { userIds: [f.bob.id, f.carol.id] } as any);
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
    await s.albums.addAssets(f.annAuth, album.id, { ids: [asset.id] });

    await s.family.updateMember(f.adminAuth, f.ann.id, { role: FamilyRole.Viewer });

    const state = await s.familyAlbums.get(f.bobAuth, album.id);
    expect(state).toMatchObject({ ownerId: f.bob.id, isOwner: true, published: true, editorIds: [f.carol.id] });
    expect((await s.albums.get(f.bobAuth, album.id)).assetCount).toBe(1);
    // the Viewer reads it like anyone in the family, and changes nothing on it
    expect(await canDo(s, f.annAuth, Permission.AlbumRead, album.id)).toBe(true);
    expect(await canDo(s, f.annAuth, Permission.AlbumUpdate, album.id)).toBe(false);
    expect(await canDo(s, f.annAuth, Permission.AlbumAssetCreate, album.id)).toBe(false);
    expect(await canDo(s, f.annAuth, Permission.AlbumDelete, album.id)).toBe(false);
  });

  it('gives a published album with no editors to the admin making the change', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);

    await s.family.updateMember(f.adminAuth, f.ann.id, { role: FamilyRole.Viewer });

    expect(await s.familyAlbums.get(f.adminAuth, album.id)).toMatchObject({ ownerId: f.admin.id, isOwner: true });
  });

  it('leaves their private albums with them', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });

    await s.family.updateMember(f.adminAuth, f.ann.id, { role: FamilyRole.Viewer });

    expect(await s.familyAlbums.get(f.annAuth, album.id)).toMatchObject({
      ownerId: f.ann.id,
      isOwner: true,
      published: false,
      canAdd: true,
    });
  });
});

describe('stacks and album notifications', () => {
  it('finds another member’s stack by a primary photo you can read', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: primary } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: second } = await s.ctx.newAsset({ ownerId: f.ann.id });
    for (const { id } of [primary, second]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
    }
    const { stack } = await s.ctx.newStack({ ownerId: f.ann.id }, [primary.id, second.id]);

    const found = await s.stacks.search(f.bobAuth, { primaryAssetId: primary.id });
    expect(found.map(({ id }) => id)).toEqual([stack.id]);
    const { asset: lockedPrimary } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Locked });
    await s.ctx.newExif({ assetId: lockedPrimary.id, make: 'Canon' });
    await s.ctx.newStack({ ownerId: f.ann.id }, [
      lockedPrimary.id,
      (await s.ctx.newAsset({ ownerId: f.ann.id })).asset.id,
    ]);
    await expect(s.stacks.search(f.bobAuth, { primaryAssetId: lockedPrimary.id })).resolves.toEqual([]);
  });

  it('tells every current member about a published album’s update, not removed ones or the actor', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    const { asset } = await s.ctx.newAsset({ ownerId: f.bob.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);
    await s.family.removeMember(f.adminAuth, f.carol.id);

    await s.albums.addAssets(f.bobAuth, album.id, { ids: [asset.id] }).catch(() => void 0);
    const { asset: own } = await s.ctx.newAsset({ ownerId: f.ann.id });
    s.emit.mockClear();
    await s.albums.addAssets(f.annAuth, album.id, { ids: [own.id] });

    const [, payload] = s.emit.mock.calls.find(([name]) => name === 'AlbumUpdate')!;
    expect(new Set((payload as any).recipientIds)).toEqual(new Set([f.admin.id, f.bob.id, f.viewer.id]));
  });

  it('tells only the owner and editors about a private album’s update', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    await s.ctx.newAlbumUser({ albumId: album.id, userId: f.bob.id, role: AlbumUserRole.Editor });
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
    s.emit.mockClear();

    await s.albums.addAssets(f.annAuth, album.id, { ids: [asset.id] });

    const [, payload] = s.emit.mock.calls.find(([name]) => name === 'AlbumUpdate')!;
    expect((payload as any).recipientIds).toEqual([f.bob.id]);
  });

  it('tells every member about a removal from a published album, and a rename answers shared', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id }, [asset.id]);
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);

    const renamed = await s.albums.update(f.annAuth, album.id, { albumName: 'Renamed' });
    expect(renamed.shared).toBe(true);

    s.emit.mockClear();
    await s.albums.removeAssets(f.annAuth, album.id, { ids: [asset.id] });
    const [, payload] = s.emit.mock.calls.find(([name]) => name === 'AlbumUpdate')!;
    expect(new Set((payload as any).userIds)).toEqual(
      new Set([f.admin.id, f.ann.id, f.bob.id, f.viewer.id, f.carol.id]),
    );
  });
});

describe('favorites on another member’s photos', () => {
  it('shows the caller’s own bookmark, not the uploader’s flag, on a stack and a single photo', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: primary } = await s.ctx.newAsset({ ownerId: f.ann.id, isFavorite: true });
    const { asset: second } = await s.ctx.newAsset({ ownerId: f.ann.id, isFavorite: false });
    for (const { id } of [primary, second]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
    }
    const { stack } = await s.ctx.newStack({ ownerId: f.ann.id }, [primary.id, second.id]);
    const familyRepository = s.ctx.get(FamilyRepository);
    await familyRepository.setFavorites(f.bob.id, [second.id], true);

    // the response interceptor applies the caller's favorites to every photo in a body, stacks and photos alike
    const body = await s.stacks.get(f.bobAuth, stack.id);
    await familyApplyFavorites({ family: familyRepository }, f.bobAuth, body);
    expect(Object.fromEntries(body.assets.map(({ id, isFavorite }) => [id, isFavorite]))).toEqual({
      [primary.id]: false,
      [second.id]: true,
    });
    const single = mapAsset((await s.ctx.get(AssetRepository).getById(primary.id, { exifInfo: true })) as any, {
      auth: f.bobAuth,
    });
    await familyApplyFavorites({ family: familyRepository }, f.bobAuth, single);
    expect(single.isFavorite).toBe(false);
  });
});

describe('album sync', () => {
  it('sends only what the family rule lets the member read', async () => {
    const sync = new SyncTestContext(defaultDatabase);
    const family = newMediumService(FamilyService, { database: defaultDatabase, real, mock });
    const { user: admin } = await sync.newUser({ isAdmin: true });
    const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
    await family.sut.create(adminAuth, {});
    const { user: ann } = await sync.newUser();
    const { auth: bobAuth, user: bob } = await sync.newSyncAuthUser();
    await family.sut.addMember(adminAuth, { userId: ann.id, role: FamilyRole.Member });
    await family.sut.addMember(adminAuth, { userId: bob.id, role: FamilyRole.Member });

    const { album } = await sync.newAlbum({ ownerId: ann.id });
    await sync.newAlbumUser({ albumId: album.id, userId: bob.id, role: AlbumUserRole.Editor });
    const { asset: live } = await sync.newAsset({ ownerId: ann.id });
    const { asset: trashed } = await sync.newAsset({ ownerId: admin.id, deletedAt: new Date() });
    const { asset: locked } = await sync.newAsset({ ownerId: admin.id, visibility: AssetVisibility.Locked });
    const { asset: orphanVideo } = await sync.newAsset({ ownerId: admin.id, visibility: AssetVisibility.Hidden });
    for (const { id } of [live, trashed, locked, orphanVideo]) {
      await sync.newAlbumAsset({ albumId: album.id, assetId: id });
      await sync.newExif({ assetId: id, make: 'Canon' });
    }

    const response = await sync.syncStream(bobAuth, [
      SyncRequestType.AlbumsV2,
      SyncRequestType.AlbumAssetsV2,
      SyncRequestType.AlbumToAssetsV1,
      SyncRequestType.AlbumAssetExifsV1,
    ]);
    const idsOf = (type: SyncEntityType, key: 'id' | 'assetId') =>
      response
        .filter((item: any) => item.type === type)
        .map((item: any) => item.data[key])
        .toSorted((a: string, b: string) => a.localeCompare(b));

    expect(idsOf(SyncEntityType.AlbumAssetCreateV2, 'id')).toEqual([live.id]);
    expect(idsOf(SyncEntityType.AlbumToAssetV1, 'assetId')).toEqual([live.id]);
    expect(idsOf(SyncEntityType.AlbumAssetExifCreateV1, 'assetId')).toEqual([live.id]);
  });
});

describe('album covers and Hidden photos in albums', () => {
  const hide = (id: string) =>
    defaultDatabase.updateTable('asset').set({ visibility: AssetVisibility.Hidden }).where('id', '=', id).execute();

  it('replaces a trashed or Hidden cover and never inlines it in an email', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: gone } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: live } = await s.ctx.newAsset({ ownerId: f.bob.id, fileCreatedAt: new Date('2020-01-01') });
    await s.ctx.newAssetFile({ assetId: gone.id, type: AssetFileType.Thumbnail, path: '/thumbs/gone.jpg' });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id, albumThumbnailAssetId: gone.id }, [gone.id, live.id]);
    const albums = s.ctx.get(AlbumRepository);
    const jobs = s.ctx.get(AssetJobRepository);

    expect(await jobs.getAlbumThumbnailFiles(gone.id, AssetFileType.Thumbnail)).toHaveLength(1);
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', gone.id).execute();
    expect(await jobs.getAlbumThumbnailFiles(gone.id, AssetFileType.Thumbnail)).toEqual([]);
    await albums.updateThumbnails();
    expect((await albums.getById(album.id))?.albumThumbnailAssetId).toBe(live.id);

    await hide(live.id);
    await albums.updateThumbnails();
    expect((await albums.getById(album.id))?.albumThumbnailAssetId).toBeNull();
  });

  it('refuses a cover the family rule does not show every reader', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: ok } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: hidden } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: trashed } = await s.ctx.newAsset({ ownerId: f.ann.id, deletedAt: new Date() });
    await hide(hidden.id);
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [ok.id, hidden.id, trashed.id]);

    for (const id of [hidden.id, trashed.id]) {
      await expect(s.albums.update(f.bobAuth, album.id, { albumThumbnailAssetId: id })).rejects.toThrow(
        'Invalid album thumbnail',
      );
    }
    await expect(s.albums.update(f.bobAuth, album.id, { albumThumbnailAssetId: ok.id })).resolves.toBeDefined();
  });

  it('keeps another member’s Hidden photo out of an album’s timeline', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: theirs } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: mine } = await s.ctx.newAsset({ ownerId: f.bob.id });
    for (const { id } of [theirs, mine]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
      await hide(id);
    }
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [theirs.id, mine.id]);

    const dto = { albumId: album.id, visibility: AssetVisibility.Hidden };
    const buckets = await s.timeline.getTimeBuckets(f.bobAuth, dto);
    const ids: string[] = [];
    for (const { timeBucket } of buckets) {
      const raw = await s.timeline.getTimeBucket(f.bobAuth, { ...dto, timeBucket });
      ids.push(...JSON.parse(raw).id);
    }
    expect(sum(buckets)).toBe(1);
    expect(ids).toEqual([mine.id]);
  });

  it('stops an album from letting someone add another member’s Hidden photo', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: theirs } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: shown } = await s.ctx.newAsset({ ownerId: f.ann.id });
    await hide(theirs.id);
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [theirs.id, shown.id]);
    expect(album.id).toBeDefined();

    expect(await canDo(s, f.bobAuth, Permission.AssetShare, theirs.id)).toBe(false);
    expect(await canDo(s, f.bobAuth, Permission.AssetShare, shown.id)).toBe(true);
  });

  it('queues an invite with the album id and no attachment; the cover is resolved when it is sent', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: cover } = await s.ctx.newAsset({ ownerId: f.ann.id });
    await s.ctx.newAssetFile({ assetId: cover.id, type: AssetFileType.Thumbnail, path: '/thumbs/cover.jpg' });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id, albumThumbnailAssetId: cover.id }, [cover.id]);
    await s.familyAlbums.publish(f.bobAuth, album.id, { userIds: [] } as any);
    s.notifications.ctx.getMock(EmailRepository).renderEmail.mockResolvedValue({ html: '', text: '' });
    const jobs = s.notifications.ctx.getMock(JobRepository);
    jobs.queue.mockResolvedValue();
    s.notifications.ctx.getMock(NotificationRepository).create.mockResolvedValue({} as any);
    s.notifications.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();

    await s.notifications.sut.handleAlbumInvite({ id: album.id, recipientId: f.carol.id, senderName: 'Bob' });

    const sent = jobs.queue.mock.calls.map(([job]) => job).find(({ name }) => name === JobName.SendMail);
    expect((sent?.data as any).imageAttachments).toBeUndefined();
    expect((sent?.data as any).albumMail).toEqual({ kind: 'album-invite', version: 2, albumId: album.id });

    // the album goes private while the invite waits: nothing is stored or sent
    await s.familyAlbums.makePrivate(f.bobAuth, album.id);
    jobs.queue.mockClear();
    await expect(
      s.notifications.sut.handleAlbumInvite({ id: album.id, recipientId: f.carol.id, senderName: 'Bob' }),
    ).resolves.toBe('skipped');
    expect(jobs.queue).not.toHaveBeenCalled();
  });

  it('keeps another member’s Locked photo out of an album’s timeline', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: theirs } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: mine } = await s.ctx.newAsset({ ownerId: f.bob.id });
    for (const { id } of [theirs, mine]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
      await defaultDatabase
        .updateTable('asset')
        .set({ visibility: AssetVisibility.Locked })
        .where('id', '=', id)
        .execute();
    }
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [theirs.id, mine.id]);
    const auth = { ...f.bobAuth, session: { hasElevatedPermission: true } } as Auth;

    const dto = { albumId: album.id, visibility: AssetVisibility.Locked };
    const buckets = await s.timeline.getTimeBuckets(auth, dto);
    const ids: string[] = [];
    for (const { timeBucket } of buckets) {
      ids.push(...JSON.parse(await s.timeline.getTimeBucket(auth, { ...dto, timeBucket })).id);
    }
    expect(ids).toEqual([mine.id]);
  });
});

const trashAsset = (id: string) =>
  defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', id).execute();
const hideAsset = (id: string) =>
  defaultDatabase.updateTable('asset').set({ visibility: AssetVisibility.Hidden }).where('id', '=', id).execute();

const syncFamily = async () => {
  const sync = new SyncTestContext(defaultDatabase);
  const family = newMediumService(FamilyService, { database: defaultDatabase, real, mock });
  const { user: admin } = await sync.newUser({ isAdmin: true });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  await family.sut.create(adminAuth, {});
  const { auth, user } = await sync.newSyncAuthUser();
  await family.sut.addMember(adminAuth, { userId: user.id, role: FamilyRole.Member });
  return { sync, admin, auth, user };
};

const collect = <T>(rows: AsyncIterable<T>) => Array.fromAsync(rows);

// ann uploaded the video (Hidden); bob's still names it
const stillOverAnnsVideo = async (s: Setup) => {
  const f = await newFamily(s);
  const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
  await s.ctx.newExif({ assetId: video.id, fileSizeInByte: 10 });
  const { asset: still } = await s.ctx.newAsset({ ownerId: f.bob.id, livePhotoVideoId: video.id });
  await s.ctx.newExif({ assetId: still.id, fileSizeInByte: 5 });
  return { f, video, still };
};

describe('a Live Photo’s motion file follows what its still lets readers see', () => {
  it('refuses a trashed motion file even though its still is live and in the album', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id });
    await hideAsset(video.id);
    const { asset: still } = await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: video.id });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [still.id]);
    expect(album.id).toBeDefined();
    expect(await canDo(s, f.bobAuth, Permission.AssetDownload, video.id)).toBe(true);

    await trashAsset(video.id);

    for (const permission of [Permission.AssetRead, Permission.AssetView, Permission.AssetDownload]) {
      expect(await canDo(s, f.bobAuth, permission, video.id)).toBe(false);
    }
    expect(await canDo(s, f.bobAuth, Permission.AssetRead, still.id)).toBe(true);
  });

  it('names a motion file only while readers can read it', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
    const { asset: still } = await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: video.id });
    await s.ctx.newExif({ assetId: still.id, make: 'Canon' });

    const named = async () => {
      const buckets = await s.timeline.getTimeBuckets(f.bobAuth, {});
      const day = JSON.parse(await s.timeline.getTimeBucket(f.bobAuth, { timeBucket: buckets[0].timeBucket }));
      const detail = await s.assets.get(f.bobAuth, still.id);
      return [day.livePhotoVideoId[0], detail.livePhotoVideoId];
    };

    expect(await named()).toEqual([video.id, video.id]);
    await trashAsset(video.id);
    expect(await named()).toEqual([null, null]);
  });

  it('masks a trashed or Locked motion file’s id on search, stacks and album sync, except for its own uploader', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
    const { asset: still } = await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: video.id });
    const { asset: second } = await s.ctx.newAsset({ ownerId: f.ann.id });
    for (const { id } of [still, second]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
    }
    const { stack } = await s.ctx.newStack({ ownerId: f.ann.id }, [still.id, second.id]);
    const family = s.ctx.get(FamilyRepository);

    const motionOf = async (auth: Auth) => {
      const found = await s.search.searchMetadata(auth, { size: 250, isVisible: true } as any);
      const searched = found.assets.items.find(({ id }) => id === still.id);
      const stacked = (await s.stacks.get(auth, stack.id)).assets.find(({ id }) => id === still.id);
      const body = { searched, stacked };
      await familyMaskMotionIds({ family }, auth, body);
      return [body.searched?.livePhotoVideoId, body.stacked?.livePhotoVideoId];
    };
    expect(await motionOf(f.bobAuth)).toEqual([video.id, video.id]);

    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', video.id).execute();
    expect(await motionOf(f.bobAuth)).toEqual([null, null]);
    expect(await motionOf(f.annAuth)).toEqual([video.id, video.id]);

    await defaultDatabase
      .updateTable('asset')
      .set({ deletedAt: null, visibility: AssetVisibility.Locked })
      .where('id', '=', video.id)
      .execute();
    expect(await motionOf(f.bobAuth)).toEqual([null, null]);
  });

  it('syncs an album still without the id of a trashed motion file', async () => {
    const sync = new SyncTestContext(defaultDatabase);
    const family = newMediumService(FamilyService, { database: defaultDatabase, real, mock });
    const { user: admin } = await sync.newUser({ isAdmin: true });
    const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
    await family.sut.create(adminAuth, {});
    const { auth, user } = await sync.newSyncAuthUser();
    await family.sut.addMember(adminAuth, { userId: user.id, role: FamilyRole.Member });
    const { asset: video } = await sync.newAsset({ ownerId: admin.id, visibility: AssetVisibility.Hidden });
    const { asset: still } = await sync.newAsset({ ownerId: admin.id, livePhotoVideoId: video.id });
    await sync.newExif({ assetId: still.id, make: 'Canon' });
    const { album } = await sync.newAlbum({ ownerId: user.id });
    await sync.newAlbumAsset({ albumId: album.id, assetId: still.id });
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', video.id).execute();

    const response = await sync.syncStream(auth, [SyncRequestType.AlbumsV2, SyncRequestType.AlbumAssetsV2]);
    const row = response.find((item: any) => item.type === SyncEntityType.AlbumAssetCreateV2) as any;
    expect(row.data.id).toBe(still.id);
    expect(row.data.livePhotoVideoId).toBeNull();
  });

  it('leaves a Locked motion file out of a download manifest, with its size', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Locked });
    const { asset: still } = await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: video.id });
    for (const { id } of [video, still]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon', fileSizeInByte: 100 });
    }

    const info = await s.downloads.getDownloadInfo(f.bobAuth, { assetIds: [still.id] });
    expect(info.archives.flatMap(({ assetIds }) => assetIds)).toEqual([still.id]);
    expect(info.totalSize).toBe(100);
  });

  it('syncs a personal still without the id of another uploader’s trashed motion file', async () => {
    const { sync, admin, auth, user } = await syncFamily();
    const { asset: video } = await sync.newAsset({ ownerId: admin.id, visibility: AssetVisibility.Hidden });
    const { asset: still } = await sync.newAsset({ ownerId: user.id, livePhotoVideoId: video.id });
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', video.id).execute();

    const response = await sync.syncStream(auth, [SyncRequestType.AssetsV2]);
    const row = response.find((item: any) => item.type === SyncEntityType.AssetV2) as any;
    expect(row.data.id).toBe(still.id);
    expect(row.data.livePhotoVideoId).toBeNull();
  });

  it('reads an upload event’s photo once, with its motion id only while readable', async () => {
    const s = setup();
    const f = await newFamily(s);
    const assets = s.ctx.get(AssetRepository);
    const { asset: video } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
    const { asset: still } = await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: video.id });
    await s.ctx.newExif({ assetId: still.id, make: 'Canon' });

    expect((await assets.getForUploadEvent(still.id))?.livePhotoVideoId).toBe(video.id);
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', video.id).execute();
    expect((await assets.getForUploadEvent(still.id))?.livePhotoVideoId).toBeNull();
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', still.id).execute();
    expect(await assets.getForUploadEvent(still.id)).toBeUndefined();
  });

  it('downloads a Hidden motion video only while a live still names it', async () => {
    const s = setup();
    const { f, video, still } = await stillOverAnnsVideo(s);
    const downloads = s.ctx.get(DownloadRepository);

    expect((await collect(downloads.downloadAssetIds([still.id], f.bob.id)))[0].livePhotoVideoId).toBe(video.id);
    expect(await collect(downloads.downloadMotionAssetIds([video.id], f.bob.id))).toHaveLength(1);

    // the still goes private: the Hidden video has no readable still left
    await defaultDatabase
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Locked })
      .where('id', '=', still.id)
      .execute();
    expect((await collect(downloads.downloadAssetIds([still.id], f.bob.id)))[0].livePhotoVideoId).toBeNull();
    expect(await collect(downloads.downloadMotionAssetIds([video.id], f.bob.id))).toHaveLength(0);
    // its own uploader still has it
    expect(await collect(downloads.downloadMotionAssetIds([video.id], f.ann.id))).toHaveLength(1);
    expect((await s.ctx.get(FamilyRepository).getUnreadableMotionFiles([video.id])).get(video.id)).toBe(f.ann.id);
  });

  it('redacts an unreadable motion id from the family history, old entries too', async () => {
    const s = setup();
    const { f, video, still } = await stillOverAnnsVideo(s);
    const family = s.ctx.get(FamilyRepository);
    const { familyId } = (await family.getMembership(f.admin.id))!;
    await family.addHistoryMany([
      {
        familyId,
        userId: f.bob.id,
        action: 'asset.update',
        entityType: 'asset',
        entityId: still.id,
        before: { livePhotoVideoId: video.id },
        after: { livePhotoVideoId: null },
      },
    ]);
    const motionOf = async () => {
      const feed = await s.family.getHistory(f.adminAuth, { take: 50, skip: 0 });
      return feed.find((row) => row.entityId === still.id)!.before!.livePhotoVideoId;
    };
    expect(await motionOf()).toBe(video.id);

    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', still.id).execute();
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', video.id).execute();
    await defaultDatabase.updateTable('asset').set({ deletedAt: null }).where('id', '=', still.id).execute();
    // the still is back and live, the video is trashed: the admin (not its uploader) no longer learns its id
    expect(await motionOf()).toBeNull();
  });
});

describe('album covers', () => {
  it('never makes an unfit photo the cover, on create, add or sync', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: hidden } = await s.ctx.newAsset({ ownerId: f.bob.id });
    const { asset: ok } = await s.ctx.newAsset({ ownerId: f.bob.id });
    await hideAsset(hidden.id);

    const created = await s.albums.create(f.bobAuth, { albumName: 'New', assetIds: [hidden.id] } as any);
    expect(created.albumThumbnailAssetId).toBeNull();
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id });
    await s.albums.addAssets(f.bobAuth, album.id, { ids: [hidden.id] });
    expect((await s.ctx.get(AlbumRepository).getById(album.id))?.albumThumbnailAssetId).toBeNull();
    await s.albums.addAssets(f.bobAuth, album.id, { ids: [ok.id] });
    expect((await s.ctx.get(AlbumRepository).getById(album.id))?.albumThumbnailAssetId).toBe(ok.id);

    const { album: other } = await s.ctx.newAlbum({ ownerId: f.bob.id });
    await s.albums.addAssetsToAlbums(f.bobAuth, { albumIds: [other.id], assetIds: [hidden.id] });
    expect((await s.ctx.get(AlbumRepository).getById(other.id))?.albumThumbnailAssetId).toBeNull();

    // a cover that goes bad after being set is not synced as an id
    await defaultDatabase
      .updateTable('album')
      .set({ albumThumbnailAssetId: hidden.id })
      .where('id', '=', other.id)
      .execute();
    const sync = new SyncTestContext(defaultDatabase);
    const { auth, user } = await sync.newSyncAuthUser();
    const { album: mine } = await sync.newAlbum({ ownerId: user.id });
    const { asset: bad } = await sync.newAsset({ ownerId: user.id, visibility: AssetVisibility.Hidden });
    await sync.newAlbumAsset({ albumId: mine.id, assetId: bad.id });
    await defaultDatabase
      .updateTable('album')
      .set({ albumThumbnailAssetId: bad.id })
      .where('id', '=', mine.id)
      .execute();
    const response = await sync.syncStream(auth, [SyncRequestType.AlbumsV2]);
    const synced = response.find((item: any) => item.type === SyncEntityType.AlbumV2) as any;
    expect(synced.data.id).toBe(mine.id);
    expect(synced.data.thumbnailAssetId).toBeNull();
  });

  it('picks a cover among 70,000 candidates with one bound parameter', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.bob.id });
    const ids: string[] = Array.from({ length: 70_000 }, () => crypto.randomUUID());
    ids.push(asset.id);

    expect(await s.ctx.get(AlbumRepository).firstValidCover(ids)).toBe(asset.id);
  });
});

describe('memories', () => {
  it('syncs no id of another member’s trashed photo through a memory', async () => {
    const sync = new SyncTestContext(defaultDatabase);
    const family = newMediumService(FamilyService, { database: defaultDatabase, real, mock });
    const { user: admin } = await sync.newUser({ isAdmin: true });
    const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
    await family.sut.create(adminAuth, {});
    const { auth, user } = await sync.newSyncAuthUser();
    await family.sut.addMember(adminAuth, { userId: user.id, role: FamilyRole.Member });
    const { asset: live } = await sync.newAsset({ ownerId: admin.id });
    const { asset: gone } = await sync.newAsset({ ownerId: admin.id, deletedAt: new Date() });
    const { memory } = await sync.newMemory({ ownerId: user.id });
    for (const { id } of [live, gone]) {
      await sync.newMemoryAsset({ memoryId: memory.id, assetId: id });
    }

    for (const [type, entity] of [
      [SyncRequestType.MemoryToAssetsV1, SyncEntityType.MemoryToAssetV1],
      [SyncRequestType.MemoryToAssetsV2, SyncEntityType.MemoryToAssetV2],
    ] as const) {
      const response = await sync.syncStream(auth, [type]);
      const ids = response.filter((item: any) => item.type === entity).map((item: any) => item.data.assetId);
      expect(ids).toEqual([live.id]);
    }
  });

  it('suppresses ids of unreadable photos in memory removal records', async () => {
    const sync = new SyncTestContext(defaultDatabase);
    const { auth, user } = await sync.newSyncAuthUser();
    const { asset: live } = await sync.newAsset({ ownerId: user.id });
    const { asset: gone } = await sync.newAsset({ ownerId: user.id });
    const { memory } = await sync.newMemory({ ownerId: user.id });
    for (const { id } of [live, gone]) {
      await sync.newMemoryAsset({ memoryId: memory.id, assetId: id });
    }
    await sync.get(MemoryRepository).removeAssetIds(memory.id, [live.id, gone.id]);
    await trashAsset(gone.id);

    const response = await sync.syncStream(auth, [SyncRequestType.MemoryToAssetsV1]);
    const ids = response
      .filter((item: any) => item.type === SyncEntityType.MemoryToAssetDeleteV1)
      .map((item: any) => item.data.assetId);
    expect(ids).toEqual([live.id]);
  });
});

describe('albums, stacks and sync leave out photos the reader cannot read', () => {
  it('lists another uploader’s archived photos in an album, and keeps Hidden, Locked and Trash personal there', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: theirs } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Archive });
    await s.ctx.newExif({ assetId: theirs.id, make: 'Canon' });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [theirs.id]);

    const dto = { albumId: album.id, userId: f.ann.id, visibility: AssetVisibility.Archive };
    const buckets = await s.timeline.getTimeBuckets(f.bobAuth, dto);
    expect(sum(buckets)).toBe(1);
    const day = JSON.parse(await s.timeline.getTimeBucket(f.bobAuth, { ...dto, timeBucket: buckets[0].timeBucket }));
    expect(day.id).toEqual([theirs.id]);
    // outside an album the Archive list is still your own
    await expect(
      s.timeline.getTimeBuckets(f.bobAuth, { userId: f.ann.id, visibility: AssetVisibility.Archive }),
    ).rejects.toThrow('yourself');
    for (const visibility of [AssetVisibility.Hidden, AssetVisibility.Locked]) {
      await expect(
        s.timeline.getTimeBuckets(f.bobAuth, { albumId: album.id, userId: f.ann.id, visibility }),
      ).rejects.toThrow();
    }
  });

  it('sends no id of another member’s trashed photo in an album association removal', async () => {
    const { sync, admin, auth, user } = await syncFamily();
    const { album } = await sync.newAlbum({ ownerId: user.id });
    const { asset: live } = await sync.newAsset({ ownerId: admin.id });
    const { asset: gone } = await sync.newAsset({ ownerId: admin.id });
    for (const { id } of [live, gone]) {
      await sync.newAlbumAsset({ albumId: album.id, assetId: id });
    }
    await sync.get(AlbumRepository).removeAssetIds(album.id, [live.id, gone.id]);
    await defaultDatabase.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', gone.id).execute();

    const response = await sync.syncStream(auth, [SyncRequestType.AlbumToAssetsV1]);
    const ids = response
      .filter((item: any) => item.type === SyncEntityType.AlbumToAssetDeleteV1)
      .map((item: any) => item.data.assetId);
    expect(ids).toEqual([live.id]);
  });

  it('leaves the stack summary off a child whose primary is trashed or Hidden', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: primary } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: child } = await s.ctx.newAsset({ ownerId: f.ann.id });
    for (const { id } of [primary, child]) {
      await s.ctx.newExif({ assetId: id, make: 'Canon' });
    }
    await s.ctx.newStack({ ownerId: f.ann.id }, [primary.id, child.id]);

    expect(((await s.assets.get(f.bobAuth, child.id)) as any).stack?.primaryAssetId).toBe(primary.id);
    await defaultDatabase
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Hidden })
      .where('id', '=', primary.id)
      .execute();
    expect(((await s.assets.get(f.bobAuth, child.id)) as any).stack).toBeNull();
    expect(((await s.assets.get(f.annAuth, child.id)) as any).stack?.primaryAssetId).toBe(primary.id);
  });

  it('lists an album for a photo only when the caller may read that photo, and counts only readable photos', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: annsPhoto } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { asset: bobsPhoto } = await s.ctx.newAsset({ ownerId: f.bob.id });
    const { asset: orphan } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
    const { album } = await s.ctx.newAlbum({ ownerId: f.bob.id }, [annsPhoto.id, bobsPhoto.id, orphan.id]);
    const albums = s.ctx.get(AlbumRepository);
    const countFor = async (viewerId: string, userId: string) => {
      const rows = await albums.getContributorCounts(album.id, viewerId);
      return Number(rows.find((row) => row.userId === userId)?.assetCount ?? 0);
    };

    expect((await albums.getByAssetId(f.bob.id, annsPhoto.id)).map(({ id }) => id)).toEqual([album.id]);
    // bob reads ann's live photo, not her orphaned Hidden one; ann reads both of her own
    expect(await countFor(f.bob.id, f.ann.id)).toBe(1);
    expect(await countFor(f.ann.id, f.ann.id)).toBe(2);
    expect(await albums.getByAssetId(f.bob.id, orphan.id)).toEqual([]);

    await defaultDatabase
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Locked })
      .where('id', '=', annsPhoto.id)
      .execute();
    expect(await albums.getByAssetId(f.bob.id, annsPhoto.id)).toEqual([]);
    expect((await albums.getByAssetIds(f.bob.id, [annsPhoto.id, bobsPhoto.id])).keys().toArray()).toEqual([
      bobsPhoto.id,
    ]);
    expect(await countFor(f.bob.id, f.ann.id)).toBe(0);
  });
});

describe('activity on an album', () => {
  it('lets a Viewer comment and like like anyone, and a removed member neither write nor delete', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);

    expect(await canDo(s, f.bobAuth, Permission.ActivityCreate, album.id)).toBe(true);
    expect(await canDo(s, f.viewerAuth, Permission.ActivityCreate, album.id)).toBe(true);
    await s.family.updateMember(f.adminAuth, f.ann.id, { role: FamilyRole.Viewer });
    expect(await canDo(s, f.annAuth, Permission.ActivityCreate, album.id)).toBe(true);
    await s.family.removeMember(f.adminAuth, f.carol.id);
    expect(await canDo(s, factory.auth({ user: f.carol }), Permission.ActivityCreate, album.id)).toBe(false);
  });

  it('keeps comments on a photo that became unreadable out of activity, and refuses new ones', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
    const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id }, [asset.id]);
    await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);
    await s.activity.create(f.bobAuth, {
      albumId: album.id,
      assetId: asset.id,
      type: 'comment',
      comment: 'on photo',
    } as any);
    await s.activity.create(f.bobAuth, { albumId: album.id, type: 'comment', comment: 'on album' } as any);
    const texts = async (auth: Auth) => {
      const rows = await s.activity.getAll(auth, { albumId: album.id });
      return rows.map(({ comment }) => comment);
    };
    expect((await texts(f.annAuth)).toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      'on album',
      'on photo',
    ]);

    // the uploader hides it (a Hidden photo with no still stays theirs alone)
    await defaultDatabase
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Hidden })
      .where('id', '=', asset.id)
      .execute();

    expect(await texts(f.carolAuth)).toEqual(['on album']);
    expect((await s.activity.getStatistics(f.carolAuth, { albumId: album.id })).comments).toBe(1);
    await expect(
      s.activity.create(f.carolAuth, { albumId: album.id, assetId: asset.id, type: 'comment', comment: 'x' } as any),
    ).rejects.toThrow();
    // the uploader still sees theirs
    expect((await texts(f.annAuth)).toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      'on album',
      'on photo',
    ]);
  });
});
