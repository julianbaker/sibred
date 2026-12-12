import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import sanitize from 'sanitize-filename';
import { StorageCore } from 'src/cores/storage.core.js';
import { Asset, AuthSharedLink } from 'src/database.js';
import {
  AssetBulkUploadCheckResponseDto,
  AssetMediaResponseDto,
  AssetMediaStatus,
  AssetRejectReason,
  AssetUploadAction,
} from 'src/dtos/asset-media-response.dto.js';
import {
  AssetBulkUploadCheckDto,
  AssetMediaCreateDto,
  AssetMediaOptionsDto,
  AssetMediaSize,
  UploadFieldName,
} from 'src/dtos/asset-media.dto.js';
import { AssetDownloadOriginalDto } from 'src/dtos/asset.dto.js';
import { AuthDto, isEditedOnly, isMetadataHidden } from 'src/dtos/auth.dto.js';
import {
  AssetFileType,
  AssetVisibility,
  CacheControl,
  ChecksumAlgorithm,
  JobName,
  Permission,
  StorageFolder,
} from 'src/enum.js';
import { requireNotLocked, requireNotRemoved } from 'src/family/family-membership.js';
import { AuthRequest } from 'src/middleware/auth.guard.js';
import { BaseService } from 'src/services/base.service.js';
import type { UploadFile, UploadRequest } from 'src/types.js';
import { requireFamilyWriter, requireUploadAccess } from 'src/utils/access.js';
import { asUploadRequest, onBeforeLink } from 'src/utils/asset.util.js';
import { isAssetChecksumConstraint } from 'src/utils/database.js';
import { ImmichFileResponse, getFileNameWithoutExtension, getFilenameExtension } from 'src/utils/file.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { fromChecksum } from 'src/utils/request.js';

export interface AssetMediaRedirectResponse {
  targetSize: AssetMediaSize | 'original';
}

@Injectable()
export class AssetMediaService extends BaseService {
  async getUploadAssetIdByChecksum(auth: AuthDto, checksum?: string): Promise<AssetMediaResponseDto | undefined> {
    if (!checksum) {
      // family fork: this runs before the upload is written to disk (AssetUploadInterceptor comes first),
      // so a Viewer is refused here instead of after the whole file has been streamed
      await requireFamilyWriter(this.accessRepository, auth);
      return;
    }

    await this.requireAccess({ auth, permission: Permission.AssetUpload, ids: [auth.user.id] });

    const assetId = await this.findUploadDuplicate(auth.user.id, fromChecksum(checksum));
    if (!assetId) {
      return;
    }

    return { id: assetId, status: AssetMediaStatus.DUPLICATE };
  }

  /**
  Family fork: the photo this file already is. The uploader's own photo first (stock Immich: a match in their own
  trash counts too, the database refuses a second copy), then a photo of another member of their family, so a file
  two members upload is one family photo and stays "uploaded by" the first (see getFamilyUploadDuplicates for which
  photos count).
  */
  private async findUploadDuplicate(userId: string, checksum: Buffer): Promise<string | undefined> {
    const own = await this.assetRepository.getUploadAssetIdByChecksum(userId, checksum);
    if (own) {
      return own;
    }
    const [family] = await this.familyRepository.getFamilyUploadDuplicates(userId, [checksum]);
    return family?.id;
  }

  canUploadFile({ auth, fieldName, file, body }: UploadRequest): true {
    requireUploadAccess(auth);

    const filename = body.filename || file.originalName;

    switch (fieldName) {
      case UploadFieldName.ASSET_DATA: {
        if (mimeTypes.isAsset(filename)) {
          return true;
        }
        break;
      }

      case UploadFieldName.SIDECAR_DATA: {
        if (mimeTypes.isSidecar(filename)) {
          return true;
        }
        break;
      }

      case UploadFieldName.PROFILE_DATA: {
        if (mimeTypes.isProfile(filename)) {
          return true;
        }
        break;
      }
    }

    this.logger.error(`Unsupported file type ${filename}`);
    throw new BadRequestException(`Unsupported file type ${filename}`);
  }

  getUploadFilename({ auth, fieldName, file, body }: UploadRequest): string {
    requireUploadAccess(auth);

    const extension = getFilenameExtension(body.filename || file.originalName);
    const lookup = {
      [UploadFieldName.ASSET_DATA]: extension,
      [UploadFieldName.SIDECAR_DATA]: '.xmp',
      [UploadFieldName.PROFILE_DATA]: extension,
    };

    return sanitize(`${file.uuid}${lookup[fieldName]}`);
  }

