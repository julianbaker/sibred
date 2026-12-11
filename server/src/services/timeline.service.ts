import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthDto, isMetadataHidden } from 'src/dtos/auth.dto.js';
import { TimeBucketAssetDto, TimeBucketDto, TimeBucketsResponseDto } from 'src/dtos/time-bucket.dto.js';
import { AssetVisibility, Permission } from 'src/enum.js';
import { getFamilyUploaderIds } from 'src/family/family-scope.js';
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
    } else if (!dto.albumId) {
      // family fork: the timeline is the family's: every member's photos. Locked and trashed photos are the
      // uploader's alone, so those lists hold only your own.
      userIds =
        dto.visibility === AssetVisibility.Locked || dto.isTrashed
          ? [auth.user.id]
          : await getFamilyUploaderIds(this.familyRepository, auth.user.id);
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
    if (dto.userId && dto.userId !== auth.user.id && (dto.visibility === AssetVisibility.Locked || dto.isTrashed)) {
      throw new BadRequestException('Locked and trashed assets can only be requested for yourself');
    }

    if (dto.tagId) {
      await this.requireAccess({ auth, permission: Permission.TagRead, ids: [dto.tagId] });
    }

    if (isMetadataHidden(auth)) {
      dto.withCoordinates = false;
    }
  }
}
