import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthDto, isMetadataHidden } from 'src/dtos/auth.dto.js';
import { TimeBucketAssetDto, TimeBucketDto, TimeBucketsResponseDto } from 'src/dtos/time-bucket.dto.js';
import { AssetVisibility, Permission } from 'src/enum.js';
import { getFamilyUploaderIds, isPersonalList } from 'src/family/family-scope.js';
import { TimeBucketOptions } from 'src/repositories/asset.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { requireElevatedPermission } from 'src/utils/access.js';

@Injectable()
export class TimelineService extends BaseService {
  async getTimeBuckets(auth: AuthDto, dto: TimeBucketDto): Promise<TimeBucketsResponseDto[]> {
    await this.timeBucketChecks(auth, dto);
    const timeBucketOptions = await this.buildTimeBucketOptions(auth, dto);
    return await this.assetRepository.getTimeBuckets(timeBucketOptions, auth);
  }

  // pre-jsonified response
  async getTimeBucket(auth: AuthDto, dto: TimeBucketAssetDto): Promise<string> {
    await this.timeBucketChecks(auth, dto);
    const timeBucketOptions = await this.buildTimeBucketOptions(auth, { ...dto });

    // TODO: use id cursor for pagination
    const bucket = await this.assetRepository.getTimeBucket(dto.timeBucket, timeBucketOptions, auth);
    return bucket.assets;
  }

  private async buildTimeBucketOptions(auth: AuthDto, dto: TimeBucketDto): Promise<TimeBucketOptions> {
    const { userId, ...options } = dto;
    let userIds: string[] | undefined;

    if (userId) {
      userIds = [userId];
    } else if (dto.albumId) {
      // another member's trashed, Hidden and Locked photos in a published album are theirs alone
      const personal =
        dto.isTrashed || dto.visibility === AssetVisibility.Hidden || dto.visibility === AssetVisibility.Locked;
      userIds = personal ? [auth.user.id] : undefined;
    } else {
      // family fork: the timeline is the family's: every member's photos. Locked, Hidden, Archive and trashed
      // lists hold only your own.
      userIds = isPersonalList(dto) ? [auth.user.id] : await getFamilyUploaderIds(this.familyRepository, auth.user.id);
    }

    return { ...options, userIds };
  }

  private async timeBucketChecks(auth: AuthDto, dto: TimeBucketDto) {
    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    if (dto.albumId) {
      await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [dto.albumId] });
    }

    // refuses shared links (they need an album); `userId` narrows to one uploader in your family
    if (!dto.albumId) {
      await this.requireAccess({ auth, permission: Permission.TimelineRead, ids: [dto.userId ?? auth.user.id] });
    }
    // the standalone Archive list is your own; inside an album another uploader's archived photos are readable
    const ownArchiveOnly = !dto.albumId || dto.visibility !== AssetVisibility.Archive || !!dto.isTrashed;
    if (dto.userId && dto.userId !== auth.user.id && isPersonalList(dto) && ownArchiveOnly) {
      throw new BadRequestException('Locked, hidden, archived and trashed assets can only be requested for yourself');
    }

    if (dto.tagId) {
      await this.requireAccess({ auth, permission: Permission.TagRead, ids: [dto.tagId] });
    }

    if (isMetadataHidden(auth)) {
      dto.withCoordinates = false;
    }
  }
}
