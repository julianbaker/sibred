/* eslint-disable unicorn/no-await-expression-member */
import { Kysely, sql } from 'kysely';
import request from 'supertest';
import { ReactionType } from 'src/dtos/activity.dto.js';
import { AlbumUserRole, AssetVisibility, Permission } from 'src/enum.js';
import { FamilyAlbumController } from 'src/family/family-album.controller.js';
import { FamilyAlbumService } from 'src/family/family-album.service.js';
import { FamilyFeedService } from 'src/family/family-feed.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { ActivityRepository } from 'src/repositories/activity.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { up as familyAlbumsUp } from 'src/schema/migrations/1795660000000-FamilyAlbums.js';
import { ActivityService } from 'src/services/activity.service.js';
import { AlbumService } from 'src/services/album.service.js';
import { checkAccess } from 'src/utils/access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup, getKyselyDB } from 'test/utils.js';

/**
Albums are private until their owner publishes them to the family (owner 2026-12-09): who sees and edits
an album, who may remove which photo, the feed post, and comments on albums.
*/

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  ActivityRepository,
  AlbumRepository,
  AlbumUserRepository,
  AssetRepository,
  ClusterGroupRepository,
  FamilyRepository,
  PersonRepository,
  UserRepository,
];
const mock = [LoggingRepository, EventRepository];

const setup = () => {
  const family = newMediumService(FamilyService, { database: defaultDatabase, real, mock });
  const { ctx } = family;
  const make = <T extends new (...args: any[]) => any>(service: T) =>
    newMediumService(service, { database: defaultDatabase, real, mock });
  const albumService = make(AlbumService);
  albumService.ctx.getMock(EventRepository).emit.mockResolvedValue();
  return {
    sut: family.sut,
    ctx,
    albums: albumService.sut as AlbumService,
    familyAlbums: make(FamilyAlbumService).sut as FamilyAlbumService,
    feed: make(FamilyFeedService).sut as FamilyFeedService,
    activity: make(ActivityService).sut as ActivityService,
    access: ctx.get(AccessRepository),
  };
};

type Setup = ReturnType<typeof setup>;

// a server admin who owns the family, ann and bob (members), a viewer, and a bystander (server admin, no family)
const newFamily = async (s: Setup) => {
  const { ctx, sut } = s;
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: ann } = await ctx.newUser({ name: 'Ann' });
  const { user: bob } = await ctx.newUser({ name: 'Bob' });
  const { user: viewer } = await ctx.newUser({ name: 'Vi' });
  const { user: serverAdmin } = await ctx.newUser({ isAdmin: true });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  await sut.create(adminAuth, {});
  await sut.addMember(adminAuth, { userId: ann.id, role: FamilyRole.Member });
  await sut.addMember(adminAuth, { userId: bob.id, role: FamilyRole.Member });
  await sut.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });
  return {
    admin,
    ann,
    bob,
    viewer,
    serverAdmin,
    adminAuth,
    annAuth: factory.auth({ user: ann }),
    bobAuth: factory.auth({ user: bob }),
    viewerAuth: factory.auth({ user: viewer }),
    serverAdminAuth: factory.auth({ user: { ...serverAdmin, isAdmin: true } as any }),
  };
};

type Family = Awaited<ReturnType<typeof newFamily>>;

/** An album made the way the app does it: through AlbumService.create. */
const createAlbum = async (s: Setup, auth: Family['annAuth'], assetIds: string[] = []) => {
  const album = await s.albums.create(auth, { albumName: 'Trip', assetIds });
  return album.id;
};

const roles = async (albumId: string) => {
  const rows = await defaultDatabase
    .selectFrom('album_user')
    .select(['userId', 'role'])
    .where('albumId', '=', albumId)
    .execute();
  return new Map(rows.map(({ userId, role }) => [userId, role]));
};

const can = async (s: Setup, auth: Family['annAuth'], permission: Permission, albumId: string) => {
  const allowed = await checkAccess(s.access, { auth, permission, ids: [albumId] });
  return allowed.has(albumId);
};

const albumAssetIds = async (albumId: string) => {
  const rows = await defaultDatabase
    .selectFrom('album_asset')
    .select('assetId')
    .where('albumId', '=', albumId)
    .execute();
  return new Set(rows.map(({ assetId }) => assetId));
};

const photo = async (s: Setup, ownerId: string) => (await s.ctx.newAsset({ ownerId })).asset.id;

