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
What a removed member keeps: albums and face crops that crossed the family's boundary are cut with the
membership, and nobody outside the family joins a family album.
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
  return rows.map(({ assetId }) => assetId);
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
    it('stops a removed member reaching the family photos through an album they own', async () => {
      const s = setup();
      const { admin, member, adminAuth, memberAuth } = await newFamily(s);
      const { asset: adminAsset } = await s.ctx.newAsset({ ownerId: admin.id });
      const { asset: memberAsset } = await s.ctx.newAsset({ ownerId: member.id });
      const { album: memberAlbum } = await s.ctx.newAlbum({ ownerId: member.id }, [adminAsset.id, memberAsset.id]);
      expect(await canDownload(s.access, memberAuth, adminAsset.id)).toBe(true);

      await s.sut.removeMember(adminAuth, member.id);

      expect(await canDownload(s.access, memberAuth, adminAsset.id)).toBe(false);
      // the leaver keeps their own album and photo
      expect(await albumAssetIds(s, memberAlbum.id)).toEqual([memberAsset.id]);
      expect(await canDownload(s.access, memberAuth, memberAsset.id)).toBe(true);
    });

    it("stops the remaining members reaching a removed member's photos through their albums", async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s);
      const { asset: adminAsset } = await s.ctx.newAsset({ ownerId: admin.id });
      const { asset: memberAsset } = await s.ctx.newAsset({ ownerId: member.id });
      const { album: adminAlbum } = await s.ctx.newAlbum({ ownerId: admin.id }, [adminAsset.id, memberAsset.id]);
      // the leaver was also added by hand to an album of the admin that holds the admin's photo
      await s.ctx.newAlbumUser({ albumId: adminAlbum.id, userId: member.id, role: AlbumUserRole.Editor });

      await s.sut.removeMember(adminAuth, member.id);

      expect(await albumAssetIds(s, adminAlbum.id)).toEqual([adminAsset.id]);
      expect(await canDownload(s.access, factory.auth({ user: member }), adminAsset.id)).toBe(false);
      expect(await canDownload(s.access, adminAuth, adminAsset.id)).toBe(true);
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
    it('clears covers cut from the other side, both ways, and keeps the rest', async () => {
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
      const { person: adminOwn } = await s.ctx.newPerson({
        ownerId: admin.id,
        faceAssetId: onAdmin.id,
        thumbnailPath: '/thumbs/admin-own.jpg',
      });

      await s.sut.removeMember(adminAuth, member.id);

      const rows = await s.ctx.database
        .selectFrom('person')
        .select(['personGroupId', 'faceAssetId', 'thumbnailPath'])
        .where('personGroupId', 'in', [memberCopy.personGroupId, adminCopy.personGroupId, adminOwn.personGroupId])
        .execute();
      const byGroup = new Map(rows.map((row) => [row.personGroupId, row]));
      expect(byGroup.get(memberCopy.personGroupId)).toEqual(
        expect.objectContaining({ faceAssetId: null, thumbnailPath: '' }),
      );
      expect(byGroup.get(adminCopy.personGroupId)).toEqual(
        expect.objectContaining({ faceAssetId: null, thumbnailPath: '' }),
      );
      expect(byGroup.get(adminOwn.personGroupId)).toEqual(
        expect.objectContaining({ faceAssetId: onAdmin.id, thumbnailPath: '/thumbs/admin-own.jpg' }),
      );
    });

    it('does not serve a stored crop from a photo the requester can no longer open', async () => {
      const s = setup();
      const { admin, member, adminAuth, memberAuth } = await newFamily(s);
      const { asset: adminAsset } = await s.ctx.newAsset({ ownerId: admin.id });
      const { asset: memberAsset } = await s.ctx.newAsset({ ownerId: member.id });
      const { assetFace: onAdmin } = await s.ctx.newAssetFace({ assetId: adminAsset.id });
      const { assetFace: onMember } = await s.ctx.newAssetFace({ assetId: memberAsset.id });
      const { person: stale } = await s.ctx.newPerson({
        ownerId: member.id,
        faceAssetId: onAdmin.id,
        thumbnailPath: '/t.jpg',
      });
      const { person: own } = await s.ctx.newPerson({
        ownerId: member.id,
        faceAssetId: onMember.id,
        thumbnailPath: '/o.jpg',
      });

      // while a member, the admin's photo is open to them
      expect(await s.people.canServeOwnThumbnail(memberAuth, stale.personGroupId)).toBe(true);

      await s.sut.removeMember(adminAuth, member.id);
      // a record that still points at the admin's photo (as one written before the fix would)
      await s.ctx.database
        .updateTable('person')
        .set({ faceAssetId: onAdmin.id, thumbnailPath: '/t.jpg' })
        .where('personGroupId', '=', stale.personGroupId)
        .execute();

      expect(await s.people.canServeOwnThumbnail(memberAuth, stale.personGroupId)).toBe(false);
      expect(await s.people.canServeOwnThumbnail(memberAuth, own.personGroupId)).toBe(true);
    });
  });
});
