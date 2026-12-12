import { BadRequestException, Injectable } from '@nestjs/common';
import { OnEvent } from 'src/decorators.js';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { JobCreateDto } from 'src/dtos/job.dto.js';
import { AssetType, IntegrityReport, JobName, JobStatus, ManualJobName } from 'src/enum.js';
import { getUploadRecipients } from 'src/family/family-scope.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { ArgsOf } from 'src/repositories/event.repository.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobItem } from 'src/types.js';
import { hexOrBufferToBase64 } from 'src/utils/bytes.js';

const asJobItem = (dto: JobCreateDto): JobItem => {
  switch (dto.name) {
    case ManualJobName.TagCleanup: {
      return { name: JobName.TagCleanup };
    }

    case ManualJobName.PersonCleanup: {
      return { name: JobName.PersonCleanup };
    }

    case ManualJobName.UserCleanup: {
      return { name: JobName.UserDeleteCheck };
    }

    case ManualJobName.MemoryCleanup: {
      return { name: JobName.MemoryCleanup };
    }

    case ManualJobName.MemoryCreate: {
      return { name: JobName.MemoryGenerate };
    }

    case ManualJobName.BackupDatabase: {
      return { name: JobName.DatabaseBackup };
    }

    case ManualJobName.IntegrityMissingFiles: {
      return { name: JobName.IntegrityMissingFilesQueueAll };
    }

    case ManualJobName.IntegrityUntrackedFiles: {
      return { name: JobName.IntegrityUntrackedFilesQueueAll };
    }

    case ManualJobName.IntegrityChecksumFiles: {
      return { name: JobName.IntegrityChecksumFiles };
    }

    case ManualJobName.IntegrityMissingFilesRefresh: {
      return { name: JobName.IntegrityMissingFilesQueueAll, data: { refreshOnly: true } };
    }

    case ManualJobName.IntegrityUntrackedFilesRefresh: {
      return { name: JobName.IntegrityUntrackedFilesQueueAll, data: { refreshOnly: true } };
    }

    case ManualJobName.IntegrityChecksumFilesRefresh: {
      return { name: JobName.IntegrityChecksumFiles, data: { refreshOnly: true } };
    }

    case ManualJobName.IntegrityMissingFilesDeleteAll: {
      return { name: JobName.IntegrityDeleteReportType, data: { type: IntegrityReport.MissingFile } };
    }

    case ManualJobName.IntegrityUntrackedFilesDeleteAll: {
      return { name: JobName.IntegrityDeleteReportType, data: { type: IntegrityReport.UntrackedFile } };
    }

    case ManualJobName.IntegrityChecksumFilesDeleteAll: {
      return { name: JobName.IntegrityDeleteReportType, data: { type: IntegrityReport.ChecksumFail } };
    }

    default: {
      throw new BadRequestException('Invalid job name');
    }
  }
};

@Injectable()
export class JobService extends BaseService {
  async create(dto: JobCreateDto): Promise<void> {
    await this.jobRepository.queue(asJobItem(dto));
  }

  @OnEvent({ name: 'JobRun' })
  async onJobRun(...[queueName, job]: ArgsOf<'JobRun'>) {
    try {
      await this.eventRepository.emit('JobStart', queueName, job);
      const response = await this.jobRepository.run(job);
      await this.eventRepository.emit('JobSuccess', { job, response });
      if (response && typeof response === 'string' && [JobStatus.Success, JobStatus.Skipped].includes(response)) {
        await this.onDone(job);
      }
    } catch (error: Error | any) {
      await this.eventRepository.emit('JobError', { job, error });
    } finally {
      await this.eventRepository.emit('JobComplete', queueName, job);
    }
  }

  /** Queue follow up jobs */
  /** The owner's own bookmark of a photo (favorites are personal in a family). */
  private async isBookmarked(userId: string, assetId: string) {
    const bookmarks = await this.familyRepository.getFavoriteAssetIds(userId, [assetId]);
    return bookmarks.has(assetId);
  }