const feedAlbums = async (s: Setup, auth: Family['annAuth']) => {
  const { items } = await s.feed.getFeed(auth, { size: 50, timeZone: 'UTC' } as any);
  return items.filter((item) => item.type === 'album');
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

describe('albums in a family', () => {
  describe('private by default', () => {
    it('a new album is only its owner’s', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);

      expect([...(await roles(albumId))]).toEqual([[f.ann.id, AlbumUserRole.Owner]]);
      for (const auth of [f.adminAuth, f.bobAuth, f.viewerAuth, f.serverAdminAuth]) {
        expect(await can(s, auth, Permission.AlbumRead, albumId)).toBe(false);
      }
      expect(await can(s, f.annAuth, Permission.AlbumRead, albumId)).toBe(true);
    });

    it('a server admin outside the album cannot list, open or change another member’s private album', async () => {
      const s = setup();
      const f = await newFamily(s);
      const photoId = await photo(s, f.ann.id);
      const albumId = await createAlbum(s, f.annAuth, [photoId]);

      expect((await s.albums.getAll(f.adminAuth, {})).map(({ id }) => id)).not.toContain(albumId);
      expect((await s.albums.getAll(f.serverAdminAuth, {})).map(({ id }) => id)).not.toContain(albumId);
      expect(await s.albums.getAll(f.adminAuth, { assetId: photoId })).toEqual([]);
      for (const auth of [f.adminAuth, f.serverAdminAuth]) {
        await expect(s.albums.get(auth, albumId)).rejects.toThrow('album.read');
        // timeline by albumId, search by albumIds and the album's map markers all check AlbumRead
        expect(await can(s, auth, Permission.AlbumRead, albumId)).toBe(false);
        await expect(s.albums.getMapMarkers(auth, albumId)).rejects.toThrow('album.read');
        await expect(s.familyAlbums.get(auth, albumId)).rejects.toThrow();
        await expect(s.familyAlbums.publish(auth, albumId, { userIds: [] })).rejects.toThrow();
        await expect(s.albums.update(auth, albumId, { albumName: 'Mine' })).rejects.toThrow();
        await expect(s.albums.delete(auth, albumId)).rejects.toThrow();
      }
    });

    it('a family admin gets “not found” for another member’s private album, not “forbidden”', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);

      await expect(s.familyAlbums.get(f.adminAuth, albumId)).rejects.toThrow('album.read');
      await expect(s.familyAlbums.makePrivate(f.adminAuth, albumId)).rejects.toThrow('album.read');
    });

    it('nobody but the owner edits a private album, even with a stray editor row', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.ctx.newAlbumUser({ albumId, userId: f.bob.id, role: AlbumUserRole.Editor });

      expect(await can(s, f.bobAuth, Permission.AlbumRead, albumId)).toBe(true);
      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumAssetDelete, albumId)).toBe(false);
      expect(await can(s, f.annAuth, Permission.AlbumAssetCreate, albumId)).toBe(true);
    });
  });

  describe('publishing', () => {
    it('lets every member read the album with no row of their own, and the chosen members edit it', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);

      const state = await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });

      // only the owner and the editors have rows: reading comes from the family rule
      expect(await roles(albumId)).toEqual(
        new Map([
          [f.ann.id, AlbumUserRole.Owner],
          [f.bob.id, AlbumUserRole.Editor],
        ]),
      );
      for (const auth of [f.annAuth, f.bobAuth, f.adminAuth, f.viewerAuth]) {
        expect(await can(s, auth, Permission.AlbumRead, albumId)).toBe(true);
        expect(await can(s, auth, Permission.AlbumDownload, albumId)).toBe(true);
        expect(await can(s, auth, Permission.ActivityCreate, albumId)).toBe(true);
      }
      expect(await can(s, f.serverAdminAuth, Permission.AlbumRead, albumId)).toBe(false);
      expect(state).toMatchObject({
        albumId,
        isOwner: true,
        published: true,
        publishedBy: f.ann.id,
        editorIds: [f.bob.id],
        canAdd: true,
        canRemoveAny: true,
        removableAssetIds: [],
      });
      expect(state.publishedAt).toBeInstanceOf(Date);
      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, albumId)).toBe(true);
      expect(await can(s, f.adminAuth, Permission.AlbumAssetCreate, albumId)).toBe(false);
      expect(await can(s, f.adminAuth, Permission.AlbumRead, albumId)).toBe(true);
      expect((await s.familyAlbums.get(f.adminAuth, albumId)).canAdd).toBe(false);
    });

    it('never makes a family viewer an editor, and refuses one as an editor', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);

      await expect(s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.viewer.id] })).rejects.toThrow('Viewers');
      expect((await roles(albumId)).size).toBe(1);

      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [] });
      expect((await roles(albumId)).has(f.viewer.id)).toBe(false);
      expect(await can(s, f.viewerAuth, Permission.AlbumRead, albumId)).toBe(true);
      expect(await can(s, f.viewerAuth, Permission.AlbumAssetCreate, albumId)).toBe(false);
    });

    it('refuses editors outside the family or the owner', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { user: outsider } = await s.ctx.newUser();
      const albumId = await createAlbum(s, f.annAuth);

      await expect(s.familyAlbums.publish(f.annAuth, albumId, { userIds: [outsider.id] })).rejects.toThrow(
        'members of your family',
      );
      await expect(s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.ann.id] })).rejects.toThrow(
        'own the album',
      );
    });

    it('only the owner publishes, makes private or picks editors', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });

      for (const auth of [f.bobAuth, f.adminAuth, f.viewerAuth]) {
        await expect(s.familyAlbums.publish(auth, albumId, { userIds: [] })).rejects.toThrow();
        await expect(s.familyAlbums.makePrivate(auth, albumId)).rejects.toThrow();
        await expect(s.familyAlbums.setEditors(auth, albumId, { userIds: [auth.user.id] })).rejects.toThrow();
      }
      expect((await roles(albumId)).get(f.bob.id)).toBe(AlbumUserRole.Editor);
    });

    it('only the owner renames, changes or shares a published album, editors included', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });

      expect(await can(s, f.bobAuth, Permission.AlbumUpdate, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumShare, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumDelete, albumId)).toBe(false);
      await expect(s.albums.update(f.bobAuth, albumId, { albumName: 'Bob’s' })).rejects.toThrow();
      await expect(
        s.albums.addUsers(f.bobAuth, albumId, { albumUsers: [{ userId: f.admin.id, role: AlbumUserRole.Editor }] }),
      ).rejects.toThrow();
      expect(await can(s, f.annAuth, Permission.AlbumUpdate, albumId)).toBe(true);
      await expect(s.albums.update(f.annAuth, albumId, { albumName: 'Ann’s' })).resolves.toMatchObject({
        albumName: 'Ann’s',
      });
    });

    it('sets who edits on a published album, and refuses on a private one', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);

      await expect(s.familyAlbums.setEditors(f.annAuth, albumId, { userIds: [f.bob.id] })).rejects.toThrow(
        'Only a Family album has editors',
      );

      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      const state = await s.familyAlbums.setEditors(f.annAuth, albumId, { userIds: [f.admin.id] });

      expect(state.editorIds).toEqual([f.admin.id]);
      const now = await roles(albumId);
      expect(now.get(f.admin.id)).toBe(AlbumUserRole.Editor);
      // no longer an editor: no row, but still reads the album
      expect(now.has(f.bob.id)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumRead, albumId)).toBe(true);
      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, albumId)).toBe(false);
    });

    it('a member who joins later reads every published album, and no private one', async () => {
      const s = setup();
      const f = await newFamily(s);
      const published = await createAlbum(s, f.annAuth);
      const priv = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, published, { userIds: [f.bob.id] });
      const { user: newcomer } = await s.ctx.newUser();

      await s.sut.addMember(f.adminAuth, { userId: newcomer.id, role: FamilyRole.Member });

      const newcomerAuth = factory.auth({ user: newcomer });
      expect((await roles(published)).has(newcomer.id)).toBe(false);
      expect(await can(s, newcomerAuth, Permission.AlbumRead, published)).toBe(true);
      expect(await can(s, newcomerAuth, Permission.AlbumRead, priv)).toBe(false);
    });

    it('an album a joining member already had stays private', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { user: newcomer } = await s.ctx.newUser();
      const { album } = await s.ctx.newAlbum({ ownerId: newcomer.id });

      await s.sut.addMember(f.adminAuth, { userId: newcomer.id, role: FamilyRole.Member });

      expect((await roles(album.id)).size).toBe(1);
    });

    it('a removed member stays on a published album (removing locks sign-in and cuts nothing)', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      const before = await roles(albumId);

      await s.sut.removeMember(f.adminAuth, f.bob.id);

      expect(await roles(albumId)).toEqual(before);
    });

    it("a member who joins after a removal reads the removed member's published album, and the removed one reads nothing", async () => {
      const s = setup();
      const f = await newFamily(s);
      const bobAlbum = await createAlbum(s, f.bobAuth, [await photo(s, f.bob.id)]);
      await s.familyAlbums.publish(f.bobAuth, bobAlbum, { userIds: [] });
      await s.sut.removeMember(f.adminAuth, f.bob.id);
      const annAlbum = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, annAlbum, { userIds: [] });
      const { user: newcomer } = await s.ctx.newUser();

      await s.sut.addMember(f.adminAuth, { userId: newcomer.id, role: FamilyRole.Member });

      const newcomerAuth = factory.auth({ user: newcomer });
      expect(await can(s, newcomerAuth, Permission.AlbumRead, bobAlbum)).toBe(true);
      expect(await can(s, newcomerAuth, Permission.AlbumRead, annAlbum)).toBe(true);
      // Ann published her album after Bob was removed: he reads neither it nor his own album
      expect(await can(s, f.bobAuth, Permission.AlbumRead, annAlbum)).toBe(false);
      expect(await can(s, f.adminAuth, Permission.AlbumRead, bobAlbum)).toBe(true);
    });
  });

  describe('making an album private', () => {
    it('takes the album away from everyone but its owner, even someone it was shared with before', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      // Ann had shared it with Bob by hand, as a viewer, before publishing
      await s.ctx.newAlbumUser({ albumId, userId: f.bob.id, role: AlbumUserRole.Viewer });
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      expect((await roles(albumId)).get(f.bob.id)).toBe(AlbumUserRole.Editor);

      const state = await s.familyAlbums.makePrivate(f.annAuth, albumId);

      expect(state).toMatchObject({ published: false, publishedAt: null, publishedBy: null, editorIds: [] });
      expect(await roles(albumId)).toEqual(new Map([[f.ann.id, AlbumUserRole.Owner]]));
      expect(await can(s, f.adminAuth, Permission.AlbumRead, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumRead, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.ActivityCreate, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, albumId)).toBe(false);
    });

    it('keeps the photos others added', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      const bobsPhoto = await photo(s, f.bob.id);
      await s.albums.addAssets(f.bobAuth, albumId, { ids: [bobsPhoto] });

      await s.familyAlbums.makePrivate(f.annAuth, albumId);

      expect(await albumAssetIds(albumId)).toEqual(new Set([bobsPhoto]));
    });

    it('publishing again starts from the new choice of editors', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      await s.familyAlbums.makePrivate(f.annAuth, albumId);

      const state = await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [] });

      expect(state.published).toBe(true);
      expect(state.editorIds).toEqual([]);
      expect((await roles(albumId)).has(f.bob.id)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumRead, albumId)).toBe(true);
    });
  });

  describe('who added each photo, and removing', () => {
    it('records the adder on create, addAssets and addAssetsToAlbums', async () => {
      const s = setup();
      const f = await newFamily(s);
      const first = await photo(s, f.ann.id);
      const second = await photo(s, f.ann.id);
      const third = await photo(s, f.ann.id);
      const albumId = await createAlbum(s, f.annAuth, [first]);
      await s.albums.addAssets(f.annAuth, albumId, { ids: [second] });
      await s.albums.addAssetsToAlbums(f.annAuth, { albumIds: [albumId], assetIds: [third] });

      const rows = await defaultDatabase
        .selectFrom('family_album_asset')
        .select(['assetId', 'addedBy'])
        .where('albumId', '=', albumId)
        .execute();
      expect(new Map(rows.map((row) => [row.assetId, row.addedBy]))).toEqual(
        new Map([
          [first, f.ann.id],
          [second, f.ann.id],
          [third, f.ann.id],
        ]),
      );
    });

    it("doesn't list a photo an editor added once its uploader has locked it", async () => {
      const s = setup();
      const f = await newFamily(s);
      const first = await photo(s, f.ann.id);
      const albumId = await createAlbum(s, f.annAuth, [first]);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      const annsLater = await photo(s, f.ann.id);
      const bobs = await photo(s, f.bob.id);
      await s.albums.addAssets(f.bobAuth, albumId, { ids: [annsLater, bobs] });
      expect((await s.familyAlbums.get(f.bobAuth, albumId)).removableAssetIds.toSorted()).toEqual(
        [annsLater, bobs].toSorted(),
      );

      await defaultDatabase
        .updateTable('asset')
        .set({ visibility: AssetVisibility.Locked })
        .where('id', '=', annsLater)
        .execute();
      expect((await s.familyAlbums.get(f.bobAuth, albumId)).removableAssetIds).toEqual([bobs]);
    });

    it('an editor removes only the photos they added; the owner removes any', async () => {
      const s = setup();
      const f = await newFamily(s);
      const legacy = await photo(s, f.ann.id);
      const albumId = await createAlbum(s, f.annAuth, [legacy]);
      // a photo from before adders were recorded
      await defaultDatabase.deleteFrom('family_album_asset').where('albumId', '=', albumId).execute();
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id, f.admin.id] });
      const anns = await photo(s, f.ann.id);
      const bobs = await photo(s, f.bob.id);
      const adminsOwn = await photo(s, f.admin.id);
      await s.albums.addAssets(f.annAuth, albumId, { ids: [anns] });
      await s.albums.addAssets(f.bobAuth, albumId, { ids: [bobs] });
      await s.albums.addAssets(f.adminAuth, albumId, { ids: [adminsOwn] });

      const state = await s.familyAlbums.get(f.bobAuth, albumId);
      expect(state).toMatchObject({ canAdd: true, canRemoveAny: false, removableAssetIds: [bobs] });

      const results = await s.albums.removeAssets(f.bobAuth, albumId, { ids: [legacy, anns, adminsOwn, bobs] });
      expect(results.map(({ id, success }) => [id, success])).toEqual([
        [legacy, false],
        [anns, false],
        [adminsOwn, false],
        [bobs, true],
      ]);
      expect(await albumAssetIds(albumId)).toEqual(new Set([legacy, anns, adminsOwn]));

      const owner = await s.albums.removeAssets(f.annAuth, albumId, { ids: [legacy, anns, adminsOwn] });
      expect(owner.every(({ success }) => success)).toBe(true);
      expect(await albumAssetIds(albumId)).toEqual(new Set());
    });

    it('a viewer removes and adds nothing', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth, [await photo(s, f.ann.id)]);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [] });
      const mine = await photo(s, f.viewer.id);

      await expect(s.albums.addAssets(f.viewerAuth, albumId, { ids: [mine] })).rejects.toThrow();
      await expect(s.albums.removeAssets(f.viewerAuth, albumId, { ids: [mine] })).rejects.toThrow();
    });

    it('an adder row goes with its photo leaving the album', async () => {
      const s = setup();
      const f = await newFamily(s);
      const one = await photo(s, f.ann.id);
      const albumId = await createAlbum(s, f.annAuth, [one]);
      await s.albums.removeAssets(f.annAuth, albumId, { ids: [one] });

      const rows = await defaultDatabase
        .selectFrom('family_album_asset')
        .select('assetId')
        .where('albumId', '=', albumId)
        .execute();
      expect(rows).toEqual([]);
    });

    it('keeps stock rules for albums of people outside a family', async () => {
      const s = setup();
      const { user: owner } = await s.ctx.newUser();
      const { user: editor } = await s.ctx.newUser();
      const mine = await photo(s, editor.id);
      const { album } = await s.ctx.newAlbum({ ownerId: owner.id }, [await photo(s, owner.id)]);
      await s.ctx.newAlbumUser({ albumId: album.id, userId: editor.id, role: AlbumUserRole.Editor });
      const editorAuth = factory.auth({ user: editor });

      expect(await can(s, editorAuth, Permission.AlbumUpdate, album.id)).toBe(true);
      await s.albums.addAssets(editorAuth, album.id, { ids: [mine] });
      const [result] = await s.albums.removeAssets(editorAuth, album.id, { ids: [mine] });
      expect(result.success).toBe(true);
    });
  });

  describe('albums list', () => {
    it('says which of your albums are published and which you can add to', async () => {
      const s = setup();
      const f = await newFamily(s);
      const mine = await createAlbum(s, f.bobAuth);
      const published = await createAlbum(s, f.annAuth);
      const priv = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, published, { userIds: [f.bob.id] });

      const list = await s.familyAlbums.getAll(f.bobAuth);

      expect(list.map(({ albumId }) => albumId).sort()).toEqual([mine, published].sort());
      expect(list.find(({ albumId }) => albumId === mine)).toMatchObject({
        isOwner: true,
        published: false,
        canAdd: true,
      });
      expect(list.find(({ albumId }) => albumId === published)).toMatchObject({
        isOwner: false,
        published: true,
        canAdd: true,
      });
      expect(list.map(({ albumId }) => albumId)).not.toContain(priv);
      const viewerList = await s.familyAlbums.getAll(f.viewerAuth);
      expect(viewerList).toEqual([expect.objectContaining({ albumId: published, canAdd: false })]);
    });
  });

  describe('the feed', () => {
    it('shows a published album once, with its cover, count and publisher', async () => {
      const s = setup();
      const f = await newFamily(s);
      const one = await photo(s, f.ann.id);
      const two = await photo(s, f.ann.id);
      const albumId = await createAlbum(s, f.annAuth, [one, two]);

      expect(await feedAlbums(s, f.bobAuth)).toEqual([]);

      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [] });
      const items = await feedAlbums(s, f.viewerAuth);

      expect(items).toEqual([
        expect.objectContaining({
          type: 'album',
          id: albumId,
          albumId,
          albumName: 'Trip',
          count: 2,
          userId: f.ann.id,
          userName: 'Ann',
        }),
      ]);
      // the album's thumbnail: stock Immich picks one of the photos it was created with, in no set order
      expect([one, two]).toContain(items[0].coverAssetId);
      expect(items[0].createdAt).toBeInstanceOf(Date);
    });

    it('drops the post when the album is made private, and leaves out an empty album', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth, [await photo(s, f.ann.id)]);
      const empty = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [] });
      await s.familyAlbums.publish(f.annAuth, empty, { userIds: [] });
      expect((await feedAlbums(s, f.bobAuth)).map((item) => item.id)).toEqual([albumId]);

      await s.familyAlbums.makePrivate(f.annAuth, albumId);

      expect(await feedAlbums(s, f.bobAuth)).toEqual([]);
    });

    it('orders albums among photos by publish time, paging with the same cursor', async () => {
      const s = setup();
      const f = await newFamily(s);
      const old = await createAlbum(s, f.annAuth, [await photo(s, f.ann.id)]);
      const recent = await createAlbum(s, f.bobAuth, [await photo(s, f.bob.id)]);
      await s.familyAlbums.publish(f.annAuth, old, { userIds: [] });
      await s.familyAlbums.publish(f.bobAuth, recent, { userIds: [] });
      await defaultDatabase
        .updateTable('family_album')
        .set({ publishedAt: sql`now() - interval '3 days'` })
        .where('albumId', '=', old)
        .execute();

      const ids: string[] = [];
      let before: string | undefined;
      do {
        const page = await s.feed.getFeed(f.annAuth, { size: 1, timeZone: 'UTC', before } as any);
        ids.push(...page.items.filter((item) => item.type === 'album').map((item) => item.id));
        before = page.nextCursor ?? undefined;
      } while (before);

      expect(ids).toEqual([recent, old]);
    });

    it('keeps an album whose publisher was removed: it stays published, with their photos', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.bobAuth, [await photo(s, f.bob.id)]);
      await s.familyAlbums.publish(f.bobAuth, albumId, { userIds: [] });

      await s.sut.removeMember(f.adminAuth, f.bob.id);

      expect((await feedAlbums(s, f.annAuth)).map((item) => item.id)).toEqual([albumId]);
    });
  });

  describe('likes and comments on an album', () => {
    it('everyone on a published album, viewers too, can comment and like', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [] });

      for (const auth of [f.bobAuth, f.viewerAuth, f.adminAuth]) {
        const { value } = await s.activity.create(auth, { albumId, type: ReactionType.COMMENT, comment: 'Lovely' });
        expect(value.user.id).toBe(auth.user.id);
        await s.activity.create(auth, { albumId, type: ReactionType.LIKE });
      }
      // likes are anonymous: the viewer sees the three comments and their own like, and the count of all three
      const seen = await s.activity.getAll(f.viewerAuth, { albumId });
      expect(seen.filter((item) => item.type === ReactionType.COMMENT)).toHaveLength(3);
      expect(seen.filter((item) => item.type === ReactionType.LIKE).map((item) => item.user.id)).toEqual([f.viewer.id]);
      expect(await s.activity.getStatistics(f.viewerAuth, { albumId })).toMatchObject({ comments: 3, likes: 3 });
    });

    it('nobody but the owner comments on or sees a private album’s activity', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);

      for (const auth of [f.bobAuth, f.viewerAuth, f.adminAuth, f.serverAdminAuth]) {
        await expect(s.activity.create(auth, { albumId, type: ReactionType.COMMENT, comment: 'Hi' })).rejects.toThrow();
        await expect(s.activity.getAll(auth, { albumId })).rejects.toThrow();
      }
      await expect(
        s.activity.create(f.annAuth, { albumId, type: ReactionType.COMMENT, comment: 'Mine' }),
      ).resolves.toBeDefined();
    });
  });

  describe('editors one at a time', () => {
    it('adding or removing one editor leaves the others as they are', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });

      // a stale screen that never saw Bob added only adds the admin; Bob stays
      expect(
        (await s.familyAlbums.addEditors(f.annAuth, albumId, { userIds: [f.admin.id] })).editorIds.toSorted(),
      ).toEqual([f.admin.id, f.bob.id].toSorted());
      expect((await s.familyAlbums.removeEditor(f.annAuth, albumId, f.bob.id)).editorIds).toEqual([f.admin.id]);
      expect((await roles(albumId)).has(f.bob.id)).toBe(false);
      await expect(s.familyAlbums.addEditors(f.annAuth, albumId, { userIds: [f.viewer.id] })).rejects.toThrow();
      await expect(s.familyAlbums.addEditors(f.bobAuth, albumId, { userIds: [f.bob.id] })).rejects.toThrow();
    });

    it('a private album has no editors to add', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await expect(s.familyAlbums.addEditors(f.annAuth, albumId, { userIds: [f.bob.id] })).rejects.toThrow(
        'Only a Family album has editors',
      );
    });

    it('an editor made a family Viewer stops editing with the role change', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.annAuth);
      await s.familyAlbums.publish(f.annAuth, albumId, { userIds: [f.bob.id] });
      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, albumId)).toBe(true);

      // no repair afterwards: the change itself must take the rights away
      await s.ctx
        .get(FamilyRepository)
        .changeMemberRole(
          (await s.ctx.get(FamilyRepository).getMembership(f.admin.id))!.familyId,
          f.bob.id,
          FamilyRole.Viewer,
          f.admin.id,
        );

      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, albumId)).toBe(false);
      expect(await can(s, f.bobAuth, Permission.AlbumRead, albumId)).toBe(true);
    });
  });

  describe('albums that existed before', () => {
    it('stay published, at their creation date, by their owner, with roles unchanged', async () => {
      const s = setup();
      const f = await newFamily(s);
      const { user: outsider } = await s.ctx.newUser();
      const createdAt = new Date('2026-01-02T03:04:05.000Z');
      const { album: familyAlbum } = await s.ctx.newAlbum({ ownerId: f.ann.id, createdAt });
      const { album: outsiderAlbum } = await s.ctx.newAlbum({ ownerId: outsider.id });
      // as the old sharing wrote it: everyone an editor, family viewers viewers
      await s.ctx.newAlbumUser({ albumId: familyAlbum.id, userId: f.bob.id, role: AlbumUserRole.Editor });
      await s.ctx.newAlbumUser({ albumId: familyAlbum.id, userId: f.viewer.id, role: AlbumUserRole.Viewer });

      // run the migration again over a database that has these albums
      await sql`DROP TABLE "family_album_asset"`.execute(defaultDatabase);
      await sql`DROP TABLE "family_album"`.execute(defaultDatabase);
      await familyAlbumsUp(defaultDatabase as Kysely<any>);

      const rows = await defaultDatabase.selectFrom('family_album').selectAll().execute();
      expect(rows.map(({ albumId }) => albumId)).toContain(familyAlbum.id);
      expect(rows.map(({ albumId }) => albumId)).not.toContain(outsiderAlbum.id);
      expect(rows.find(({ albumId }) => albumId === familyAlbum.id)).toMatchObject({
        publishedAt: createdAt,
        publishedBy: f.ann.id,
      });
      // roles untouched, and everyone still edits
      expect((await roles(familyAlbum.id)).get(f.bob.id)).toBe(AlbumUserRole.Editor);
      expect(await can(s, f.bobAuth, Permission.AlbumAssetCreate, familyAlbum.id)).toBe(true);
      expect(await can(s, f.viewerAuth, Permission.AlbumAssetCreate, familyAlbum.id)).toBe(false);
      expect((await s.familyAlbums.get(f.bobAuth, familyAlbum.id)).published).toBe(true);
      // a restart's reconciliation does not change them
      await s.sut.updateMember(f.adminAuth, f.bob.id, { role: FamilyRole.Member });
      expect((await roles(familyAlbum.id)).get(f.bob.id)).toBe(AlbumUserRole.Editor);
    });
  });

  describe('a member who is removed', () => {
    it('leaves their albums published and the photos others added to them in place', async () => {
      const s = setup();
      const f = await newFamily(s);
      const albumId = await createAlbum(s, f.bobAuth, [await photo(s, f.bob.id)]);
      await s.familyAlbums.publish(f.bobAuth, albumId, { userIds: [f.ann.id] });
      const annPhoto = await photo(s, f.ann.id);
      await s.ctx.database.insertInto('album_asset').values({ albumId, assetId: annPhoto }).execute();
      const rolesBefore = await roles(albumId);

      await s.sut.removeMember(f.adminAuth, f.bob.id);

      const row = await defaultDatabase
        .selectFrom('family_album')
        .selectAll()
        .where('albumId', '=', albumId)
        .executeTakeFirstOrThrow();
      expect(row.publishedAt).not.toBeNull();
      expect(row.publishedBy).toBe(f.bob.id);
      expect(await roles(albumId)).toEqual(rolesBefore);
      const assets = await defaultDatabase
        .selectFrom('album_asset')
        .select('assetId')
        .where('albumId', '=', albumId)
        .execute();
      expect(assets.map((item) => item.assetId)).toContain(annPhoto);
    });
  });
});

