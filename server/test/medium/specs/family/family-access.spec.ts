import { Kysely } from 'kysely';
import { DateTime } from 'luxon';
import { AssetVisibility, Permission } from 'src/enum.js';
import { FamilyAlbumService } from 'src/family/family-album.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { ActivityRepository } from 'src/repositories/activity.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MemoryRepository } from 'src/repositories/memory.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { AlbumService } from 'src/services/album.service.js';
import { MemoryService } from 'src/services/memory.service.js';
import { SearchService } from 'src/services/search.service.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { checkAccess } from 'src/utils/access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
One server is one family (owner 2026-12-11): every current member reads every live, non-Locked photo that any
member uploaded, whoever uploaded it. Locked is never readable by others, and a removed member reads nothing.
*/

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  ActivityRepository,
  AlbumRepository,
  AlbumUserRepository,
  AssetRepository,
  ClusterGroupRepository,
  DatabaseRepository,
  FamilyRepository,
  MemoryRepository,
  PersonRepository,
  SearchRepository,
  UserRepository,
];
const mock = [LoggingRepository, EventRepository];

const make = <T extends new (...args: any[]) => any>(service: T) =>
  newMediumService(service, { database: defaultDatabase, real, mock });

const setup = () => {
  const family = make(FamilyService);
  const albumService = make(AlbumService);
  albumService.ctx.getMock(EventRepository).emit.mockResolvedValue();
  const albums = albumService.sut as AlbumService;
  const { ctx } = family;
  return {
    ctx,
    family: family.sut as FamilyService,
    albums,
    familyAlbums: make(FamilyAlbumService).sut as FamilyAlbumService,
    timeline: make(TimelineService).sut as TimelineService,
    search: make(SearchService).sut as SearchService,
    memories: make(MemoryService).sut as any,
    access: ctx.get(AccessRepository),
  };
};

type Setup = ReturnType<typeof setup>;

// an admin who owns the family, a member (ann), a second member (bob), a viewer, and an outsider with no family
const newFamily = async (s: Setup) => {
  const { ctx, family } = s;
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: ann } = await ctx.newUser({ name: 'Ann' });
  const { user: bob } = await ctx.newUser({ name: 'Bob' });
  const { user: viewer } = await ctx.newUser({ name: 'Vi' });
  const { user: outsider } = await ctx.newUser({ name: 'Out' });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  await family.create(adminAuth, {});
  await family.addMember(adminAuth, { userId: ann.id, role: FamilyRole.Member });
  await family.addMember(adminAuth, { userId: bob.id, role: FamilyRole.Member });
  await family.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });
  return {
    admin,
    ann,
    bob,
    viewer,
    outsider,
    adminAuth,
    annAuth: factory.auth({ user: ann }),
    bobAuth: factory.auth({ user: bob }),
    viewerAuth: factory.auth({ user: viewer }),
    outsiderAuth: factory.auth({ user: outsider }),
  };
};

type Auth = ReturnType<typeof factory.auth>;

