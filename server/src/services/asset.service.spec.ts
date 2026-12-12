import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DateTime } from 'luxon';
import { AssetJobName, AssetStatsResponseDto } from 'src/dtos/asset.dto.js';
import { AssetEditAction } from 'src/dtos/editing.dto.js';
import {
  AssetFileType,
  AssetMetadataKey,
  AssetStatus,
  AssetType,
  AssetVisibility,
  JobName,
  JobStatus,
} from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { AssetStats } from 'src/repositories/asset.repository.js';
import { AssetService } from 'src/services/asset.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { UserFactory } from 'test/factories/user.factory.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { getForAsset, getForAssetDeletion } from 'test/mappers.js';
import { factory, newUuid } from 'test/small.factory.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

const stats: AssetStats = {
  [AssetType.Image]: 10,
  [AssetType.Video]: 23,
  [AssetType.Audio]: 0,
  [AssetType.Other]: 0,
};

const statResponse: AssetStatsResponseDto = {
  images: 10,
  videos: 23,
  total: 33,
};

describe(AssetService.name, () => {
  let sut: AssetService;
  let mocks: ServiceMocks;

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetService));
  });

  describe('getStatistics', () => {
    it('should get the statistics for a user, excluding archived assets', async () => {
      const auth = AuthFactory.create();
      mocks.asset.getStatistics.mockResolvedValue(stats);
      await expect(sut.getStatistics(auth, { visibility: AssetVisibility.Timeline })).resolves.toEqual(statResponse);
      expect(mocks.asset.getStatistics).toHaveBeenCalledWith([auth.user.id], auth.user.id, {
        visibility: AssetVisibility.Timeline,
      });
    });

    it('should get the statistics for a user for archived assets', async () => {
      const auth = AuthFactory.create();
      mocks.asset.getStatistics.mockResolvedValue(stats);
      await expect(sut.getStatistics(auth, { visibility: AssetVisibility.Archive })).resolves.toEqual(statResponse);
      expect(mocks.asset.getStatistics).toHaveBeenCalledWith([auth.user.id], auth.user.id, {
        visibility: AssetVisibility.Archive,
      });
    });

    describe('with the family on', () => {
      it("should count the family's photos, but only your own for Archive, Hidden, Locked and trash", async () => {
        const auth = AuthFactory.create();
        mocks.asset.getStatistics.mockResolvedValue(stats);
        mocks.family.getFamilyUploaderIds.mockResolvedValue(['member-id']);

        await sut.getStatistics(auth, { visibility: AssetVisibility.Timeline });
        expect(mocks.asset.getStatistics).toHaveBeenLastCalledWith([auth.user.id, 'member-id'], auth.user.id, {
          visibility: AssetVisibility.Timeline,
        });

        for (const dto of [
          { visibility: AssetVisibility.Archive },
          { visibility: AssetVisibility.Hidden },
          { isTrashed: true },
        ]) {
          await sut.getStatistics(auth, dto);
          expect(mocks.asset.getStatistics).toHaveBeenLastCalledWith([auth.user.id], auth.user.id, dto);
        }
      });
    });

    it('should get the statistics for a user for favorite assets', async () => {
      const auth = AuthFactory.create();
      mocks.asset.getStatistics.mockResolvedValue(stats);
      await expect(sut.getStatistics(auth, { isFavorite: true })).resolves.toEqual(statResponse);
      expect(mocks.asset.getStatistics).toHaveBeenCalledWith([auth.user.id], auth.user.id, { isFavorite: true });
    });

    it('should get the statistics for a user for all assets', async () => {
      const auth = AuthFactory.create();
      mocks.asset.getStatistics.mockResolvedValue(stats);
      await expect(sut.getStatistics(auth, {})).resolves.toEqual(statResponse);
      expect(mocks.asset.getStatistics).toHaveBeenCalledWith([auth.user.id], auth.user.id, {});
    });
  });

  describe('get', () => {
    it('should allow owner access', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));

      await sut.get(authStub.admin, asset.id);

      expect(mocks.access.asset.checkOwnerAccess).toHaveBeenCalledWith(
        authStub.admin.user.id,
        new Set([asset.id]),
        undefined,
      );
    });

    it('should allow shared link access', async () => {
      const asset = AssetFactory.from()
        .owner()
        .face({}, (face) => face.person())
        .build();
      mocks.access.asset.checkSharedLinkAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));

      const result = await sut.get(authStub.adminSharedLink, asset.id);

      expect(result).toMatchObject({ id: asset.id, hasMetadata: true, people: [], owner: undefined });
      expect(mocks.access.asset.checkSharedLinkAccess).toHaveBeenCalledWith(
        authStub.adminSharedLink.sharedLink?.id,
        new Set([asset.id]),
      );
    });

    it('should strip metadata for shared link if exif is disabled', async () => {
      const asset = AssetFactory.from().exif({ description: 'foo' }).build();
      mocks.access.asset.checkSharedLinkAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));

      const result = await sut.get(
        { ...authStub.adminSharedLink, sharedLink: { ...authStub.adminSharedLink.sharedLink!, showExif: false } },
        asset.id,
      );

      expect(result).toEqual(expect.objectContaining({ hasMetadata: false }));
      expect(result).not.toHaveProperty('exifInfo');
      expect(mocks.access.asset.checkSharedLinkAccess).toHaveBeenCalledWith(
        authStub.adminSharedLink.sharedLink?.id,
        new Set([asset.id]),
      );
    });

    it('should allow shared album access', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkAlbumAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));

      await sut.get(authStub.admin, asset.id);

      expect(mocks.access.asset.checkAlbumAccess).toHaveBeenCalledWith(authStub.admin.user.id, new Set([asset.id]));
    });

    it('should throw an error for no access', async () => {
      await expect(sut.get(authStub.admin, AssetFactory.create().id)).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.asset.getById).not.toHaveBeenCalled();
    });

    it('should throw an error for an invalid shared link', async () => {
      await expect(sut.get(authStub.adminSharedLink, AssetFactory.create().id)).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.access.asset.checkOwnerAccess).not.toHaveBeenCalled();
      expect(mocks.asset.getById).not.toHaveBeenCalled();
    });

    it('should throw an error if the asset could not be found', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));

      await expect(sut.get(authStub.admin, asset.id)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('update', () => {
    it('should require asset write access for the id', async () => {
      await expect(
        sut.update(authStub.admin, 'asset-1', { visibility: AssetVisibility.Timeline }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.asset.update).not.toHaveBeenCalled();
    });

    it('should update the asset', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.asset.update.mockResolvedValue(getForAsset(asset));

      await sut.update(authStub.admin, asset.id, { visibility: AssetVisibility.Archive });

      expect(mocks.asset.update).toHaveBeenCalledWith({ id: asset.id, visibility: AssetVisibility.Archive });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith(
        'on_asset_update',
        authStub.admin.user.id,
        expect.objectContaining({ id: asset.id }),
      );
    });

    it('should not echo the id of a motion file its readers can not read', async () => {
      const asset = AssetFactory.create({ livePhotoVideoId: 'motion-1' });
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.asset.update.mockResolvedValue(getForAsset(asset));
      mocks.family.getFavoriteAssetIds.mockResolvedValue(new Set());
      // the motion file is trashed, and uploaded by someone else
      mocks.family.getUnreadableMotionFiles.mockResolvedValue(new Map([['motion-1', 'someone-else']]));

      await sut.update(authStub.admin, asset.id, { visibility: AssetVisibility.Archive });

      expect(mocks.websocket.clientSend).toHaveBeenCalledWith(
        'on_asset_update',
        authStub.admin.user.id,
        expect.objectContaining({ id: asset.id, livePhotoVideoId: null }),
      );
    });

    describe('family history', () => {
      const familyId = 'family-1';
      beforeEach(() => {
        mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: 'cg', role: FamilyRole.Member });
        mocks.family.clearPrivateCovers.mockResolvedValue([]);
        mocks.family.getPeopleWithoutCover.mockResolvedValue([]);
      });

      it('should record an edit only after it went through', async () => {
        const asset = AssetFactory.create();
        mocks.access.family.checkAssetEditAccess.mockResolvedValue(new Set([asset.id]));
        mocks.family.getFamilyAssetIds.mockResolvedValue(new Set([asset.id]));
        mocks.family.getAssetSnapshots.mockResolvedValue([{ id: asset.id, description: 'old' }] as never);
        mocks.asset.getById.mockResolvedValue(getForAsset(asset));
        mocks.asset.update.mockResolvedValue(undefined as never);

        await expect(sut.update(authStub.admin, asset.id, { description: 'new' })).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(mocks.family.addHistoryMany).not.toHaveBeenCalled();
      });

      it('should record the edit once it succeeded', async () => {
        const asset = AssetFactory.create();
        mocks.access.family.checkAssetEditAccess.mockResolvedValue(new Set([asset.id]));
        mocks.access.family.checkAssetReadAccess.mockResolvedValue(new Set([asset.id]));
        mocks.family.getFamilyAssetIds.mockResolvedValue(new Set([asset.id]));
        mocks.family.getAssetSnapshots.mockResolvedValue([{ id: asset.id, description: 'old' }] as never);
        mocks.asset.getById.mockResolvedValue(getForAsset(asset));
        mocks.asset.update.mockResolvedValue(getForAsset(asset));

        await sut.update(authStub.admin, asset.id, { description: 'new' });

        expect(mocks.family.addHistoryMany).toHaveBeenCalledWith([
          expect.objectContaining({
            entityId: asset.id,
            before: { description: 'old' },
            after: { description: 'new' },
          }),
        ]);
      });

      it('should leave a locked photo out of the history', async () => {
        const asset = AssetFactory.create();
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
        mocks.family.getFamilyAssetIds.mockResolvedValue(new Set());
        mocks.asset.getById.mockResolvedValue(getForAsset(asset));
        mocks.asset.update.mockResolvedValue(getForAsset(asset));

        await sut.update(authStub.admin, asset.id, { description: 'secret' });

        expect(mocks.family.getAssetSnapshots).not.toHaveBeenCalled();
        expect(mocks.family.addHistoryMany).not.toHaveBeenCalled();
      });

      it('should record only the family photos of a bulk edit', async () => {
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['a1', 'a2']));
        mocks.family.getFamilyAssetIds.mockResolvedValue(new Set(['a1']));
        mocks.family.getAssetSnapshots.mockResolvedValue([
          { id: 'a1', description: 'x' },
          { id: 'a2', description: 'private' },
        ] as never);
        mocks.asset.getByIds.mockResolvedValue([]);

        await sut.updateAll(authStub.admin, { ids: ['a1', 'a2'], description: 'new' });

        const entries = mocks.family.addHistoryMany.mock.calls[0][0];
        expect(entries.map(({ entityId }) => entityId)).toEqual(['a1']);
      });

      it('should not record a photo that the edit hides', async () => {
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['a1']));
        mocks.family.getFamilyAssetIds.mockResolvedValue(new Set(['a1']));
        mocks.asset.getByIds.mockResolvedValue([]);

        await sut.updateAll(authStub.admin, { ids: ['a1'], visibility: AssetVisibility.Hidden, description: 'x' });

        expect(mocks.family.addHistoryMany).not.toHaveBeenCalled();
      });

      it('should forget covers cut from a photo that went Hidden', async () => {
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['a1']));
        mocks.asset.getByIds.mockResolvedValue([]);
        mocks.family.clearPrivateCovers.mockResolvedValue([]);
        mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

        await sut.updateAll(authStub.admin, { ids: ['a1'], visibility: AssetVisibility.Hidden });

        expect(mocks.family.clearPrivateCovers).toHaveBeenCalledWith(familyId, undefined);
      });

      it('should refuse the Locked folder for a family member', async () => {
        const asset = AssetFactory.create();
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));

        await expect(
          sut.update(authStub.admin, asset.id, { visibility: AssetVisibility.Locked }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          sut.updateAll(authStub.admin, { ids: [asset.id], visibility: AssetVisibility.Locked }),
        ).rejects.toThrow("Locked Folder isn't available in a family");

        expect(mocks.asset.update).not.toHaveBeenCalled();
        expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      });

      it('should still allow the Locked folder for a user outside a family', async () => {
        mocks.family.getMembership.mockResolvedValue(undefined);
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['a1']));
        mocks.asset.getByIds.mockResolvedValue([]);

        await sut.updateAll(authStub.admin, { ids: ['a1'], visibility: AssetVisibility.Locked });

        expect(mocks.asset.updateAll).toHaveBeenCalledWith(['a1'], { visibility: AssetVisibility.Locked });
      });

      it('should refuse a viewer, even on a photo they own', async () => {
        const asset = AssetFactory.create();
        mocks.access.family.isViewer.mockResolvedValue(true);
        mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));

        await expect(sut.update(authStub.admin, asset.id, { description: 'new' })).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        await expect(sut.deleteAll(authStub.admin, { ids: [asset.id], force: true })).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        expect(mocks.asset.update).not.toHaveBeenCalled();
        expect(mocks.asset.updateAll).not.toHaveBeenCalled();
      });
    });

    it('should update the exif description', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.asset.update.mockResolvedValue(getForAsset(asset));

      await sut.update(authStub.admin, asset.id, { description: 'Test description' });

      expect(mocks.asset.upsertExif).toHaveBeenCalledWith(
        expect.objectContaining({
          exif: { assetId: asset.id, description: 'Test description', lockedProperties: ['description'] },
          lockedPropertiesBehavior: 'append',
        }),
      );
    });

    it('should update the exif rating', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(asset));
      mocks.asset.update.mockResolvedValueOnce(getForAsset(asset));

      await sut.update(authStub.admin, asset.id, { rating: 3 });

      expect(mocks.asset.upsertExif).toHaveBeenCalledWith(
        expect.objectContaining({
          exif: {
            assetId: asset.id,
            rating: 3,
            lockedProperties: ['rating'],
          },
          lockedPropertiesBehavior: 'append',
        }),
      );

      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.SidecarWrite, data: { id: asset.id } });
    });

    it('should fail linking a live video if the motion part could not be found', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));

      await expect(
        sut.update(auth, asset.id, {
          livePhotoVideoId: 'unknown',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.asset.update).not.toHaveBeenCalledWith({
        id: asset.id,
        livePhotoVideoId: 'unknown',
      });
      expect(mocks.asset.update).not.toHaveBeenCalledWith({
        id: 'unknown',
        visibility: AssetVisibility.Timeline,
      });
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetShow', {
        assetId: 'unknown',
        userId: auth.user.id,
      });
    });

    it('should fail linking a live video if the motion part is not a video', async () => {
      const auth = AuthFactory.create();
      const motionAsset = AssetFactory.from().owner(auth.user).build();
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess
        .mockResolvedValueOnce(new Set([asset.id]))
        .mockResolvedValueOnce(new Set([motionAsset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));

      await expect(
        sut.update(authStub.admin, asset.id, {
          livePhotoVideoId: motionAsset.id,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.asset.update).not.toHaveBeenCalledWith({
        id: asset.id,
        livePhotoVideoId: motionAsset.id,
      });
      expect(mocks.asset.update).not.toHaveBeenCalledWith({
        id: motionAsset.id,
        visibility: AssetVisibility.Timeline,
      });
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetShow', {
        assetId: motionAsset.id,
        userId: auth.user.id,
      });
    });

    it('should fail linking a live video if the motion part has a different owner', async () => {
      const auth = AuthFactory.create();
      const motionAsset = AssetFactory.create({ type: AssetType.Video });
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValue(getForAsset(motionAsset));

      await expect(
        sut.update(auth, asset.id, {
          livePhotoVideoId: motionAsset.id,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.asset.update).not.toHaveBeenCalledWith({
        id: asset.id,
        livePhotoVideoId: motionAsset.id,
      });
      expect(mocks.asset.update).not.toHaveBeenCalledWith({
        id: motionAsset.id,
        visibility: AssetVisibility.Timeline,
      });
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetShow', {
        assetId: motionAsset.id,
        userId: auth.user.id,
      });
    });

    it('should link a live video', async () => {
      const motionAsset = AssetFactory.create({ type: AssetType.Video, visibility: AssetVisibility.Timeline });
      const stillAsset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess
        .mockResolvedValueOnce(new Set([stillAsset.id]))
        // family fork: the owner-only check on livePhotoVideoId asks about the still photo too
        .mockResolvedValueOnce(new Set([stillAsset.id]))
        .mockResolvedValueOnce(new Set([motionAsset.id]))
        .mockResolvedValue(new Set([stillAsset.id]));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(motionAsset));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(stillAsset));
      mocks.asset.getById.mockResolvedValue(getForAsset(stillAsset));
      mocks.asset.updateWithMotion.mockResolvedValue({
        asset: getForAsset(stillAsset),
        hidden: true,
        orphan: undefined,
      } as never);
      const auth = AuthFactory.from(motionAsset.owner).build();

      await sut.update(auth, stillAsset.id, { livePhotoVideoId: motionAsset.id });

      // the video is hidden and the still linked in one step, under the video's row lock
      expect(mocks.asset.updateWithMotion).toHaveBeenCalledWith(
        { id: stillAsset.id, livePhotoVideoId: motionAsset.id },
        expect.objectContaining({ motionId: motionAsset.id }),
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetHide', { assetId: motionAsset.id, userId: auth.user.id });
    });

    it('should throw an error if asset could not be found after update', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      await expect(sut.update(AuthFactory.create(), 'asset-1', { isFavorite: true })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it.each([
      { why: 'belongs to another member', ownedByOther: true, stillsLeft: 0 },
      { why: 'is still the motion part of another still', ownedByOther: false, stillsLeft: 1 },
    ])('should leave a live video alone that $why when unlinking', async ({ ownedByOther, stillsLeft }) => {
      const auth = AuthFactory.create();
      const motionAsset = AssetFactory.from({ type: AssetType.Video, visibility: AssetVisibility.Hidden })
        .owner(ownedByOther ? UserFactory.create() : auth.user)
        .build();
      const asset = AssetFactory.create({ livePhotoVideoId: motionAsset.id });
      const unlinkedAsset = AssetFactory.from().owner(auth.user).build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(asset));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(motionAsset));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(unlinkedAsset));
      // the repository decides under the video's lock: still linked, or another member's, so it stays as it is
      mocks.asset.updateWithMotion.mockResolvedValueOnce({
        asset: getForAsset(unlinkedAsset),
        hidden: false,
        orphan: ownedByOther
          ? { fate: 'trashed', ownerId: motionAsset.ownerId }
          : { fate: stillsLeft === 0 ? 'shown' : 'keep' },
      } as never);

      await sut.update(auth, asset.id, { livePhotoVideoId: null });

      expect(mocks.asset.update).not.toHaveBeenCalledWith(expect.objectContaining({ id: motionAsset.id }));
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetShow', expect.anything());
    });

    it('should unlink a live video', async () => {
      const auth = AuthFactory.create();
      const motionAsset = AssetFactory.from({ type: AssetType.Video, visibility: AssetVisibility.Hidden })
        .owner(auth.user)
        .build();
      const asset = AssetFactory.create({ livePhotoVideoId: motionAsset.id });
      const unlinkedAsset = AssetFactory.from().owner(auth.user).build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(asset));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(motionAsset));
      mocks.asset.getById.mockResolvedValueOnce(getForAsset(unlinkedAsset));
      mocks.asset.updateWithMotion.mockResolvedValueOnce({
        asset: getForAsset(unlinkedAsset),
        hidden: false,
        orphan: { fate: 'shown' },
      } as never);

      await sut.update(auth, asset.id, { livePhotoVideoId: null });

      expect(mocks.asset.updateWithMotion).toHaveBeenCalledWith(
        { id: asset.id, livePhotoVideoId: null },
        expect.objectContaining({ previousMotionId: motionAsset.id, stillOwnerId: asset.ownerId }),
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetShow', {
        assetId: motionAsset.id,
        userId: auth.user.id,
      });
    });

    it('should fail unlinking a live video if the asset could not be found', async () => {
      const asset = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.asset.getById.mockResolvedValueOnce(void 0);

      await expect(sut.update(authStub.admin, asset.id, { livePhotoVideoId: null })).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(mocks.asset.update).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalled();
    });
  });

  describe('updateAll', () => {
    it('should require asset write access for all ids', async () => {
      const auth = AuthFactory.create();
      await expect(sut.updateAll(auth, { ids: ['asset-1'] })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('should update all assets', async () => {
      const auth = AuthFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1', 'asset-2']));

      await sut.updateAll(auth, { ids: ['asset-1', 'asset-2'], visibility: AssetVisibility.Archive });

      expect(mocks.asset.updateAll).toHaveBeenCalledWith(['asset-1', 'asset-2'], {
        visibility: AssetVisibility.Archive,
      });
    });

    it('should emit a websocket event if a sidecar write is not necessary', async () => {
      const auth = AuthFactory.create();
      const asset1 = AssetFactory.from().owner(auth.user).build();
      const asset2 = AssetFactory.from().owner(auth.user).build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset1.id, asset2.id]));
      mocks.asset.getByIds.mockResolvedValue([asset1, asset2]);

      await sut.updateAll(auth, { ids: [asset1.id, asset2.id], visibility: AssetVisibility.Archive });

      expect(mocks.asset.updateAll).toHaveBeenCalledWith([asset1.id, asset2.id], {
        visibility: AssetVisibility.Archive,
      });
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.websocket.clientSend).toHaveBeenCalledTimes(2);
    });

    it('should not update Assets table if no relevant fields are provided', async () => {
      const auth = AuthFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.updateAll(auth, {
        ids: ['asset-1'],
        latitude: 0,
        longitude: 0,
        isFavorite: undefined,
        duplicateId: undefined,
        rating: undefined,
      });
      expect(mocks.asset.updateAll).not.toHaveBeenCalled();
    });

    it('should update Assets table if visibility field is provided', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.updateAll(authStub.admin, {
        ids: ['asset-1'],
        latitude: 0,
        longitude: 0,
        visibility: AssetVisibility.Archive,
        isFavorite: false,
        duplicateId: undefined,
        rating: undefined,
      });
      expect(mocks.asset.updateAll).toHaveBeenCalled();
      expect(mocks.asset.updateAllExif).toHaveBeenCalledWith(['asset-1'], { latitude: 0, longitude: 0 });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SidecarWrite, data: { id: 'asset-1' } }]);
    });

    it('should update exif table if latitude field is provided', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      const dateTimeOriginal = new Date().toISOString();
      await sut.updateAll(authStub.admin, {
        ids: ['asset-1'],
        latitude: 30,
        longitude: 50,
        dateTimeOriginal,
        isFavorite: false,
        duplicateId: undefined,
        rating: undefined,
      });
      expect(mocks.asset.updateAllExif).toHaveBeenCalledWith(['asset-1'], {
        dateTimeOriginal,
        latitude: 30,
        longitude: 50,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SidecarWrite, data: { id: 'asset-1' } }]);
    });

    it('should update Assets table if duplicateId is provided as null', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.updateAll(authStub.admin, {
        ids: ['asset-1'],
        latitude: 0,
        longitude: 0,
        isFavorite: undefined,
        duplicateId: null,
        rating: undefined,
      });
      expect(mocks.asset.updateAll).toHaveBeenCalled();
    });

    it('should update exif table if dateTimeRelative and timeZone field is provided', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));
      const dateTimeRelative = 35;
      const timeZone = 'UTC+2';
      mocks.asset.updateDateTimeOriginal.mockResolvedValue([
        { assetId: 'asset-1', dateTimeOriginal: new Date('2020-02-25T04:41:00'), timeZone },
      ]);
      await sut.updateAll(authStub.admin, {
        ids: ['asset-1'],
        dateTimeRelative,
        timeZone,
      });
      expect(mocks.asset.updateDateTimeOriginal).toHaveBeenCalledWith(['asset-1'], dateTimeRelative, timeZone);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.SidecarWrite, data: { id: 'asset-1' } }]);
    });
  });

  describe('copy', () => {
    // eslint-disable-next-line unicorn/consistent-function-scoping
    const copyFavorite = async (rawFlag: boolean, marked: boolean) => {
      const source = AssetFactory.create({ isFavorite: rawFlag });
      const target = AssetFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([source.id, target.id]));
      mocks.asset.getForCopy.mockResolvedValueOnce({ id: source.id, stackId: null, files: [] } as never);
      mocks.asset.getForCopy.mockResolvedValueOnce({ id: target.id, stackId: null, files: [] } as never);
      mocks.family.getFavoriteAssetIds.mockResolvedValue(new Set(marked ? [source.id] : []));
      await sut.copy(authStub.admin, {
        sourceId: source.id,
        targetId: target.id,
        albums: false,
        sidecar: false,
        sharedLinks: false,
        stack: false,
        favorite: true,
      });
      return { source, target };
    };

    it("copies the caller's bookmark to the target in a family, not the shared flag", async () => {
      const { target } = await copyFavorite(false, true);

      expect(mocks.family.setFavorites).toHaveBeenCalledWith(authStub.admin.user.id, [target.id], true);
      expect(mocks.asset.update).not.toHaveBeenCalled();
    });

    it('does not copy a stale flag on the source in a family', async () => {
      const { target } = await copyFavorite(true, false);

      expect(mocks.family.setFavorites).toHaveBeenCalledWith(authStub.admin.user.id, [target.id], false);
      expect(mocks.asset.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteAll', () => {
    it('should require asset delete access for all ids', async () => {
      await expect(
        sut.deleteAll(authStub.user1, {
          ids: ['asset-1'],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('should force delete a batch of assets', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset1', 'asset2']));

      await sut.deleteAll(authStub.user1, { ids: ['asset1', 'asset2'], force: true });

      expect(mocks.event.emit).toHaveBeenCalledWith('AssetDeleteAll', {
        assetIds: ['asset1', 'asset2'],
        userId: 'user-id',
      });
    });

    it("should send a force delete of someone else's photo to the owner's trash", async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValueOnce(new Set(['asset1']));
      mocks.access.family.checkAssetTrashAccess.mockResolvedValue(new Set(['asset2']));
      mocks.access.asset.checkOwnerAccess.mockResolvedValueOnce(new Set(['asset1']));

      await sut.deleteAll(authStub.user1, { ids: ['asset1', 'asset2'], force: true });

      expect(mocks.asset.updateAll).toHaveBeenCalledWith(['asset1'], {
        deletedAt: expect.any(Date),
        status: AssetStatus.Deleted,
      });
      expect(mocks.asset.updateAll).toHaveBeenCalledWith(['asset2'], {
        deletedAt: expect.any(Date),
        status: AssetStatus.Trashed,
      });
    });

    it('should let a family admin move another member photo to the owner trash', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.access.family.checkAssetTrashAccess.mockResolvedValue(new Set(['asset2']));

      await sut.deleteAll(authStub.user1, { ids: ['asset2'], force: false });

      expect(mocks.asset.updateAll).toHaveBeenCalledWith(['asset2'], {
        deletedAt: expect.any(Date),
        status: AssetStatus.Trashed,
      });
    });

    it('should soft delete a batch of assets', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset1', 'asset2']));

      await sut.deleteAll(authStub.user1, { ids: ['asset1', 'asset2'], force: false });

      expect(mocks.asset.updateAll).toHaveBeenCalledWith(['asset1', 'asset2'], {
        deletedAt: expect.any(Date),
        status: AssetStatus.Trashed,
      });
      expect(mocks.job.queue.mock.calls).toEqual([]);
    });
  });

  describe('handleAssetDeletionCheck', () => {
    beforeAll(() => {
      vi.useFakeTimers();
    });

    afterAll(() => {
      vi.useRealTimers();
    });

    it('should immediately queue assets for deletion if trash is disabled', async () => {
      const asset = AssetFactory.create();

      mocks.assetJob.streamForDeletedJob.mockReturnValue(makeStream([asset]));
      mocks.systemMetadata.get.mockResolvedValue({ trash: { enabled: false } });

      await expect(sut.handleAssetDeletionCheck()).resolves.toBe(JobStatus.Success);

      expect(mocks.assetJob.streamForDeletedJob).toHaveBeenCalledWith(new Date());
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.AssetDelete, data: { id: asset.id, deleteOnDisk: true } },
      ]);
    });

    it('should queue metadata extraction for recent photos that never had it, whatever the nightly settings are', async () => {
      mocks.assetJob.streamForDeletedJob.mockReturnValue(makeStream([]));
      mocks.systemMetadata.get.mockResolvedValue({
        trash: { enabled: true, days: 7 },
        nightlyTasks: { missingThumbnails: false },
      });
      mocks.asset.getRecentWithoutMetadata.mockResolvedValue(['a', 'b']);

      await sut.handleAssetDeletionCheck();

      // only the last week is looked at, so a file that keeps failing is not retried for ever
      expect(mocks.asset.getRecentWithoutMetadata).toHaveBeenCalledWith(
        new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
        1000,
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.AssetExtractMetadata, data: { id: 'a', source: 'upload' } },
        { name: JobName.AssetExtractMetadata, data: { id: 'b', source: 'upload' } },
      ]);
    });

    it('should retry files of deleted photos that are still on disk', async () => {
      mocks.assetJob.streamForDeletedJob.mockReturnValue(makeStream([]));
      mocks.systemMetadata.get.mockResolvedValue({ trash: { enabled: true, days: 7 } });
      mocks.asset.getPendingFileDeletions.mockResolvedValue(['/data/a.jpg', '/data/b.mov']);

      await expect(sut.handleAssetDeletionCheck()).resolves.toBe(JobStatus.Success);

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.FileDelete,
        data: { files: ['/data/a.jpg', '/data/b.mov'] },
      });
    });

    it('should queue assets for deletion after trash duration', async () => {
      const asset = AssetFactory.create();

      mocks.assetJob.streamForDeletedJob.mockReturnValue(makeStream([asset]));
      mocks.systemMetadata.get.mockResolvedValue({ trash: { enabled: true, days: 7 } });

      await expect(sut.handleAssetDeletionCheck()).resolves.toBe(JobStatus.Success);

      expect(mocks.assetJob.streamForDeletedJob).toHaveBeenCalledWith(DateTime.now().minus({ days: 7 }).toJSDate());
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.AssetDelete, data: { id: asset.id, deleteOnDisk: true } },
      ]);
    });
  });

  describe('handleAssetDeletion', () => {
    it('should clean up files', async () => {
      const asset = AssetFactory.from()
        .file({ type: AssetFileType.Thumbnail })
        .file({ type: AssetFileType.Preview })
        .file({ type: AssetFileType.FullSize })
        .file({ type: AssetFileType.Preview, isEdited: true })
        .file({ type: AssetFileType.Thumbnail, isEdited: true })
        .build();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.job.queue.mock.calls).toEqual([
        [
          {
            name: JobName.FileDelete,
            data: {
              files: [...asset.files.map(({ path }) => path), asset.originalPath],
            },
          },
        ],
      ]);
      // the files are recorded with the row delete, in one transaction, before any job is queued
      expect(mocks.asset.remove).toHaveBeenCalledWith(getForAssetDeletion(asset), {
        files: [...asset.files.map(({ path }) => path), asset.originalPath],
        onlyIfUnreferenced: false,
        refund: { userId: asset.ownerId, bytes: 0 },
      });
    });

    it('should skip a motion video that a still linked to between the check and the delete', async () => {
      const asset = AssetFactory.create();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));
      mocks.asset.remove.mockResolvedValue({ removed: false });

      await expect(sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true, motionCascade: true })).resolves.toBe(
        JobStatus.Skipped,
      );

      expect(mocks.asset.remove).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ onlyIfUnreferenced: true }),
      );
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.event.emit).not.toHaveBeenCalledWith('AssetDelete', expect.anything());
    });

    it('should delete the entire stack if deleted asset was the primary asset and the stack would only contain one asset afterwards', async () => {
      const asset = AssetFactory.from()
        .stack({}, (builder) => builder.asset())
        .build();
      mocks.stack.delete.mockResolvedValue();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.stack.delete).toHaveBeenCalledWith(asset.stackId);
    });

    it('should delete the stack when a non-primary asset is deleted and only the primary would remain', async () => {
      const asset = AssetFactory.from().build();
      const deletionAsset = {
        ...getForAssetDeletion(asset),
        stack: { id: newUuid(), primaryAssetId: newUuid(), assets: [{ id: asset.id }] },
      };
      mocks.stack.delete.mockResolvedValue();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(deletionAsset);

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.stack.delete).toHaveBeenCalledWith(deletionAsset.stack.id);
    });

    it('should keep the stack when a non-primary asset is deleted and the primary plus another asset remain', async () => {
      const asset = AssetFactory.from().build();
      const deletionAsset = {
        ...getForAssetDeletion(asset),
        stack: { id: newUuid(), primaryAssetId: newUuid(), assets: [{ id: asset.id }, { id: newUuid() }] },
      };
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(deletionAsset);

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.stack.delete).not.toHaveBeenCalled();
      expect(mocks.stack.update).not.toHaveBeenCalled();
    });

    it('should keep another member’s motion video when its still goes, and move it to its owner’s trash', async () => {
      const motionAsset = AssetFactory.from({ type: AssetType.Video, visibility: AssetVisibility.Hidden }).build();
      const asset = AssetFactory.from({ livePhotoVideoId: motionAsset.id }).build();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));
      mocks.asset.remove.mockResolvedValue({
        removed: true,
        motion: { fate: 'trashed', ownerId: motionAsset.ownerId },
      });

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.AssetDelete }));
      expect(mocks.asset.remove).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ releaseMotion: { motionId: motionAsset.id, stillOwnerId: asset.ownerId } }),
      );
      expect(mocks.event.emit).toHaveBeenCalledWith('AssetTrashAll', {
        assetIds: [motionAsset.id],
        userId: motionAsset.ownerId,
      });
    });

    it('should skip a queued motion cleanup when a still points at the video again', async () => {
      mocks.asset.getLivePhotoCount.mockResolvedValue(1);

      await expect(sut.handleAssetDeletion({ id: 'video', deleteOnDisk: true, motionCascade: true })).resolves.toBe(
        JobStatus.Skipped,
      );
      expect(mocks.assetJob.getForAssetDeletion).not.toHaveBeenCalled();
    });

    it.each([
      { isOffline: false, deleteOnDisk: true },
      { isOffline: true, deleteOnDisk: false },
    ])('should delete a live photo (isOffline: $isOffline)', async ({ isOffline, deleteOnDisk }) => {
      const motionAsset = AssetFactory.from({ type: AssetType.Video, visibility: AssetVisibility.Hidden }).build();
      const asset = AssetFactory.from({ livePhotoVideoId: motionAsset.id, isOffline, ownerId: motionAsset.ownerId })
        .file({ type: AssetFileType.Sidecar })
        .build();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));
      mocks.asset.remove.mockResolvedValue({ removed: true, motion: { fate: 'cascade' } });

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.job.queue.mock.calls).toEqual([
        [{ name: JobName.AssetDelete, data: { id: motionAsset.id, deleteOnDisk, motionCascade: true } }],
        [{ name: JobName.FileDelete, data: { files: deleteOnDisk ? [asset.files[0].path, asset.originalPath] : [] } }],
      ]);
    });

    it('should not delete a live motion part if it is being used by another asset', async () => {
      const asset = AssetFactory.create({ livePhotoVideoId: newUuid() });
      mocks.asset.remove.mockResolvedValue({ removed: true, motion: { fate: 'keep' } });
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));

      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });

      expect(mocks.job.queue.mock.calls).toEqual([
        [{ name: JobName.FileDelete, data: { files: [`/data/library/IMG_${asset.id}.jpg`] } }],
      ]);
    });

    it('should update usage', async () => {
      const asset = AssetFactory.from().exif({ fileSizeInByte: 5000 }).build();
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(getForAssetDeletion(asset));
      await sut.handleAssetDeletion({ id: asset.id, deleteOnDisk: true });
      expect(mocks.asset.remove).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ refund: { userId: asset.ownerId, bytes: 5000 } }),
      );
    });

    it('should fail if asset could not be found', async () => {
      mocks.assetJob.getForAssetDeletion.mockResolvedValue(void 0);
      await expect(sut.handleAssetDeletion({ id: AssetFactory.create().id, deleteOnDisk: true })).resolves.toBe(
        JobStatus.Failed,
      );
    });
  });

  describe('getOcr', () => {
    it('should require asset read permission', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());

      await expect(sut.getOcr(authStub.admin, 'asset-1')).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.ocr.getByAssetId).not.toHaveBeenCalled();
    });

    it('should return OCR data for an asset', async () => {
      const ocr1 = factory.assetOcr({ text: 'Hello World' });
      const ocr2 = factory.assetOcr({ text: 'Test Image' });
      const asset = AssetFactory.from().exif().build();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.ocr.getByAssetId.mockResolvedValue([ocr1, ocr2]);
      mocks.asset.getForOcr.mockResolvedValue({ edits: [], ...asset.exifInfo });

      await expect(sut.getOcr(authStub.admin, asset.id)).resolves.toEqual([ocr1, ocr2]);

      expect(mocks.access.asset.checkOwnerAccess).toHaveBeenCalledWith(
        authStub.admin.user.id,
        new Set([asset.id]),
        undefined,
      );
      expect(mocks.ocr.getByAssetId).toHaveBeenCalledWith(asset.id);
    });

    it('should return empty array when no OCR data exists', async () => {
      const asset = AssetFactory.from().exif().build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.ocr.getByAssetId.mockResolvedValue([]);
      mocks.asset.getForOcr.mockResolvedValue({ edits: [], ...asset.exifInfo });
      await expect(sut.getOcr(authStub.admin, asset.id)).resolves.toEqual([]);

      expect(mocks.ocr.getByAssetId).toHaveBeenCalledWith(asset.id);
    });
  });

  describe('run', () => {
    it('should run the refresh faces job', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.run(authStub.admin, { assetIds: ['asset-1'], name: AssetJobName.REFRESH_FACES });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.AssetDetectFaces, data: { id: 'asset-1' } }]);
    });

    it('should run the refresh metadata job', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.run(authStub.admin, { assetIds: ['asset-1'], name: AssetJobName.REFRESH_METADATA });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.AssetExtractMetadata, data: { id: 'asset-1' } },
      ]);
    });

    it('should run the refresh thumbnails job', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.run(authStub.admin, { assetIds: ['asset-1'], name: AssetJobName.REGENERATE_THUMBNAIL });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
      ]);
    });

    it('should run the transcode video', async () => {
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-1']));

      await sut.run(authStub.admin, { assetIds: ['asset-1'], name: AssetJobName.TRANSCODE_VIDEO });

      expect(mocks.job.queueAll).toHaveBeenCalledWith([{ name: JobName.AssetEncodeVideo, data: { id: 'asset-1' } }]);
    });
  });

  describe('upsertMetadata', () => {
    it('should throw a bad request exception if duplicate keys are sent', async () => {
      const asset = AssetFactory.create();
      const items = [
        { key: AssetMetadataKey.MobileApp, value: { iCloudId: 'id1' } },
        { key: AssetMetadataKey.MobileApp, value: { iCloudId: 'id1' } },
      ];

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));

      await expect(sut.upsertMetadata(authStub.admin, asset.id, { items })).rejects.toThrow(
        'Duplicate items are not allowed:',
      );

      expect(mocks.asset.upsertBulkMetadata).not.toHaveBeenCalled();
    });
  });

  describe('upsertBulkMetadata', () => {
    it('should throw a bad request exception if duplicate keys are sent', async () => {
      const asset = AssetFactory.create();
      const items = [
        { assetId: asset.id, key: AssetMetadataKey.MobileApp, value: { iCloudId: 'id1' } },
        { assetId: asset.id, key: AssetMetadataKey.MobileApp, value: { iCloudId: 'id1' } },
      ];

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));

      await expect(sut.upsertBulkMetadata(authStub.admin, { items })).rejects.toThrow(
        'Duplicate items are not allowed:',
      );

      expect(mocks.asset.upsertBulkMetadata).not.toHaveBeenCalled();
    });
  });

  describe('editAsset', () => {
    it('should enforce crop first', async () => {
      await expect(
        sut.editAsset(authStub.admin, 'asset-1', {
          edits: [
            {
              action: AssetEditAction.Rotate,
              parameters: { angle: 90 },
            },
            {
              action: AssetEditAction.Crop,
              parameters: { x: 0, y: 0, width: 100, height: 100 },
            },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(mocks.assetEdit.replaceAll).not.toHaveBeenCalled();
    });
  });
});