describe('/family/albums over HTTP', () => {
  let http: ControllerContext;
  let s: Setup;

  beforeAll(async () => {
    s = setup();
    http = await controllerSetup(FamilyAlbumController, [{ provide: FamilyAlbumService, useValue: s.familyAlbums }]);
    return () => http.close();
  });

  beforeEach(() => {
    http.reset();
  });

  it('publishes, reports the state, sets editors and makes private', async () => {
    const f = await newFamily(s);
    const albumId = await createAlbum(s, f.annAuth);
    http.authenticate.mockResolvedValue(f.annAuth);

    const published = await request(http.getHttpServer())
      .post(`/family/albums/${albumId}/publish`)
      .send({ userIds: [f.bob.id] });
    expect(published.status).toBe(200);
    expect(published.body).toEqual({
      albumId,
      ownerId: f.ann.id,
      isOwner: true,
      published: true,
      publishedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      publishedBy: f.ann.id,
      editorIds: [f.bob.id],
      canAdd: true,
      canRemoveAny: true,
      removableAssetIds: [],
    });

    const editors = await request(http.getHttpServer())
      .put(`/family/albums/${albumId}/editors`)
      .send({ userIds: [f.admin.id] });
    expect(editors.status).toBe(200);
    expect(editors.body.editorIds).toEqual([f.admin.id]);

    const list = await request(http.getHttpServer()).get('/family/albums');
    expect(list.status).toBe(200);
    expect(list.body).toContainEqual({
      albumId,
      ownerId: f.ann.id,
      isOwner: true,
      published: true,
      publishedAt: expect.any(String),
      canAdd: true,
    });

    http.authenticate.mockResolvedValue(f.adminAuth);
    const asEditor = await request(http.getHttpServer()).get(`/family/albums/${albumId}`);
    expect(asEditor.body).toMatchObject({ isOwner: false, canAdd: true, canRemoveAny: false, removableAssetIds: [] });
    const refused = await request(http.getHttpServer()).post(`/family/albums/${albumId}/private`);
    expect(refused.status).toBe(403);

    http.authenticate.mockResolvedValue(f.annAuth);
    const priv = await request(http.getHttpServer()).post(`/family/albums/${albumId}/private`);
    expect(priv.status).toBe(200);
    expect(priv.body).toMatchObject({ published: false, publishedAt: null, publishedBy: null, editorIds: [] });
  });

  it('refuses a server admin who is neither owner nor on the album', async () => {
    const f = await newFamily(s);
    const albumId = await createAlbum(s, f.annAuth);
    http.authenticate.mockResolvedValue(f.serverAdminAuth);

    expect((await request(http.getHttpServer()).get(`/family/albums/${albumId}`)).status).toBe(400);
    expect((await request(http.getHttpServer()).post(`/family/albums/${albumId}/publish`).send({})).status).toBe(400);
  });
});
