import { Kysely } from 'kysely';
import { SyncEntityType, SyncRequestType } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { MapService } from 'src/services/map.service.js';
import { SyncTestContext, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

// Favorites are personal in a family (family_asset_favorite). The old flag on the photo (asset.isFavorite) is
// whatever the owner had before the family existed, or stock Immich wrote: nobody else may learn it, and a
// person's own favorites must be what the map filters on and what sync sends.

let defaultDatabase: Kysely<DB>;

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

const real = [
  AccessRepository,
  AlbumRepository,
  ClusterGroupRepository,
  FamilyRepository,
  PartnerRepository,
  PersonRepository,
  UserRepository,
];

const setup = () => {
  const sync = new SyncTestContext(defaultDatabase);
  const family = newMediumService(FamilyService, {
    database: defaultDatabase,
    real,
    mock: [LoggingRepository, EventRepository],
  });
  const map = newMediumService(MapService, {
    database: defaultDatabase,
    real: [...real, MapRepository],
    mock: [LoggingRepository],
  });
  return { sync, family: family.sut, familyRepository: sync.get(FamilyRepository), map: map.sut };
};

/** An admin and a member (the one who syncs and looks at the map) in one family. */
const newFamily = async ({ sync, family }: ReturnType<typeof setup>) => {
  const { user: admin } = await sync.newUser({ isAdmin: true });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await family.create(adminAuth, {});
  const { auth: memberAuth, user: member } = await sync.newSyncAuthUser();
  await family.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
  return { admin, adminAuth, member, memberAuth };
};

const newPhoto = async (sync: SyncTestContext, ownerId: string, isFavorite: boolean) => {
  const { asset } = await sync.newAsset({ ownerId, isFavorite });
  await sync.newExif({ assetId: asset.id, latitude: 52.5, longitude: 13.4 });
  return asset;
};

const syncedFavorite = (response: Array<{ type: string; data?: any }>, type: string, assetId: string) =>
  response.find((item) => item.type === type && item.data?.id === assetId)?.data?.isFavorite;

describe('personal favorites in a family', () => {
  describe('map', () => {
    it('filters on the requester’s own favorites, not the owner’s old flag', async () => {
      const setupResult = setup();
      const { sync, map, familyRepository } = setupResult;
      const { admin, adminAuth, member, memberAuth } = await newFamily(setupResult);
      // the admin's old flag is set on A only; the member favorited B, which carries no flag
      const photoA = await newPhoto(sync, admin.id, true);
      const photoB = await newPhoto(sync, admin.id, false);
      await familyRepository.setFavorites(member.id, [photoB.id], true);

      const ids = async (auth: typeof memberAuth, isFavorite: boolean) =>
        (await map.getMapMarkers(auth, { isFavorite })).map(({ id }) => id).sort();

      expect(await ids(memberAuth, true)).toEqual([photoB.id]);
      expect(await ids(memberAuth, false)).toEqual([photoA.id]);
      // the admin has not favorited either (the flag on the photo is not a favorite in a family)
      expect(await ids(adminAuth, true)).toEqual([]);
      expect(await ids(adminAuth, false)).toEqual([photoA.id, photoB.id].sort());
    });
  });

  describe('sync', () => {
    // P172 step 1 removed the partner rows the partner-asset stream is built on; the family sync stream is a later step
    it.skip('sends a partner’s photo with the requester’s favorite, not the owner’s flag', async () => {
      const setupResult = setup();
      const { sync, familyRepository } = setupResult;
      const { admin, member, memberAuth } = await newFamily(setupResult);
      const flagged = await newPhoto(sync, admin.id, true);
      const mine = await newPhoto(sync, admin.id, false);
      await familyRepository.setFavorites(member.id, [mine.id], true);

      const response = await sync.syncStream(memberAuth, [SyncRequestType.PartnerAssetsV2]);

      expect(syncedFavorite(response, SyncEntityType.PartnerAssetV2, flagged.id)).toBe(false);
      expect(syncedFavorite(response, SyncEntityType.PartnerAssetV2, mine.id)).toBe(true);
    });

    it('sends a person’s own photo with their own favorite, not a stale flag on the photo', async () => {
      const setupResult = setup();
      const { sync, familyRepository } = setupResult;
      const { member, memberAuth } = await newFamily(setupResult);
      // favorited, then unfavorited since the family began: the flag on the photo was never cleared
      const stale = await newPhoto(sync, member.id, true);
      const current = await newPhoto(sync, member.id, false);
      await familyRepository.setFavorites(member.id, [current.id], true);

      const response = await sync.syncStream(memberAuth, [SyncRequestType.AssetsV2]);

      expect(syncedFavorite(response, SyncEntityType.AssetV2, stale.id)).toBe(false);
      expect(syncedFavorite(response, SyncEntityType.AssetV2, current.id)).toBe(true);
    });

    it('sends an album photo with the requester’s favorite', async () => {
      const setupResult = setup();
      const { sync, familyRepository } = setupResult;
      const { admin, member, memberAuth } = await newFamily(setupResult);
      const flagged = await newPhoto(sync, admin.id, true);
      const mine = await newPhoto(sync, admin.id, false);
      await familyRepository.setFavorites(member.id, [mine.id], true);
      const { album } = await sync.newAlbum({ ownerId: admin.id });
      await sync.newAlbumAsset({ albumId: album.id, assetId: flagged.id });
      await sync.newAlbumAsset({ albumId: album.id, assetId: mine.id });
      await sync.newAlbumUser({ albumId: album.id, userId: member.id });

      const response = await sync.syncStream(memberAuth, [SyncRequestType.AlbumAssetsV2]);

      expect(syncedFavorite(response, SyncEntityType.AlbumAssetCreateV2, flagged.id)).toBe(false);
      expect(syncedFavorite(response, SyncEntityType.AlbumAssetCreateV2, mine.id)).toBe(true);
    });

    // P172 step 1 removed the partner rows the partner-asset stream is built on; the family sync stream is a later step
    it.skip('sends the photo again when the requester favorites or unfavorites it', async () => {
      const setupResult = setup();
      const { sync, familyRepository } = setupResult;
      const { admin, member, memberAuth } = await newFamily(setupResult);
      const photo = await newPhoto(sync, admin.id, false);
      const types = [SyncRequestType.PartnerAssetsV2];

      const first = await sync.syncStream(memberAuth, types);
      expect(syncedFavorite(first, SyncEntityType.PartnerAssetV2, photo.id)).toBe(false);
      await sync.syncAckAll(memberAuth, first);
      await sync.assertSyncIsComplete(memberAuth, types);

      await familyRepository.setFavorites(member.id, [photo.id], true);
      const afterFavorite = await sync.syncStream(memberAuth, types);
      expect(syncedFavorite(afterFavorite, SyncEntityType.PartnerAssetV2, photo.id)).toBe(true);
      await sync.syncAckAll(memberAuth, afterFavorite);

      // marking it again changes nothing, so nothing is sent
      await familyRepository.setFavorites(member.id, [photo.id], true);
      await sync.assertSyncIsComplete(memberAuth, types);

      await familyRepository.setFavorites(member.id, [photo.id], false);
      const afterUnfavorite = await sync.syncStream(memberAuth, types);
      expect(syncedFavorite(afterUnfavorite, SyncEntityType.PartnerAssetV2, photo.id)).toBe(false);
    });
  });
});
