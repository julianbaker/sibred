import { Kysely } from 'kysely';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (db?: Kysely<DB>) => {
  const { ctx } = newMediumService(BaseService, {
    database: db || defaultDatabase,
    real: [MapRepository],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(MapRepository) };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(MapRepository.name, () => {
  describe('getMapMarkers', () => {
    it('should give a stack one pin, for its primary asset, and every unstacked asset its own', async () => {
      const { ctx, sut } = setup();
      const { user } = await ctx.newUser();
      const newPhoto = async () => {
        const { asset } = await ctx.newAsset({ ownerId: user.id });
        await ctx.newExif({ assetId: asset.id, latitude: 52.5, longitude: 13.4 });
        return asset;
      };
      const primary = await newPhoto();
      const hiddenOne = await newPhoto();
      const hiddenTwo = await newPhoto();
      const single = await newPhoto();
      await ctx.newStack({ ownerId: user.id }, [primary.id, hiddenOne.id, hiddenTwo.id]);

      const markers = await sut.getMapMarkers(user.id, [user.id], []);

      expect(markers.map(({ id }) => id).sort()).toEqual([primary.id, single.id].sort());
    });
  });
});
