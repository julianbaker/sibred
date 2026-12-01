import { BadRequestException } from '@nestjs/common';
import {
  collectAssetResponses,
  familyApplyFavorites,
  familyFavoriteIds,
  familySetFavorite,
} from 'src/family/family-favorites.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { clearConfigCache } from 'src/utils/config.js';
import { newUuid } from 'test/small.factory.js';

const photo = (id: string, isFavorite = false) => ({ id, ownerId: newUuid(), originalFileName: 'a.jpg', isFavorite });

describe('family favorites', () => {
  const me = newUuid();
  const auth = { user: { id: me } } as never;
  const familyId = newUuid();

  const family = {
    getMembership: vitest.fn(),
    getFamilyAssetIds: vitest.fn(),
    getFavoriteAssetIds: vitest.fn(),
    setFavorites: vitest.fn(),
  };
  const access = { asset: { checkOwnerAccess: vitest.fn() } };
  const deps = { family, access } as never;

  beforeEach(() => {
    process.env.IMMICH_FAMILY_ENABLED = 'true';
    clearConfigCache();
    vitest.resetAllMocks();
    family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Viewer });
    family.getFamilyAssetIds.mockResolvedValue(new Set());
    family.getFavoriteAssetIds.mockResolvedValue(new Set());
    access.asset.checkOwnerAccess.mockResolvedValue(new Set());
  });

  afterEach(() => {
    delete process.env.IMMICH_FAMILY_ENABLED;
    clearConfigCache();
  });

  describe('familySetFavorite', () => {
    it("saves a viewer's favorite on a photo the family shares, as their own", async () => {
      const id = newUuid();
      family.getFamilyAssetIds.mockResolvedValue(new Set([id]));

      await expect(familySetFavorite(deps, auth, [id], true)).resolves.toBe(true);

      expect(family.getFamilyAssetIds).toHaveBeenCalledWith(familyId, [id]);
      expect(family.setFavorites).toHaveBeenCalledWith(me, [id], true);
    });

    it('removes a favorite', async () => {
      const id = newUuid();
      access.asset.checkOwnerAccess.mockResolvedValue(new Set([id]));

      await expect(familySetFavorite(deps, auth, [id], false)).resolves.toBe(true);

      expect(family.setFavorites).toHaveBeenCalledWith(me, [id], false);
    });

    it('refuses a photo that is neither theirs nor shared by the family, and saves nothing', async () => {
      const shared = newUuid();
      const stranger = newUuid();
      family.getFamilyAssetIds.mockResolvedValue(new Set([shared]));

      await expect(familySetFavorite(deps, auth, [shared, stranger], true)).rejects.toBeInstanceOf(BadRequestException);

      expect(family.setFavorites).not.toHaveBeenCalled();
    });

    it("lets someone in no family favorite their own photos, but nobody else's", async () => {
      const mine = newUuid();
      family.getMembership.mockResolvedValue(undefined);
      access.asset.checkOwnerAccess.mockResolvedValue(new Set([mine]));

      await expect(familySetFavorite(deps, auth, [mine], true)).resolves.toBe(true);
      await expect(familySetFavorite(deps, auth, [newUuid()], true)).rejects.toBeInstanceOf(BadRequestException);

      expect(family.getFamilyAssetIds).not.toHaveBeenCalled();
      expect(family.setFavorites).toHaveBeenCalledTimes(1);
    });

    it('leaves an update without a favorite alone', async () => {
      await expect(familySetFavorite(deps, auth, [newUuid()], undefined)).resolves.toBe(false);
      expect(family.setFavorites).not.toHaveBeenCalled();
    });

    it('leaves it to stock Immich when the family features are off', async () => {
      delete process.env.IMMICH_FAMILY_ENABLED;
      clearConfigCache();

      await expect(familySetFavorite(deps, auth, [newUuid()], true)).resolves.toBe(false);
      await expect(familyFavoriteIds(deps, auth, [newUuid()])).resolves.toBeNull();
      expect(family.setFavorites).not.toHaveBeenCalled();
    });
  });

  describe('collectAssetResponses', () => {
    it('finds photos wherever they sit in a response', () => {
      const a = photo('a');
      const b = photo('b');
      const c = photo('c');
      const body = { album: { assets: [a, b] }, memories: [{ assets: [c] }], total: 3 };

      expect(collectAssetResponses(body).map(({ id }) => id)).toEqual(['a', 'b', 'c']);
      expect(collectAssetResponses([a]).map(({ id }) => id)).toEqual(['a']);
      expect(collectAssetResponses(a).map(({ id }) => id)).toEqual(['a']);
    });

    it('ignores things that only look a little like a photo, and lists of plain values', () => {
      const person = { id: 'p', name: 'Ada', isFavorite: true };
      const bucket = { id: ['a', 'b'], isFavorite: [true, false], ownerId: ['x', 'y'] };

      expect(collectAssetResponses({ people: [person], bucket, when: new Date(), file: Buffer.from('x') })).toEqual([]);
      expect(collectAssetResponses(null)).toEqual([]);
      expect(collectAssetResponses('text')).toEqual([]);
    });
  });

  describe('familyApplyFavorites', () => {
    it("sets every photo to the signed-in user's own favorite, whatever the photo's own flag says", async () => {
      const mine = photo('mine', false);
      const theirs = photo('theirs', true);
      family.getFavoriteAssetIds.mockResolvedValue(new Set(['mine']));

      await familyApplyFavorites(deps, auth, { assets: [mine, theirs, mine] });

      expect(family.getFavoriteAssetIds).toHaveBeenCalledWith(me, ['mine', 'theirs']);
      expect(mine.isFavorite).toBe(true);
      expect(theirs.isFavorite).toBe(false);
    });

    it('asks nothing when the response has no photos, for a shared link, or with the family features off', async () => {
      const one = photo('one', true);

      await familyApplyFavorites(deps, auth, { people: [] });
      await familyApplyFavorites(deps, { user: { id: me }, sharedLink: { id: newUuid() } } as never, [one]);
      delete process.env.IMMICH_FAMILY_ENABLED;
      clearConfigCache();
      await familyApplyFavorites(deps, auth, [one]);

      expect(family.getFavoriteAssetIds).not.toHaveBeenCalled();
      expect(one.isFavorite).toBe(true);
    });
  });
});
