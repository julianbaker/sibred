import { BadRequestException, Injectable } from '@nestjs/common';
import { isUndefined, omitBy } from 'lodash-es';
import { DateTime, Duration } from 'luxon';
import type { AssetFile } from 'src/database.js';
import { OnJob } from 'src/decorators.js';
import { AssetResponseDto, SanitizedAssetResponseDto, mapAsset } from 'src/dtos/asset-response.dto.js';
import {
  AssetBulkDeleteDto,
  AssetBulkUpdateDto,
  AssetCopyDto,
  AssetJobName,
  AssetJobsDto,
  AssetMetadataBulkDeleteDto,
  AssetMetadataBulkResponseDto,
  AssetMetadataBulkUpsertDto,
  AssetMetadataResponseDto,
  AssetMetadataUpsertDto,
  AssetStatsDto,
  UpdateAssetDto,
  mapStats,
} from 'src/dtos/asset.dto.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  AssetEditAction,
  AssetEditsCreateDto,
  AssetEditsResponseDto,
  type AssetEditActionItem,
} from 'src/dtos/editing.dto.js';
import { AssetOcrResponseDto } from 'src/dtos/ocr.dto.js';
import {
  AssetFileType,
  AssetStatus,
  AssetType,
  AssetVisibility,
  JobName,
  JobStatus,
  Permission,
  QueueName,
} from 'src/enum.js';
import {
  familyApplyFavorites,
  familyMaskMotionIds,
  familyMaskStackSummaries,
  familySetFavorite,
} from 'src/family/family-favorites.js';
import { requireNotLocked } from 'src/family/family-membership.js';
import { familyBeforeAssetUpdate, familySplitAssetDelete } from 'src/family/family-owner-fields.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { getFamilyUploaderIds, isPersonalList } from 'src/family/family-scope.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobItem, JobOf } from 'src/types.js';
import { requireElevatedPermission } from 'src/utils/access.js';
import { getAssetFiles, getDimensions, isPanorama, onBeforeLink, onBeforeUnlink } from 'src/utils/asset.util.js';
import { updateLockedColumns } from 'src/utils/database.js';
import { extractTimeZone } from 'src/utils/date.js';
import { batched, findOrFail } from 'src/utils/misc.js';
import { transformOcrBoundingBox } from 'src/utils/transform.js';

@Injectable()
export class AssetService extends BaseService {
  async getStatistics(auth: AuthDto, dto: AssetStatsDto) {
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    // family fork: the family's photos; Locked and trashed ones are the uploader's alone
    const personal = isPersonalList(dto);
    const ownerIds = personal ? [auth.user.id] : await getFamilyUploaderIds(this.familyRepository, auth.user.id);
    const stats = await this.assetRepository.getStatistics(ownerIds, auth.user.id, dto);
    return mapStats(stats);
  }

