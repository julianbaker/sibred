import { BadRequestException } from '@nestjs/common';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(TimelineService.name, () => {
  let sut: TimelineService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(TimelineService));
  });

  describe('getTimeBuckets', () => {
    it("should return buckets if userId and albumId aren't set", async () => {
      mocks.asset.getTimeBuckets.mockResolvedValue([{ timeBucket: 'bucket', count: 1 }]);

      await expect(sut.getTimeBuckets(authStub.admin, {})).resolves.toEqual(
        expect.arrayContaining([{ timeBucket: 'bucket', count: 1 }]),
      );
      expect(mocks.asset.getTimeBuckets).toHaveBeenCalledWith(
        {
          userIds: [authStub.admin.user.id],
        },
        authStub.admin,
      );
    });

    it('should pass the asset type to the repository (family fork, P147 part 3)', async () => {
      mocks.asset.getTimeBuckets.mockResolvedValue([{ timeBucket: 'bucket', count: 1 }]);

      await sut.getTimeBuckets(authStub.admin, { assetType: AssetType.Video });

      expect(mocks.asset.getTimeBuckets).toHaveBeenCalledWith(
        { assetType: AssetType.Video, userIds: [authStub.admin.user.id] },
        authStub.admin,
      );
    });

    it('should pass bbox options to repository when all bbox fields are provided', async () => {
      mocks.asset.getTimeBuckets.mockResolvedValue([{ timeBucket: 'bucket', count: 1 }]);

      await sut.getTimeBuckets(authStub.admin, {
        bbox: {
          west: -70,
          south: -30,
          east: 120,
          north: 55,
        },
      });

      expect(mocks.asset.getTimeBuckets).toHaveBeenCalledWith(
        {
          userIds: [authStub.admin.user.id],
          bbox: { west: -70, south: -30, east: 120, north: 55 },
        },
        authStub.admin,
      );
    });
  });

  describe('getTimeBucket', () => {
    it('should return the assets for a album time bucket if user has album.read', async () => {
      mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set(['album-id']));
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', albumId: 'album-id' })).resolves.toEqual(
        json,
      );

      expect(mocks.access.album.checkOwnerAccess).toHaveBeenCalledWith(authStub.admin.user.id, new Set(['album-id']));
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        {
          timeBucket: 'bucket',
          albumId: 'album-id',
        },
        authStub.admin,
      );
    });

    it('should return the assets for a archive time bucket if user has archive.read', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Archive,
          userId: authStub.admin.user.id,
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        expect.objectContaining({
          timeBucket: 'bucket',
          visibility: AssetVisibility.Archive,
          userIds: [authStub.admin.user.id],
        }),
        authStub.admin,
      );
    });

    it('should check permissions to read tag', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
      mocks.access.tag.checkOwnerAccess.mockResolvedValue(new Set(['tag-123']));

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          userId: authStub.admin.user.id,
          tagId: 'tag-123',
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        {
          tagId: 'tag-123',
          timeBucket: 'bucket',
          userIds: [authStub.admin.user.id],
        },
        authStub.admin,
      );
    });

    it('should return the assets for a library time bucket if user has library.read', async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });

      await expect(
        sut.getTimeBucket(authStub.admin, {
          timeBucket: 'bucket',
          userId: authStub.admin.user.id,
        }),
      ).resolves.toEqual(json);
      expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
        'bucket',
        expect.objectContaining({
          timeBucket: 'bucket',
          userIds: [authStub.admin.user.id],
        }),
        authStub.admin,
      );
    });

    it("should return another family member's timeline and favorites like your own", async () => {
      const json = `[{ id: ['asset-id'] }]`;
      mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
      mocks.access.family.checkTimelineReadAccess.mockResolvedValue(new Set(['member-id']));

      for (const dto of [{}, { isFavorite: true }]) {
        await expect(
          sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', userId: 'member-id', ...dto }),
        ).resolves.toEqual(json);
        expect(mocks.asset.getTimeBucket).toHaveBeenLastCalledWith(
          'bucket',
          { timeBucket: 'bucket', userIds: ['member-id'], ...dto },
          authStub.admin,
        );
      }
    });

    it("should refuse someone outside the family's timeline", async () => {
      await expect(sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', userId: 'stranger-id' })).rejects.toThrow(
        BadRequestException,
      );
      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    it("should throw an error for another member's trashed or locked assets", async () => {
      mocks.access.family.checkTimelineReadAccess.mockResolvedValue(new Set(['member-id']));

      for (const dto of [{ isTrashed: true }]) {
        await expect(
          sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', userId: 'member-id', ...dto }),
        ).rejects.toThrow(BadRequestException);
      }
      await expect(
        sut.getTimeBucket(authStub.adminWithElevatedPermission, {
          timeBucket: 'bucket',
          userId: 'member-id',
          visibility: AssetVisibility.Locked,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(mocks.asset.getTimeBucket).not.toHaveBeenCalled();
    });

    describe('with the family on', () => {
      beforeEach(() => {
        process.env.IMMICH_FAMILY_ENABLED = 'true';
      });

      afterEach(() => {
        delete process.env.IMMICH_FAMILY_ENABLED;
      });

      it("should cover every family member's photos (a removed member's too) when no user is named", async () => {
        const json = `[{ id: ['asset-id'] }]`;
        const ids = [authStub.admin.user.id, 'member-id', 'removed-id'];
        mocks.asset.getTimeBucket.mockResolvedValue({ assets: json });
        mocks.family.getFamilyUploaderIds.mockResolvedValue(ids);

        await expect(sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket' })).resolves.toEqual(json);
        expect(mocks.asset.getTimeBucket).toHaveBeenCalledWith(
          'bucket',
          { timeBucket: 'bucket', userIds: ids },
          authStub.admin,
        );
      });

      it('should cover the same family for favorites', async () => {
        const ids = [authStub.admin.user.id, 'member-id'];
        mocks.asset.getTimeBucket.mockResolvedValue({ assets: '[]' });
        mocks.family.getFamilyUploaderIds.mockResolvedValue(ids);

        for (const dto of [{ isFavorite: true }]) {
          await sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', ...dto });
          expect(mocks.asset.getTimeBucket).toHaveBeenLastCalledWith(
            'bucket',
            { timeBucket: 'bucket', userIds: ids, ...dto },
            authStub.admin,
          );
        }
      });

      it('should keep the Archive page to your own photos', async () => {
        mocks.asset.getTimeBucket.mockResolvedValue({ assets: '[]' });
        mocks.family.getFamilyUploaderIds.mockResolvedValue([authStub.admin.user.id, 'member-id']);

        await sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', visibility: AssetVisibility.Archive });
        expect(mocks.asset.getTimeBucket).toHaveBeenLastCalledWith(
          'bucket',
          { timeBucket: 'bucket', visibility: AssetVisibility.Archive, userIds: [authStub.admin.user.id] },
          authStub.admin,
        );
      });

      it('should keep Hidden photos to your own', async () => {
        mocks.asset.getTimeBucket.mockResolvedValue({ assets: '[]' });
        mocks.family.getFamilyUploaderIds.mockResolvedValue([authStub.admin.user.id, 'member-id']);

        await sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', visibility: AssetVisibility.Hidden });
        expect(mocks.asset.getTimeBucket).toHaveBeenLastCalledWith(
          'bucket',
          { timeBucket: 'bucket', visibility: AssetVisibility.Hidden, userIds: [authStub.admin.user.id] },
          authStub.admin,
        );
      });

      it("should refuse another member's Archive or Hidden list", async () => {
        mocks.access.family.checkTimelineReadAccess.mockResolvedValue(new Set(['member-id']));
        for (const visibility of [AssetVisibility.Archive, AssetVisibility.Hidden]) {
          await expect(
            sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', userId: 'member-id', visibility }),
          ).rejects.toThrow('only be requested for yourself');
        }
      });

      it('should keep Locked and trashed photos to your own', async () => {
        mocks.asset.getTimeBucket.mockResolvedValue({ assets: '[]' });
        mocks.family.getFamilyUploaderIds.mockResolvedValue([authStub.admin.user.id, 'member-id']);

        await sut.getTimeBucket(authStub.admin, { timeBucket: 'bucket', isTrashed: true });
        expect(mocks.asset.getTimeBucket).toHaveBeenLastCalledWith(
          'bucket',
          { timeBucket: 'bucket', isTrashed: true, userIds: [authStub.admin.user.id] },
          authStub.admin,
        );

        await sut.getTimeBucket(authStub.adminWithElevatedPermission, {
          timeBucket: 'bucket',
          visibility: AssetVisibility.Locked,
        });
        expect(mocks.asset.getTimeBucket).toHaveBeenLastCalledWith(
          'bucket',
          {
            timeBucket: 'bucket',
            visibility: AssetVisibility.Locked,
            userIds: [authStub.adminWithElevatedPermission.user.id],
          },
          authStub.adminWithElevatedPermission,
        );
      });
    });
  });
});