  getUploadFolder({ auth, fieldName, file }: UploadRequest): string {
    auth = requireUploadAccess(auth);

    let folder = StorageCore.getNestedFolder(StorageFolder.Upload, auth.user.id, file.uuid);
    if (fieldName === UploadFieldName.PROFILE_DATA) {
      folder = StorageCore.getFolderLocation(StorageFolder.Profile, auth.user.id);
    }

    this.storageRepository.mkdirSync(folder);

    return folder;
  }

  async onUploadError(request: AuthRequest, file: Express.Multer.File) {
    const uploadFilename = this.getUploadFilename(asUploadRequest(request, file));
    const uploadFolder = this.getUploadFolder(asUploadRequest(request, file));
    const uploadPath = `${uploadFolder}/${uploadFilename}`;

    await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [uploadPath] } });
  }

  async uploadAsset(
    auth: AuthDto,
    dto: AssetMediaCreateDto,
    file: UploadFile,
    sidecarFile?: UploadFile,
  ): Promise<AssetMediaResponseDto> {
    let asset: Asset | undefined;
    try {
      await this.requireAccess({
        auth,
        permission: Permission.AssetUpload,
        // do not need an id here, but the interface requires it
        ids: [auth.user.id],
      });

      // family fork: a member removed while this upload was in flight adds nothing to the family
      await requireNotRemoved(this.familyRepository, auth.user.id);

      // family fork: a file the uploader already has (a copy in their own trash counts, as in stock Immich), or
      // another member already uploaded, is that photo, not a second one: nothing is stored and the upload costs
      // no quota. The uploader's own copy comes first everywhere (the pre-upload check and the bulk check answer
      // the same id); the first uploader's quota counts the one copy
      const existingId = await this.findUploadDuplicate(auth.user.id, file.checksum);
      if (existingId) {
        await this.jobRepository.queue({
          name: JobName.FileDelete,
          data: { files: [file.originalPath, sidecarFile?.originalPath] },
        });
        if (auth.sharedLink) {
          await this.addToSharedLink(auth.sharedLink, existingId);
        }
        this.logger.debug(`Duplicate asset upload rejected: existing asset ${existingId}`);
        return { status: AssetMediaStatus.DUPLICATE, id: existingId };
      }

      this.requireQuota(auth, file.size);
      await requireNotLocked(this.familyRepository, auth, dto.visibility);

      if (dto.livePhotoVideoId) {
        if (auth.sharedLink) {
          const ids = new Set([dto.livePhotoVideoId]);
          const [assetIds1, assetIds2] = await Promise.all([
            this.accessRepository.asset.checkSharedLinkAccess(auth.sharedLink.id, ids),
            this.accessRepository.asset.checkOwnerAccess(auth.user.id, ids, false),
          ]);

          if (!assetIds1.intersection(assetIds2).has(dto.livePhotoVideoId)) {
            throw new BadRequestException(`Not found or no ${Permission.AssetUpdate} permission`);
          }
        } else if (!(await this.familyRepository.isFamilyMotionVideo(auth.user.id, dto.livePhotoVideoId))) {
          await this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [dto.livePhotoVideoId] });
        }
        // family fork: the video half of the same Live Photo that another member already uploaded is linked as it
        // is (Hidden already, so onBeforeLink changes nothing of theirs), and stays readable while either still
        // points at it; deleting one still keeps the video for the other (stock getLivePhotoCount)
        await onBeforeLink({ asset: this.assetRepository }, { livePhotoVideoId: dto.livePhotoVideoId });
      }

      // the files' times are set before anything is stored, so the photo is complete the moment it is visible
      if (sidecarFile) {
        await this.storageRepository.utimes(sidecarFile.originalPath, new Date(), new Date(dto.fileModifiedAt));
      }
      await this.storageRepository.utimes(file.originalPath, new Date(), new Date(dto.fileModifiedAt));

      // the last checks and the insert run under one lock per family and file (and the family row, and the quota):
      // an upload that lost a race for the same file is answered as its duplicate, and one whose member was removed,
      // closed or made a Viewer in the meantime is refused. The photo, its size (and so the quota charge), its
      // metadata, sidecar and the hiding of the video half all commit together, so nobody is ever pointed at a
      // photo that is not finished (see AssetMediaService.findUploadDuplicate)
      const stored = await this.familyRepository.insertUploadChecked(
        auth.user.id,
        file.checksum,
        file.size,
        async (trx) => {
          // the video half is hidden under its row lock, in this transaction, so a refused upload hides nothing
          const hidden = dto.livePhotoVideoId
            ? await this.assetRepository.hideMotionForLink(dto.livePhotoVideoId, trx)
            : false;
          const created = await this.assetRepository.create(
            {
              ownerId: auth.user.id,
              libraryId: null,

              checksum: file.checksum,
              checksumAlgorithm: ChecksumAlgorithm.sha1File,
              originalPath: file.originalPath,

              fileCreatedAt: dto.fileCreatedAt,
              fileModifiedAt: dto.fileModifiedAt,
              localDateTime: dto.fileCreatedAt,

              type: mimeTypes.assetType(file.originalPath),
              // family fork: favorites are personal, kept apart from the photo (below), never on the shared flag
              isFavorite: false,
              duration: dto.duration || null,
              visibility: dto.visibility ?? AssetVisibility.Timeline,
              livePhotoVideoId: dto.livePhotoVideoId,
              originalFileName: dto.filename || file.originalName,
            },
            trx,
          );
          // family fork: the uploader's favorite is their own bookmark, committed with the photo
          if (dto.isFavorite) {
            await this.familyRepository.setFavorites(auth.user.id, [created.id], true, trx);
          }
          if (dto.metadata?.length) {
            await this.assetRepository.upsertMetadata(created.id, dto.metadata, trx);
          }
          if (sidecarFile) {
            await this.assetRepository.upsertFile(
              { assetId: created.id, path: sidecarFile.originalPath, type: AssetFileType.Sidecar },
              trx,
            );
          }
          await this.assetRepository.upsertExif({
            exif: { assetId: created.id, fileSizeInByte: file.size },
            lockedPropertiesBehavior: 'override',
            db: trx,
          });
          return { created, hidden };
        },
      );
      switch (stored.result) {
        case 'removed': {
          throw new UnauthorizedException('Invalid user token');
        }
        case 'viewer': {
          throw new BadRequestException(`Not found or no ${Permission.AssetUpload} access`);
        }
        case 'quota': {
          throw new BadRequestException('Quota has been exceeded!');
        }
        case 'duplicate': {
          await this.jobRepository.queue({
            name: JobName.FileDelete,
            data: { files: [file.originalPath, sidecarFile?.originalPath] },
          });
          if (auth.sharedLink) {
            await this.addToSharedLink(auth.sharedLink, stored.id);
          }
          this.logger.debug(`Duplicate asset upload rejected: existing asset ${stored.id}`);
          return { status: AssetMediaStatus.DUPLICATE, id: stored.id };
        }
        case 'created': {
          break;
        }
      }
      asset = stored.value.created;
      if (stored.value.hidden && dto.livePhotoVideoId) {
        await this.eventRepository.emit('AssetHide', { assetId: dto.livePhotoVideoId, userId: auth.user.id });
      }

      await this.jobRepository.queue({ name: JobName.AssetExtractMetadata, data: { id: asset.id, source: 'upload' } });

      if (auth.sharedLink) {
        await this.addToSharedLink(auth.sharedLink, asset.id);
      }

      // the size was charged to the uploader when the photo was stored (see insertUploadChecked)
      await this.eventRepository.emit('AssetCreate', { asset });

      return { id: asset.id, status: AssetMediaStatus.CREATED };
    } catch (error: any) {
      // family fork: a photo that was already stored is taken back first, in one transaction with its quota refund and
      // with its files recorded for removal; only then are any jobs queued, so a failure in between leaves a record
      // the nightly job acts on, never a stored photo whose files are gone
      if (asset) {
        try {
          await this.assetRepository.remove(
            { id: asset.id },
            {
              files: [file.originalPath, sidecarFile?.originalPath].filter((path): path is string => !!path),
              refund: { userId: auth.user.id, bytes: file.size },
            },
          );
        } catch (compensationError: any) {
          this.logger.error(`Unable to take back the failed upload ${asset.id}: ${compensationError}`);
        }
      }

      // clean up files
      await this.jobRepository.queue({
        name: JobName.FileDelete,
        data: { files: [file.originalPath, sidecarFile?.originalPath] },
      });

      // handle duplicates with a success response
      if (isAssetChecksumConstraint(error)) {
        const duplicateId = await this.assetRepository.getUploadAssetIdByChecksum(auth.user.id, file.checksum);
        if (!duplicateId) {
          this.logger.error(`Error locating duplicate for checksum constraint`);
          throw new InternalServerErrorException();
        }

        if (auth.sharedLink) {
          await this.addToSharedLink(auth.sharedLink, duplicateId);
        }

        this.logger.debug(`Duplicate asset upload rejected: existing asset ${duplicateId}`);
        return { status: AssetMediaStatus.DUPLICATE, id: duplicateId };
      }

      this.logger.error(`Error uploading file ${error}`, error?.stack);
      throw error;
    }
  }

  async downloadOriginal(auth: AuthDto, id: string, dto: AssetDownloadOriginalDto): Promise<ImmichFileResponse> {
    await this.requireAccess({ auth, permission: Permission.AssetDownload, ids: [id] });

    const { originalPath, originalFileName, editedPath } = await this.assetRepository.getForOriginal(
      id,
      isEditedOnly(auth, dto.edited),
    );

    const path = editedPath ?? originalPath!;

    return new ImmichFileResponse({
      path,
      fileName: getFileNameWithoutExtension(originalFileName) + getFilenameExtension(path),
      contentType: mimeTypes.lookup(path),
      cacheControl: CacheControl.PrivateWithCache,
    });
  }

  async viewThumbnail(
    auth: AuthDto,
    id: string,
    dto: AssetMediaOptionsDto,
  ): Promise<ImmichFileResponse | AssetMediaRedirectResponse> {
    await this.requireAccess({ auth, permission: Permission.AssetView, ids: [id] });

    if (dto.size === AssetMediaSize.Original) {
      throw new BadRequestException('May not request original file');
    }

    const edited = isEditedOnly(auth, dto.edited);
    const size = (dto.size ?? AssetMediaSize.THUMBNAIL) as unknown as AssetFileType;
    const { originalPath, originalFileName, path } = await this.assetRepository.getForThumbnail(id, size, edited);

    if (size === AssetFileType.FullSize && mimeTypes.isWebSupportedImage(originalPath) && !edited) {
      // use original file for web supported images
      return { targetSize: 'original' };
    }

    if (dto.size === AssetMediaSize.FULLSIZE && !path) {
      // downgrade to preview if fullsize is not available.
      // e.g. disabled or not yet (re)generated
      return { targetSize: AssetMediaSize.PREVIEW };
    }

    if (!path) {
      throw new NotFoundException('Asset media not found');
    }

    const fileNameBase = isMetadataHidden(auth) ? id : getFileNameWithoutExtension(originalFileName);
    const fileName = `${fileNameBase}_${size}${getFilenameExtension(path)}`;

    return new ImmichFileResponse({
      fileName,
      path,
      contentType: mimeTypes.lookup(path),
      cacheControl: CacheControl.PrivateWithCache,
    });
  }

  async playbackVideo(auth: AuthDto, id: string): Promise<ImmichFileResponse> {
    await this.requireAccess({ auth, permission: Permission.AssetView, ids: [id] });

    const asset = await this.assetRepository.getForVideo(id);

    if (!asset) {
      throw new NotFoundException('Asset not found or asset is not a video');
    }

    const filepath = asset.encodedVideoPath || asset.originalPath;

    return new ImmichFileResponse({
      path: filepath,
      contentType: mimeTypes.lookup(filepath),
      cacheControl: CacheControl.PrivateWithCache,
    });
  }

  async bulkUploadCheck(auth: AuthDto, dto: AssetBulkUploadCheckDto): Promise<AssetBulkUploadCheckResponseDto> {
    const checksums: Buffer[] = dto.assets.map((asset) => fromChecksum(asset.checksum));
    const results = await this.assetRepository.getByChecksums(auth.user.id, checksums);
    const checksumMap: Record<string, { id: string; isTrashed: boolean }> = {};

    // family fork: a file another member of the family already uploaded counts as uploaded (the uploader's own
    // copy, trashed or not, is reported first); the oldest family photo is the one named
    const familyDuplicates = await this.familyRepository.getFamilyUploadDuplicates(auth.user.id, checksums);
    for (const { id, checksum } of familyDuplicates.toReversed()) {
      checksumMap[checksum.toString('hex')] = { id, isTrashed: false };
    }
    for (const { id, deletedAt, checksum } of results) {
      checksumMap[checksum.toString('hex')] = { id, isTrashed: !!deletedAt };
    }

    return {
      results: dto.assets.map(({ id, checksum }) => {
        const duplicate = checksumMap[fromChecksum(checksum).toString('hex')];
        if (duplicate) {
          return {
            id,
            action: AssetUploadAction.REJECT,
            reason: AssetRejectReason.DUPLICATE,
            assetId: duplicate.id,
            isTrashed: duplicate.isTrashed,
          };
        }

        return {
          id,
          action: AssetUploadAction.ACCEPT,
        };
      }),
    };
  }

  private async addToSharedLink(sharedLink: AuthSharedLink, assetId: string) {
    if (!sharedLink.albumId) {
      await this.sharedLinkRepository.addAssets(sharedLink.id, [assetId]);
      return;
    }

    const album = await this.albumRepository.getById(sharedLink.albumId);
    if (!album) {
      return;
    }

    await this.albumRepository.addAssetIds(album.id, [assetId]);
    const userIds = album.albumUsers.map(({ user }) => user.id);
    await this.eventRepository.emit('AlbumUpdate', {
      id: album.id,
      userIds,
      recipientIds: userIds,
    });
  }

  private requireQuota(auth: AuthDto, size: number) {
    if (auth.user.quotaSizeInBytes !== null && auth.user.quotaSizeInBytes < auth.user.quotaUsageInBytes + size) {
      throw new BadRequestException('Quota has been exceeded!');
    }
  }
}
