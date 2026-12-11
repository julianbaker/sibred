import { Kysely } from 'kysely';
import { AlbumUserRole, Permission } from 'src/enum.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumUserRepository } from 'src/repositories/album-user.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { AlbumService } from 'src/services/album.service.js';
import { checkAccess } from 'src/utils/access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
Removing a member locks their sign-in and nothing else: albums and face crops that cross between them and the
rest of the family stay as they are (their photos stay in the family), and nobody outside the family joins a
family album.
*/

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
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
  const albumService = newMediumService(AlbumService, { database: defaultDatabase, real, mock });
  albumService.ctx.getMock(EventRepository).emit.mockResolvedValue();
  const albums = albumService.sut;
  const people = newMediumService(FamilyPeopleService, { database: defaultDatabase, real, mock }).sut;
  return { sut: family.sut, ctx, albums, people, access: ctx.get(AccessRepository) };
};

type Setup = ReturnType<typeof setup>;

const newFamily = async ({ sut, ctx }: Setup) => {
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: member } = await ctx.newUser();
  const { user: outsider } = await ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await sut.create(adminAuth, {});
  await sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
  return { admin, member, outsider, adminAuth, memberAuth: factory.auth({ user: member }) };
};

const canDownload = async (access: AccessRepository, auth: ReturnType<typeof factory.auth>, assetId: string) => {
  const allowed = await checkAccess(access, { auth, permission: Permission.AssetDownload, ids: [assetId] });
  return allowed.has(assetId);
};