const canDo = async (s: Setup, auth: Auth, permission: Permission, id: string) => {
  const allowed = await checkAccess(s.access, { auth, permission, ids: [id] });
  return allowed.has(id);
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  await defaultDatabase.deleteFrom('family').execute();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe('family access', () => {
  describe('reading another member’s photos', () => {
    it.each([
      ['a Member', 'bobAuth'],
      ['an Admin', 'adminAuth'],
      ['a Viewer', 'viewerAuth'],
    ] as const)('lets %s read Timeline and Archive photos and download them', async (_, who) => {
      const s = setup();
      const f = await newFamily(s);
      const { asset: timeline } = await s.ctx.newAsset({ ownerId: f.ann.id });
      const { asset: archived } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Archive });

      for (const asset of [timeline, archived]) {
        expect(await canDo(s, f[who], Permission.AssetRead, asset.id)).toBe(true);
        expect(await canDo(s, f[who], Permission.AssetView, asset.id)).toBe(true);
        expect(await canDo(s, f[who], Permission.AssetDownload, asset.id)).toBe(true);
      }
    });

    it.each([
      ['a Member', 'bobAuth'],
      ['an Admin', 'adminAuth'],
      ['a Viewer', 'viewerAuth'],
    ] as const)('lets %s read a Live Photo’s motion part', async (_, who) => {
      const s = setup();
      const f = await newFamily(s);
      const { asset: motion } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Hidden });
      await s.ctx.newAsset({ ownerId: f.ann.id, livePhotoVideoId: motion.id });

      expect(await canDo(s, f[who], Permission.AssetRead, motion.id)).toBe(true);
      expect(await canDo(s, f[who], Permission.AssetDownload, motion.id)).toBe(true);
    });

    it('reads the files of another member’s photo', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
      await s.ctx.newAssetFile({
        assetId: asset.id,
        type: 'thumbnail' as any,
        path: '/t.jpg',
      } as any);
      const assetFile = await defaultDatabase
        .selectFrom('asset_file')
        .select('id')
        .where('assetId', '=', asset.id)
        .executeTakeFirstOrThrow();

      expect(await canDo(s, f.bobAuth, Permission.AssetFileRead, assetFile.id)).toBe(true);
      expect(await canDo(s, f.outsiderAuth, Permission.AssetFileRead, assetFile.id)).toBe(false);
    });

    it('never lets another member read a Locked photo', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Locked });

      for (const auth of [f.bobAuth, f.adminAuth, f.viewerAuth]) {
        expect(await canDo(s, auth, Permission.AssetRead, asset.id)).toBe(false);
        expect(await canDo(s, auth, Permission.AssetDownload, asset.id)).toBe(false);
      }
      expect(
        await canDo(
          s,
          factory.auth({ user: f.ann, session: { hasElevatedPermission: true } }),
          Permission.AssetRead,
          asset.id,
        ),
      ).toBe(true);
    });

    it('keeps a photo unreadable for someone outside the family', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });

      expect(await canDo(s, f.outsiderAuth, Permission.AssetRead, asset.id)).toBe(false);
    });
  });

  describe('a removed member', () => {
    it('leaves their photos readable by current members', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: f.ann.id });
      await s.family.removeMember(f.adminAuth, f.ann.id);

      expect(await canDo(s, f.bobAuth, Permission.AssetRead, asset.id)).toBe(true);
      expect(await canDo(s, f.adminAuth, Permission.AssetDownload, asset.id)).toBe(true);
      const buckets = await s.timeline.getTimeBuckets(f.bobAuth, {});
      expect(buckets.reduce((sum, { count }) => sum + count, 0)).toBe(1);
    });

    it('reads nothing of the family', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: f.bob.id });
      await s.family.removeMember(f.adminAuth, f.ann.id);

      expect(await canDo(s, f.annAuth, Permission.AssetRead, asset.id)).toBe(false);
      const buckets = await s.timeline.getTimeBuckets(f.annAuth, {});
      expect(buckets).toEqual([]);
    });
  });

  describe('albums', () => {
    it('keeps a private album and its photos unreadable by other members', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });

      expect(await canDo(s, f.bobAuth, Permission.AlbumRead, album.id)).toBe(false);
      expect(await canDo(s, f.adminAuth, Permission.AlbumRead, album.id)).toBe(false);
      expect(await canDo(s, f.annAuth, Permission.AlbumRead, album.id)).toBe(true);
    });

    it('opens a published album to every current member and none other, with no album rows', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
      await s.familyAlbums.publish(f.annAuth, album.id, { userIds: [] } as any);

      for (const auth of [f.bobAuth, f.adminAuth, f.viewerAuth]) {
        expect(await canDo(s, auth, Permission.AlbumRead, album.id)).toBe(true);
      }
      expect(await canDo(s, f.outsiderAuth, Permission.AlbumRead, album.id)).toBe(false);
      const rows = await defaultDatabase
        .selectFrom('album_user')
        .select('userId')
        .where('albumId', '=', album.id)
        .where('userId', '!=', f.ann.id)
        .execute();
      expect(rows).toEqual([]);

      await s.family.removeMember(f.adminAuth, f.bob.id);
      expect(await canDo(s, f.bobAuth, Permission.AlbumRead, album.id)).toBe(false);
    });

    it('lets a member add another member’s photo to an album they edit', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { album } = await s.ctx.newAlbum({ ownerId: f.ann.id });
      const { asset } = await s.ctx.newAsset({ ownerId: f.bob.id });

      expect(await canDo(s, f.annAuth, Permission.AssetShare, asset.id)).toBe(true);
      const result = await s.albums.addAssets(f.annAuth, album.id, { ids: [asset.id] });

      expect(result).toEqual([{ id: asset.id, success: true }]);
    });

    it('does not let a member add a Locked photo of another member', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: f.bob.id, visibility: AssetVisibility.Locked });

      expect(await canDo(s, f.annAuth, Permission.AssetShare, asset.id)).toBe(false);
    });
  });

  describe('lists', () => {
    it('shows every member’s photos in the timeline', async () => {
      const s = setup();
      const f = await newFamily(s);
      await s.ctx.newAsset({ ownerId: f.ann.id });
      await s.ctx.newAsset({ ownerId: f.bob.id });
      await s.ctx.newAsset({ ownerId: f.outsider.id });
      await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Locked });

      const buckets = await s.timeline.getTimeBuckets(f.viewerAuth, {});
      expect(buckets.reduce((sum, { count }) => sum + count, 0)).toBe(2);

      const outsiderBuckets = await s.timeline.getTimeBuckets(f.outsiderAuth, {});
      expect(outsiderBuckets.reduce((sum, { count }) => sum + count, 0)).toBe(1);
    });

    it('refuses another member’s Locked or trashed list', async () => {
      const s = setup();
      const f = await newFamily(s);
      const auth = factory.auth({ user: f.bob, session: { hasElevatedPermission: true } });

      await expect(
        s.timeline.getTimeBuckets(auth, { userId: f.ann.id, visibility: AssetVisibility.Locked }),
      ).rejects.toThrow('only be requested for yourself');
    });

    it('searches every member’s photos, never a Locked one of another member', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { asset: a } = await s.ctx.newAsset({ ownerId: f.ann.id });
      const { asset: b } = await s.ctx.newAsset({ ownerId: f.bob.id });
      await s.ctx.newAsset({ ownerId: f.ann.id, visibility: AssetVisibility.Locked });
      await s.ctx.newAsset({ ownerId: f.outsider.id });
      const auth = factory.auth({ user: f.viewer, session: { hasElevatedPermission: true } });

      const response = await s.search.searchMetadata(auth, { size: 250, withStacked: false });
      expect(response.assets.items.map(({ id }) => id).toSorted()).toEqual([a.id, b.id].toSorted());
      const filtered = await s.search.searchMetadata(auth, {
        size: 250,
        filter: { visibility: { in: [AssetVisibility.Locked, AssetVisibility.Timeline] } },
      });
      expect(filtered.assets.items.map(({ id }) => id).toSorted()).toEqual([a.id, b.id].toSorted());
      await expect(s.search.searchStatistics(auth, {})).resolves.toEqual({ total: 2 });
    });

    it('makes memories from every member’s photos for each member', async () => {
      const s = setup();
      const f = await newFamily(s);
      const target = DateTime.fromISO('2026-06-15T12:00:00.000Z', { zone: 'utc' });
      const past = new Date('2020-06-15T12:00:00.000Z');
      const { asset: a } = await s.ctx.newAsset({ ownerId: f.ann.id, localDateTime: past, fileCreatedAt: past });
      const { asset: b } = await s.ctx.newAsset({ ownerId: f.bob.id, localDateTime: past, fileCreatedAt: past });
      const { asset: c } = await s.ctx.newAsset({ ownerId: f.outsider.id, localDateTime: past, fileCreatedAt: past });
      for (const { id } of [a, b, c]) {
        await s.ctx.newJobStatus({ assetId: id });
        await s.ctx.newAssetFile({ assetId: id, type: 'preview' as any, path: `/p-${id}.jpg` } as any);
      }

      await s.memories.createOnThisDayMemories(f.viewer.id, target);

      const rows = await defaultDatabase
        .selectFrom('memory_asset')
        .innerJoin('memory', 'memory.id', 'memory_asset.memoriesId')
        .select('memory_asset.assetId')
        .where('memory.ownerId', '=', f.viewer.id)
        .execute();
      expect(rows.map(({ assetId }) => assetId).toSorted()).toEqual([a.id, b.id].toSorted());
    });
  });
});