  private async onDone(item: JobItem) {
    switch (item.name) {
      case JobName.SidecarCheck: {
        await this.jobRepository.queue({ name: JobName.AssetExtractMetadata, data: item.data });
        break;
      }

      case JobName.SidecarWrite: {
        await this.jobRepository.queue({
          name: JobName.AssetExtractMetadata,
          data: { id: item.data.id, source: 'sidecar-write' },
        });
        break;
      }

      case JobName.StorageTemplateMigrationSingle: {
        if (item.data.source === 'upload' || item.data.source === 'copy') {
          await this.jobRepository.queue({ name: JobName.AssetGenerateThumbnails, data: item.data });
        }
        break;
      }

      case JobName.PersonGenerateThumbnail: {
        const { personGroupId } = item.data;
        // a person belongs to the whole family, so every member hears about the new picture
        const family = await this.familyRepository.getAnyFamily();
        const recipients = family ? await this.familyRepository.getMemberIds(family.id) : [];
        for (const userId of recipients) {
          this.websocketRepository.clientSend('on_person_thumbnail', userId, personGroupId);
        }
        break;
      }

      case JobName.AssetEditThumbnailGeneration: {
        const asset = await this.assetRepository.getById(item.data.id);
        const edits = await this.assetEditRepository.getWithSyncInfo(item.data.id);

        if (asset) {
          // family fork: the motion file's id only while the owner can read it (it is theirs, or live with a readable still)
          let livePhotoVideoId = asset.livePhotoVideoId;
          if (livePhotoVideoId) {
            const unreadable = await this.familyRepository.getUnreadableMotionFiles([livePhotoVideoId]);
            if (unreadable.has(livePhotoVideoId) && unreadable.get(livePhotoVideoId) !== asset.ownerId) {
              livePhotoVideoId = null;
            }
          }
          // family fork: the owner's own bookmark, not the shared flag
          const isFavorite = isFamilyEnabled() ? await this.isBookmarked(asset.ownerId, asset.id) : asset.isFavorite;
          this.websocketRepository.clientSend('AssetEditReadyV2', asset.ownerId, {
            asset: {
              id: asset.id,
              ownerId: asset.ownerId,
              originalFileName: asset.originalFileName,
              thumbhash: asset.thumbhash ? hexOrBufferToBase64(asset.thumbhash) : null,
              checksum: hexOrBufferToBase64(asset.checksum),
              fileCreatedAt: asset.fileCreatedAt,
              fileModifiedAt: asset.fileModifiedAt,
              createdAt: asset.createdAt,
              localDateTime: asset.localDateTime,
              duration: asset.duration,
              type: asset.type,
              deletedAt: asset.deletedAt,
              isFavorite,
              visibility: asset.visibility,
              livePhotoVideoId,
              stackId: asset.stackId,
              libraryId: asset.libraryId,
              width: asset.width,
              height: asset.height,
              isEdited: asset.isEdited,
            },
            edit: edits,
          });
        }

        break;
      }

      case JobName.AssetGenerateThumbnails: {
        if (!item.data.notify && item.data.source !== 'upload') {
          break;
        }

        const [asset] = await this.assetRepository.getByIdsWithAllRelationsButStacks([item.data.id]);
        if (!asset) {
          this.logger.warn(`Could not find asset ${item.data.id} after generating thumbnails`);
          break;
        }

        const jobs: JobItem[] = [
          { name: JobName.SmartSearch, data: item.data },
          { name: JobName.AssetDetectFaces, data: item.data },
          { name: JobName.Ocr, data: item.data },
        ];

        if (asset.type === AssetType.Video) {
          jobs.push({ name: JobName.AssetEncodeVideo, data: item.data });
        }

        await this.jobRepository.queueAll(jobs);
        // family fork: every family member hears about a new upload. Both events are built from one final read taken
        // after the queueing and the recipient lookup: the photo as it is now, only if it is still live and listed,
        // with its motion file's id only while that file can be read
        const recipients = await getUploadRecipients(this.familyRepository, asset.ownerId);
        const final = await this.assetRepository.getForUploadEvent(asset.id);
        if (final) {
          // family fork: favorites are personal. The uploader's own tabs get their own bookmark; everyone else gets
          // false, never the uploader's choice (nor the flag stored on an older row)
          const ownerFavorite = isFamilyEnabled() ? final.ownerBookmarked : final.isFavorite;
          const peers = Array.isArray(recipients) ? recipients.filter((id) => id !== final.ownerId) : [];
          const audiences: { to: string | string[]; isFavorite: boolean }[] = [
            { to: final.ownerId, isFavorite: ownerFavorite },
            ...(peers.length > 0 ? [{ to: peers, isFavorite: false }] : []),
          ];
          const mapped = mapAsset(final);
          for (const audience of audiences) {
            this.websocketRepository.clientSend('on_upload_success', audience.to, {
              ...mapped,
              isFavorite: audience.isFavorite,
            });
          }
          if (final.exifInfo) {
            const exif = final.exifInfo;
            for (const audience of audiences) {
              this.websocketRepository.clientSend('AssetUploadReadyV2', audience.to, {
                // TODO remove `on_upload_success` and then modify the query to select only the required fields)
                asset: {
                  id: final.id,
                  ownerId: final.ownerId,
                  originalFileName: final.originalFileName,
                  thumbhash: final.thumbhash ? hexOrBufferToBase64(final.thumbhash) : null,
                  checksum: hexOrBufferToBase64(final.checksum),
                  fileCreatedAt: final.fileCreatedAt,
                  fileModifiedAt: final.fileModifiedAt,
                  createdAt: final.createdAt,
                  localDateTime: final.localDateTime,
                  duration: final.duration,
                  type: final.type,
                  deletedAt: final.deletedAt,
                  isFavorite: audience.isFavorite,
                  visibility: final.visibility,
                  livePhotoVideoId: final.livePhotoVideoId,
                  stackId: final.stackId,
                  libraryId: final.libraryId,
                  width: final.width,
                  height: final.height,
                  isEdited: final.isEdited,
                },
                exif: {
                  assetId: exif.assetId,
                  description: exif.description,
                  exifImageWidth: exif.exifImageWidth,
                  exifImageHeight: exif.exifImageHeight,
                  fileSizeInByte: exif.fileSizeInByte,
                  orientation: exif.orientation,
                  dateTimeOriginal: exif.dateTimeOriginal ? new Date(exif.dateTimeOriginal) : null,
                  modifyDate: exif.modifyDate ? new Date(exif.modifyDate) : null,
                  timeZone: exif.timeZone,
                  latitude: exif.latitude,
                  longitude: exif.longitude,
                  projectionType: exif.projectionType,
                  city: exif.city,
                  state: exif.state,
                  country: exif.country,
                  make: exif.make,
                  model: exif.model,
                  lensModel: exif.lensModel,
                  fNumber: exif.fNumber,
                  focalLength: exif.focalLength,
                  iso: exif.iso,
                  exposureTime: exif.exposureTime,
                  profileDescription: exif.profileDescription,
                  rating: exif.rating,
                  fps: exif.fps,
                },
              });
            }
          }
        }

        break;
      }

      case JobName.SmartSearch: {
        if (item.data.source === 'upload') {
          await this.jobRepository.queue({ name: JobName.AssetDetectDuplicates, data: item.data });
        }
        break;
      }

      // no default
    }
  }
}