const albumAssetIds = async ({ ctx }: Setup, albumId: string) => {
  const rows = await ctx.database.selectFrom('album_asset').select('assetId').where('albumId', '=', albumId).execute();
  return rows.map(({ assetId }) => assetId).sort();
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  await defaultDatabase.deleteFrom('family').execute();
  await defaultDatabase.deleteFrom('partner').execute();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe('family revocation', () => {
  describe('albums after removal', () => {
    it('leaves albums and the photos in them exactly as they were, both ways', async () => {
      const s = setup();
      const { admin, member, adminAuth, memberAuth } = await newFamily(s);
      const { asset: adminAsset } = await s.ctx.newAsset({ ownerId: admin.id });
      const { asset: memberAsset } = await s.ctx.newAsset({ ownerId: member.id });
      const { album: memberAlbum } = await s.ctx.newAlbum({ ownerId: member.id }, [adminAsset.id, memberAsset.id]);
      const { album: adminAlbum } = await s.ctx.newAlbum({ ownerId: admin.id }, [adminAsset.id, memberAsset.id]);
      await s.ctx.newAlbumUser({ albumId: adminAlbum.id, userId: member.id, role: AlbumUserRole.Editor });
      const memberAlbumBefore = await albumAssetIds(s, memberAlbum.id);
      const adminAlbumBefore = await albumAssetIds(s, adminAlbum.id);

      await s.sut.removeMember(adminAuth, member.id);

      expect(await albumAssetIds(s, memberAlbum.id)).toEqual(memberAlbumBefore);
      expect(await albumAssetIds(s, adminAlbum.id)).toEqual(adminAlbumBefore);
      const albumUser = await s.ctx.database
        .selectFrom('album_user')
        .select('role')
        .where('albumId', '=', adminAlbum.id)
        .where('userId', '=', member.id)
        .executeTakeFirst();
      expect(albumUser?.role).toBe(AlbumUserRole.Editor);
      // the remaining members still open the removed member's photo, and the family still holds it
      expect(await canDownload(s.access, adminAuth, memberAsset.id)).toBe(true);
      expect(await canDownload(s.access, memberAuth, memberAsset.id)).toBe(true);
    });
  });

  describe('albums with accounts outside the family', () => {
    it('refuses adding an outsider to a family album', async () => {
      const s = setup();
      const { member, outsider, memberAuth } = await newFamily(s);
      const { album } = await s.ctx.newAlbum({ ownerId: member.id });

      await expect(
        s.albums.addUsers(memberAuth, album.id, { albumUsers: [{ userId: outsider.id, role: AlbumUserRole.Viewer }] }),
      ).rejects.toThrow('shared by setting their visibility to Family'); // a family album is shared only by publishing it, never person by person
    });

    it('refuses creating a family album shared with an outsider', async () => {
      const s = setup();
      const { member, outsider, memberAuth } = await newFamily(s);

      await expect(
        s.albums.create(memberAuth, {
          albumName: 'Trip',
          albumUsers: [{ userId: outsider.id, role: AlbumUserRole.Viewer }],
        }),
      ).rejects.toThrow('shared by setting their visibility to Family'); // a family album is shared only by publishing it, never person by person
      expect(member.id).toBeDefined();
    });

    it('refuses adding family photos to an album that has an outsider', async () => {
      const s = setup();
      const { admin, member, outsider, memberAuth } = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: admin.id });
      const { album } = await s.ctx.newAlbum({ ownerId: member.id });
      await s.ctx.newAlbumUser({ albumId: album.id, userId: outsider.id, role: AlbumUserRole.Viewer });

      await expect(s.albums.addAssets(memberAuth, album.id, { ids: [asset.id] })).rejects.toThrow("can't go in it");
    });

    it('leaves people outside any family with the stock behavior', async () => {
      const s = setup();
      const { user: a } = await s.ctx.newUser();
      const { user: b } = await s.ctx.newUser();
      const { album } = await s.ctx.newAlbum({ ownerId: a.id });

      await expect(
        s.albums.addUsers(factory.auth({ user: a }), album.id, {
          albumUsers: [{ userId: b.id, role: AlbumUserRole.Viewer }],
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('face crops after removal', () => {
    it("keeps every cover and its crop: the removed member's photos are still the family's", async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s);
      const { asset: adminAsset } = await s.ctx.newAsset({ ownerId: admin.id });
      const { asset: memberAsset } = await s.ctx.newAsset({ ownerId: member.id });
      const { assetFace: onAdmin } = await s.ctx.newAssetFace({ assetId: adminAsset.id });
      const { assetFace: onMember } = await s.ctx.newAssetFace({ assetId: memberAsset.id });
      const { person: memberCopy } = await s.ctx.newPerson({
        ownerId: member.id,
        faceAssetId: onAdmin.id,
        thumbnailPath: '/thumbs/member-of-admin.jpg',
      });
      const { person: adminCopy } = await s.ctx.newPerson({
        ownerId: admin.id,
        faceAssetId: onMember.id,
        thumbnailPath: '/thumbs/admin-of-member.jpg',
      });

      await s.sut.removeMember(adminAuth, member.id);

      const rows = await s.ctx.database
        .selectFrom('person')
        .select(['personGroupId', 'faceAssetId', 'thumbnailPath'])
        .where('personGroupId', 'in', [memberCopy.personGroupId, adminCopy.personGroupId])
        .execute();
      const byGroup = new Map(rows.map((row) => [row.personGroupId, row]));
      expect(byGroup.get(memberCopy.personGroupId)).toEqual(
        expect.objectContaining({ faceAssetId: onAdmin.id, thumbnailPath: '/thumbs/member-of-admin.jpg' }),
      );
      expect(byGroup.get(adminCopy.personGroupId)).toEqual(
        expect.objectContaining({ faceAssetId: onMember.id, thumbnailPath: '/thumbs/admin-of-member.jpg' }),
      );
    });

    it("serves a crop cut from the removed member's photo to the remaining members", async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s);
      const { asset: memberAsset } = await s.ctx.newAsset({ ownerId: member.id });
      const { assetFace: onMember } = await s.ctx.newAssetFace({ assetId: memberAsset.id });
      const { person: adminCopy } = await s.ctx.newPerson({
        ownerId: admin.id,
        faceAssetId: onMember.id,
        thumbnailPath: '/thumbs/admin-of-member.jpg',
      });

      await s.sut.removeMember(adminAuth, member.id);

      expect(await s.people.canServeOwnThumbnail(adminAuth, adminCopy.personGroupId)).toBe(true);
    });
  });
});