  async get(auth: AuthDto, id: string): Promise<AssetResponseDto | SanitizedAssetResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });

    const asset = await this.assetRepository.getById(id, {
      exifInfo: true,
      owner: true,
      faces: { person: true, viewingUserId: auth.user.id },
      stack: { assets: true },
      edits: true,
      tags: true,
    });

    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    const dto = mapAsset(asset, { withStack: true, auth });
    // family fork: a motion file that can't be read is not named
    await familyMaskMotionIds({ family: this.familyRepository }, auth, dto);
    await familyMaskStackSummaries({ family: this.familyRepository }, auth, dto);
    return dto;
  }

  async update(auth: AuthDto, id: string, dto: UpdateAssetDto): Promise<AssetResponseDto> {
    // family fork: favorites are personal; saved apart from the photo, for any member (a viewer too)
    const familyDeps = { access: this.accessRepository, family: this.familyRepository };
    if (await familySetFavorite(familyDeps, auth, [id], dto.isFavorite)) {
      const { isFavorite: _, ...others } = dto;
      if (Object.values(others).every((value) => value === undefined)) {
        return this.get(auth, id) as Promise<AssetResponseDto>;
      }
      dto = others;
    }

    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id], familyGrant: true });
    await requireNotLocked(this.familyRepository, auth, dto.visibility);
    // family fork: personal fields stay with the owner; family edits are recorded in the history
    const recordFamilyHistory = await familyBeforeAssetUpdate(
      { access: this.accessRepository, family: this.familyRepository },
      auth,
      [id],
      dto,
    );

    const { description, dateTimeOriginal, latitude, longitude, rating, ...rest } = dto;
    const repos = { asset: this.assetRepository, event: this.eventRepository };

    let previousMotion: { id: string; ownerId: string } | null = null;
    let stillBefore: { ownerId: string; visibility: AssetVisibility } | undefined;
    if (rest.livePhotoVideoId) {
      await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [rest.livePhotoVideoId] });
      await onBeforeLink(repos, { livePhotoVideoId: rest.livePhotoVideoId });
    }
    if (rest.livePhotoVideoId !== undefined) {
      const current = await this.findOrFail(id);
      stillBefore = { ownerId: current.ownerId, visibility: current.visibility };
      // a video this photo leaves (unlinked, or replaced by another) is looked at below
      if (current.livePhotoVideoId && current.livePhotoVideoId !== rest.livePhotoVideoId) {
        previousMotion = await onBeforeUnlink(repos, { livePhotoVideoId: current.livePhotoVideoId });
      }
    }

    const wroteMetadata = await this.updateExif({ id, description, dateTimeOriginal, latitude, longitude, rating });

    // family fork: linking hides the new video, and the video this photo lets go of is decided on, in the same
    // transaction under both videos' row locks, so two photos letting go of one video at once, and a link racing
    // the last unlink, cannot miss each other. The photo owner's own video is shown again; another member's goes to
    // its owner's trash (it is theirs, and nothing links to it any more)
    let asset;
    if (stillBefore) {
      const changed = await this.assetRepository.updateWithMotion(
        { id, ...rest },
        {
          motionId: rest.livePhotoVideoId,
          previousMotionId: previousMotion?.id,
          stillOwnerId: stillBefore.ownerId,
          restoreVisibility: rest.visibility ?? stillBefore.visibility,
        },
      );
      asset = changed.asset;
      if (changed.hidden && rest.livePhotoVideoId) {
        await this.eventRepository.emit('AssetHide', { assetId: rest.livePhotoVideoId, userId: auth.user.id });
      }
      if (previousMotion && changed.orphan?.fate === 'shown') {
        await this.eventRepository.emit('AssetShow', { assetId: previousMotion.id, userId: auth.user.id });
      } else if (previousMotion && changed.orphan?.fate === 'trashed') {
        await this.eventRepository.emit('AssetTrashAll', {
          assetIds: [previousMotion.id],
          userId: changed.orphan.ownerId!,
        });
      }
    } else {
      asset = await this.assetRepository.update({ id, ...rest });
    }

    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    // family fork: recorded only now that the change has gone through
    await recordFamilyHistory();
    if (rest.visibility === AssetVisibility.Locked || rest.visibility === AssetVisibility.Hidden) {
      await BaseService.create(FamilyPeopleService, this).onAssetsLeftFamilyView(auth.user.id);
    }

    if (!wroteMetadata) {
      // family fork: the copy sent to the member's open tabs carries their own favorite
      const updated = mapAsset(asset, { auth });
      await familyApplyFavorites({ family: this.familyRepository }, auth, updated);
      await familyMaskMotionIds({ family: this.familyRepository }, auth, updated);
      this.websocketRepository.clientSend('on_asset_update', auth.user.id, updated);
    }

    return this.get(auth, id) as Promise<AssetResponseDto>;
  }

  async updateAll(auth: AuthDto, dto: AssetBulkUpdateDto): Promise<void> {
    // family fork: favorites are personal; saved apart from the photos, for any member (a viewer too)
    const familyDeps = { access: this.accessRepository, family: this.familyRepository };
    if (await familySetFavorite(familyDeps, auth, dto.ids, dto.isFavorite)) {
      const { isFavorite: _, ids: __, ...others } = dto;
      if (Object.values(others).every((value) => value === undefined)) {
        return;
      }
      dto = { ...dto, isFavorite: undefined };
    }

    const {
      ids,
      isFavorite,
      visibility,
      dateTimeOriginal,
      latitude,
      longitude,
      rating,
      description,
      duplicateId,
      dateTimeRelative,
      timeZone,
    } = dto;
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids, familyGrant: true });
    await requireNotLocked(this.familyRepository, auth, visibility);
    // family fork: personal fields stay with the owner; family edits are recorded in the history
    const recordFamilyHistory = await familyBeforeAssetUpdate(
      { access: this.accessRepository, family: this.familyRepository },
      auth,
      ids,
      dto,
    );

    const assetDto = omitBy({ isFavorite, visibility, duplicateId }, isUndefined);
    const exifDto = omitBy(
      {
        latitude,
        longitude,
        rating,
        description,
        dateTimeOriginal,
      },
      isUndefined,
    );

    let shouldWriteSidecar = false;
    if (Object.keys(exifDto).length > 0) {
      await this.assetRepository.updateAllExif(ids, exifDto);
      shouldWriteSidecar = true;
    }

    const extractedTimeZone = extractTimeZone(dateTimeOriginal);

    if (
      (dateTimeRelative !== undefined && dateTimeRelative !== 0) ||
      timeZone !== undefined ||
      extractedTimeZone?.type === 'fixed'
    ) {
      await this.assetRepository.updateDateTimeOriginal(ids, dateTimeRelative, timeZone ?? extractedTimeZone?.name);
      shouldWriteSidecar = true;
    }

    if (Object.keys(assetDto).length > 0) {
      await this.assetRepository.updateAll(ids, assetDto);
    }

    if (visibility === AssetVisibility.Locked) {
      await this.albumRepository.removeAssetsFromAll(ids);
    }

    // family fork: recorded only now that the change has gone through
    await recordFamilyHistory();
    if (visibility === AssetVisibility.Locked || visibility === AssetVisibility.Hidden) {
      await BaseService.create(FamilyPeopleService, this).onAssetsLeftFamilyView(auth.user.id);
    }

    if (shouldWriteSidecar) {
      await this.jobRepository.queueAll(ids.map((id) => ({ name: JobName.SidecarWrite, data: { id } })));
    } else {
      const assets = await this.assetRepository.getByIds(ids);
      for (const asset of assets) {
        // family fork: the copy sent to the member's open tabs carries their own favorite
        const updated = mapAsset(asset, { auth });
        await familyApplyFavorites({ family: this.familyRepository }, auth, updated);
        await familyMaskMotionIds({ family: this.familyRepository }, auth, updated);
        this.websocketRepository.clientSend('on_asset_update', auth.user.id, updated);
      }
    }
  }

  async copy(
    auth: AuthDto,
    {
      sourceId,
      targetId,
      albums = true,
      sidecar = true,
      sharedLinks = true,
      stack = true,
      favorite = true,
    }: AssetCopyDto,
  ) {
    await this.requireAccess({ auth, permission: Permission.AssetCopy, ids: [sourceId, targetId] });
    const sourceAsset = await this.assetRepository.getForCopy(sourceId);
    const targetAsset = await this.assetRepository.getForCopy(targetId);

    if (!sourceAsset || !targetAsset) {
      throw new BadRequestException('Both assets must exist');
    }

    if (sourceId === targetId) {
      throw new BadRequestException('Source and target id must be distinct');
    }

    if (albums) {
      await this.albumRepository.copyAlbums({ sourceAssetId: sourceId, targetAssetId: targetId });
    }

    if (sharedLinks) {
      await this.sharedLinkAssetRepository.copySharedLinks({ sourceAssetId: sourceId, targetAssetId: targetId });
    }

    if (stack) {
      await this.copyStack({ sourceAsset, targetAsset });
    }

    if (favorite) {
      // family fork: the caller's own bookmark carries over, not a shared flag
      const bookmarks = await this.familyRepository.getFavoriteAssetIds(auth.user.id, [sourceId]);
      const marked = bookmarks.has(sourceId);
      await this.familyRepository.setFavorites(auth.user.id, [targetId], marked);
    }

    if (sidecar) {
      await this.copySidecar({ sourceAsset, targetAsset });
    }
  }

  private async copyStack({
    sourceAsset,
    targetAsset,
  }: {
    sourceAsset: { id: string; stackId: string | null };
    targetAsset: { id: string; stackId: string | null };
  }) {
    if (!sourceAsset.stackId) {
      return;
    }

    if (targetAsset.stackId) {
      await this.stackRepository.merge({ sourceId: sourceAsset.stackId, targetId: targetAsset.stackId });
      await this.stackRepository.delete(sourceAsset.stackId);
    } else {
      await this.assetRepository.update({ id: targetAsset.id, stackId: sourceAsset.stackId });
    }
  }

  private async copySidecar({
    sourceAsset,
    targetAsset,
  }: {
    sourceAsset: { files: AssetFile[] };
    targetAsset: { id: string; files: AssetFile[]; originalPath: string };
  }) {
    const { sidecarFile: sourceFile } = getAssetFiles(sourceAsset.files);
    if (!sourceFile?.path) {
      return;
    }

    const { sidecarFile: targetFile } = getAssetFiles(targetAsset.files ?? []);
    if (targetFile?.path) {
      await this.storageRepository.unlink(targetFile.path);
    }

    await this.storageRepository.copyFile(sourceFile.path, `${targetAsset.originalPath}.xmp`);
    await this.assetRepository.upsertFile({
      assetId: targetAsset.id,
      path: `${targetAsset.originalPath}.xmp`,
      type: AssetFileType.Sidecar,
    });
    await this.jobRepository.queue({ name: JobName.AssetExtractMetadata, data: { id: targetAsset.id } });
  }

  @OnJob({ name: JobName.AssetDeleteCheck, queue: QueueName.BackgroundTask })
  async handleAssetDeletionCheck(): Promise<JobStatus> {
    const config = await this.getConfig({ withCache: false });
    const trashedDays = config.trash.enabled ? config.trash.days : 0;
    const trashedBefore = DateTime.now()
      .minus(Duration.fromObject({ days: trashedDays }))
      .toJSDate();

    let count = 0;
    for await (const assets of batched(this.assetJobRepository.streamForDeletedJob(trashedBefore))) {
      await this.jobRepository.queueAll(
        assets.map(({ id }) => ({ name: JobName.AssetDelete, data: { id, deleteOnDisk: true } })),
      );
      count += assets.length;
    }
    if (count > 0) {
      this.logger.log(`Automatically queued ${count} expired trash asset(s) for deletion`);
    }

    // family fork: files of photos deleted for good that a crash or a failed unlink left on disk are tried again
    const pending = await this.assetRepository.getPendingFileDeletions(1000);
    if (pending.length > 0) {
      this.logger.log(`Retrying the removal of ${pending.length} file(s) left over from deleted photos`);
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: pending } });
    }

    // family fork: a photo whose upload committed but whose metadata extraction was never queued (the queue was down)
    // is picked up here, whatever the nightly task settings are. Only photos of the last week: a file whose
    // extraction keeps failing is not retried every night for ever
    const unextracted = await this.assetRepository.getRecentWithoutMetadata(
      DateTime.now().minus({ days: 7 }).toJSDate(),
      1000,
    );
    if (unextracted.length > 0) {
      this.logger.log(`Queueing metadata extraction for ${unextracted.length} recent photo(s) that never had it`);
      await this.jobRepository.queueAll(
        unextracted.map((id) => ({ name: JobName.AssetExtractMetadata, data: { id, source: 'upload' as const } })),
      );
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDelete, queue: QueueName.BackgroundTask })
  async handleAssetDeletion(job: JobOf<JobName.AssetDelete>): Promise<JobStatus> {
    const { id, deleteOnDisk: isDeleteOnDiskRequest, motionCascade } = job;

    // family fork: a motion video queued for deletion when its last still went is kept if a still points at it
    // again by the time this runs (a Live Photo that reached the family twice shares one video)
    if (motionCascade && (await this.assetRepository.getLivePhotoCount(id)) > 0) {
      return JobStatus.Skipped;
    }

    const asset = await this.assetJobRepository.getForAssetDeletion(id);

    if (!asset) {
      return JobStatus.Failed;
    }

    // isOffline is an alias for excluded library assets
    const deleteOnDisk = isDeleteOnDiskRequest && !asset.isOffline;

    if (asset.stack) {
      // asset.stack.assets only includes timeline visible assets and excludes the primary asset
      const remainingStackAssetIds = asset.stack.assets.map((a) => a.id).filter((assetId) => assetId !== id);

      // the primary survives unless it is the asset being deleted
      let remainingCount = remainingStackAssetIds.length;
      if (asset.stack.primaryAssetId !== id) {
        remainingCount++;
      }

      if (remainingCount < 2) {
        // 0 or 1 asset would remain: dissolve the stack so it does not linger as a single-asset stack
        await this.stackRepository.delete(asset.stack.id);
      } else if (asset.stack.primaryAssetId === id) {
        // the primary is being deleted but others remain: promote a new primary
        await this.stackRepository.update(asset.stack.id, {
          id: asset.stack.id,
          primaryAssetId: remainingStackAssetIds[0],
        });
      }
    }

    const assetFiles = getAssetFiles(asset.files ?? []);
    const files = [
      assetFiles.thumbnailFile?.path,
      assetFiles.previewFile?.path,
      assetFiles.fullsizeFile?.path,
      assetFiles.editedFullsizeFile?.path,
      assetFiles.editedPreviewFile?.path,
      assetFiles.editedThumbnailFile?.path,
      assetFiles.encodedVideoFile?.path,
    ];

    if (deleteOnDisk) {
      files.push(assetFiles.sidecarFile?.path, asset.originalPath);
    }
    const filePaths = files.filter((file): file is string => !!file);

    // family fork: the row, the files to remove and the quota refund go in one transaction. The files stay recorded
    // until they are gone from disk, and the nightly job retries any a crash or a failed delete left behind
    const { removed, motion } = await this.assetRepository.remove(asset, {
      files: filePaths,
      onlyIfUnreferenced: !!motionCascade,
      refund: asset.libraryId ? undefined : { userId: asset.ownerId, bytes: asset.exifInfo?.fileSizeInByte || 0 },
      // family fork: what becomes of the video this photo linked to is decided in the same transaction, under that
      // video's row lock: only a video of the same owner goes with its still. Another member's video (the still
      // was linked to it, see AssetMediaService) is theirs: it comes back in their trash instead
      releaseMotion: asset.livePhotoVideoId
        ? { motionId: asset.livePhotoVideoId, stillOwnerId: asset.ownerId }
        : undefined,
    });

    if (!removed) {
      // a still linked to this video between the check above and the delete
      return JobStatus.Skipped;
    }

    await this.eventRepository.emit('AssetDelete', { assetId: id, userId: asset.ownerId });

    if (asset.livePhotoVideoId && motion?.fate === 'cascade') {
      await this.jobRepository.queue({
        name: JobName.AssetDelete,
        data: { id: asset.livePhotoVideoId, deleteOnDisk, motionCascade: true },
      });
    } else if (asset.livePhotoVideoId && motion?.fate === 'trashed') {
      await this.eventRepository.emit('AssetTrashAll', { assetIds: [asset.livePhotoVideoId], userId: motion.ownerId! });
    }

    await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: filePaths } });

    return JobStatus.Success;
  }

  async deleteAll(auth: AuthDto, dto: AssetBulkDeleteDto): Promise<void> {
    const { ids, force } = dto;

    // family fork: an admin may also trash another member's photo (see familySplitAssetDelete)
    await this.requireAccess({ auth, permission: Permission.AssetDelete, ids, familyGrant: true });
    // family fork: only the owner deletes a photo for good; anyone else's goes to the owner's trash
    const { forever, trash } = await familySplitAssetDelete({ access: this.accessRepository }, auth, ids, force);
    if (forever.length > 0) {
      await this.assetRepository.updateAll(forever, { deletedAt: new Date(), status: AssetStatus.Deleted });
      await this.eventRepository.emit('AssetDeleteAll', { assetIds: forever, userId: auth.user.id });
    }
    if (trash.length === 0) {
      return;
    }
    await this.assetRepository.updateAll(trash, { deletedAt: new Date(), status: AssetStatus.Trashed });
    await this.eventRepository.emit('AssetTrashAll', { assetIds: trash, userId: auth.user.id });
  }

  async getMetadata(auth: AuthDto, id: string): Promise<AssetMetadataResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    return this.assetRepository.getMetadata(id);
  }

  async getOcr(auth: AuthDto, id: string): Promise<AssetOcrResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const ocr = await this.ocrRepository.getByAssetId(id);
    const asset = await this.assetRepository.getForOcr(id);

    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    const dimensions = getDimensions({
      exifImageHeight: asset.exifImageHeight,
      exifImageWidth: asset.exifImageWidth,
      orientation: asset.orientation,
    });

    return ocr.map((item) => transformOcrBoundingBox(item, asset.edits, dimensions));
  }

  async upsertBulkMetadata(auth: AuthDto, dto: AssetMetadataBulkUpsertDto): Promise<AssetMetadataBulkResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.items.map((item) => item.assetId) });

    const uniqueKeys = new Set<string>();
    for (const item of dto.items) {
      const key = `(${item.assetId}, ${item.key})`;
      if (uniqueKeys.has(key)) {
        throw new BadRequestException(`Duplicate items are not allowed: "${key}"`);
      }

      uniqueKeys.add(key);
    }

    return this.assetRepository.upsertBulkMetadata(dto.items);
  }

  async upsertMetadata(auth: AuthDto, id: string, dto: AssetMetadataUpsertDto): Promise<AssetMetadataResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });

    const uniqueKeys = new Set<string>();
    for (const { key } of dto.items) {
      if (uniqueKeys.has(key)) {
        throw new BadRequestException(`Duplicate items are not allowed: "${key}"`);
      }

      uniqueKeys.add(key);
    }

    return this.assetRepository.upsertMetadata(id, dto.items);
  }

  async getMetadataByKey(auth: AuthDto, id: string, key: string): Promise<AssetMetadataResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });

    const item = await this.assetRepository.getMetadataByKey(id, key);
    if (!item) {
      throw new BadRequestException(`Metadata with key "${key}" not found for asset with id "${id}"`);
    }
    return item;
  }

  async deleteMetadataByKey(auth: AuthDto, id: string, key: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [id] });
    return this.assetRepository.deleteMetadataByKey(id, key);
  }

  async deleteBulkMetadata(auth: AuthDto, dto: AssetMetadataBulkDeleteDto) {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.items.map((item) => item.assetId) });
    await this.assetRepository.deleteBulkMetadata(dto.items);
  }

  async run(auth: AuthDto, dto: AssetJobsDto) {
    await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: dto.assetIds });

    const jobs: JobItem[] = [];

    for (const id of dto.assetIds) {
      switch (dto.name) {
        case AssetJobName.REFRESH_FACES: {
          jobs.push({ name: JobName.AssetDetectFaces, data: { id } });
          break;
        }

        case AssetJobName.REFRESH_METADATA: {
          jobs.push({ name: JobName.AssetExtractMetadata, data: { id } });
          break;
        }

        case AssetJobName.REGENERATE_THUMBNAIL: {
          jobs.push({ name: JobName.AssetGenerateThumbnails, data: { id } });
          break;
        }

        case AssetJobName.TRANSCODE_VIDEO: {
          jobs.push({ name: JobName.AssetEncodeVideo, data: { id } });
          break;
        }
      }
    }

    await this.jobRepository.queueAll(jobs);
  }

  private findOrFail(id: string) {
    return findOrFail(() => this.assetRepository.getById(id), 'Asset');
  }

  private async updateExif(dto: {
    id: string;
    description?: string;
    dateTimeOriginal?: string;
    latitude?: number;
    longitude?: number;
    rating?: number | null;
  }) {
    const { id, description, dateTimeOriginal, latitude, longitude, rating } = dto;
    const writes = omitBy(
      {
        description,
        dateTimeOriginal,
        timeZone: extractTimeZone(dateTimeOriginal)?.name,
        latitude,
        longitude,
        rating,
      },
      isUndefined,
    );

    if (Object.keys(writes).length === 0) {
      return false;
    }

    await this.assetRepository.upsertExif({
      exif: updateLockedColumns({
        assetId: id,
        ...writes,
      }),
      lockedPropertiesBehavior: 'append',
    });
    await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id } });
    return true;
  }

  async getAssetEdits(auth: AuthDto, id: string): Promise<AssetEditsResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [id] });
    const edits = await this.assetEditRepository.getAll(id);

    return {
      assetId: id,
      edits,
    };
  }

  async editAsset(auth: AuthDto, id: string, dto: AssetEditsCreateDto): Promise<AssetEditsResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AssetEditCreate, ids: [id] });

    const asset = await this.assetRepository.getForEdit(id);
    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    if (asset.type !== AssetType.Image) {
      throw new BadRequestException('Only images can be edited');
    }

    if (asset.livePhotoVideoId) {
      throw new BadRequestException('Editing live photos is not supported');
    }

    if (isPanorama(asset)) {
      throw new BadRequestException('Editing panorama images is not supported');
    }

    if (asset.originalPath?.toLowerCase().endsWith('.gif')) {
      throw new BadRequestException('Editing GIF images is not supported');
    }

    if (asset.originalPath?.toLowerCase().endsWith('.svg')) {
      throw new BadRequestException('Editing SVG images is not supported');
    }

    // check that crop parameters will not go out of bounds
    const { width: assetWidth, height: assetHeight } = getDimensions(asset);

    if (!assetWidth || !assetHeight) {
      throw new BadRequestException('Asset dimensions are not available for editing');
    }

    const edits = dto.edits as AssetEditActionItem[];
    const crop = edits.find((e) => e.action === AssetEditAction.Crop);
    if (crop) {
      if (edits[0].action !== AssetEditAction.Crop) {
        throw new BadRequestException('Crop action must be the first edit action');
      }

      // check that crop parameters will not go out of bounds
      const { width: assetWidth, height: assetHeight } = getDimensions(asset);

      if (!assetWidth || !assetHeight) {
        throw new BadRequestException('Asset dimensions are not available for editing');
      }

      const { x, y, width, height } = crop.parameters;
      if (x + width > assetWidth || y + height > assetHeight) {
        throw new BadRequestException('Crop parameters are out of bounds');
      }
    }

    const newEdits = await this.assetEditRepository.replaceAll(id, edits);
    await this.jobRepository.queue({ name: JobName.AssetEditThumbnailGeneration, data: { id } });

    // Return the asset and its applied edits
    return {
      assetId: id,
      edits: newEdits,
    };
  }

  async removeAssetEdits(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AssetEditDelete, ids: [id] });

    const asset = await this.assetRepository.getById(id);
    if (!asset) {
      throw new BadRequestException('Asset not found');
    }

    await this.assetEditRepository.replaceAll(id, []);
    await this.jobRepository.queue({ name: JobName.AssetEditThumbnailGeneration, data: { id } });
  }
}
