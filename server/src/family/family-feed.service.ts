import { BadRequestException, Injectable } from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  FamilyFeedItemDto,
  FamilyFeedPhotosQueryDto,
  FamilyFeedPhotosResponseDto,
  FamilyFeedQueryDto,
  FamilyFeedResponseDto,
} from 'src/family/family-feed.dto.js';
import { requireFamilyRole } from 'src/family/family-membership.js';
import { FeedAlbumRow, FeedCommentRow, FeedCursor, FeedPhotoGroupRow } from 'src/family/family.repository.js';
import { BaseService } from 'src/services/base.service.js';

// the repository's timestamp text: microsecond precision, UTC
const FEED_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

const encodeCursor = ({ at, id }: FeedCursor) => Buffer.from(JSON.stringify([at, id])).toString('base64url');

const decodeCursor = (value: string): FeedCursor => {
  try {
    const [at, id] = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (typeof at === 'string' && FEED_TIMESTAMP.test(at) && typeof id === 'string') {
      return { at, id };
    }
  } catch {
    // falls through
  }
  throw new BadRequestException('Invalid cursor');
};

/**
The family feed: photo groups, comment posts (a photo's comments of one day) and published albums merged newest first. All are paged by the same key
(time, id): each source returns its next `size + 1` items older than the cursor, the merge keeps the
newest `size`, and the cursor is the last kept item. A photo group is one row of its source (grouping
happens before paging), so a group is never split across pages or repeated.
*/
@Injectable()
export class FamilyFeedService extends BaseService {
  async getFeed(auth: AuthDto, dto: FamilyFeedQueryDto): Promise<FamilyFeedResponseDto> {
    const { familyId } = await requireFamilyRole(this.familyRepository, auth);
    const before = dto.before ? decodeCursor(dto.before) : undefined;
    const limit = dto.size + 1;

    const [groups, comments, albums] = await Promise.all([
      this.familyRepository.getFeedPhotoGroups(familyId, { timeZone: dto.timeZone, now: new Date(), limit, before }),
      this.familyRepository.getFeedComments(familyId, { timeZone: dto.timeZone, limit, before }),
      this.familyRepository.getFeedAlbums(familyId, { limit, before }),
    ]);

    const rows = [
      ...groups.map((row) => ({ cursor: { at: row.cursorAt, id: row.id }, item: toPhotos(row) })),
      ...comments.map((row) => ({ cursor: { at: row.cursorAt, id: row.id }, item: toComment(row) })),
      ...albums.map((row) => ({ cursor: { at: row.cursorAt, id: row.id }, item: toAlbum(row) })),
    ].sort((a, b) => b.cursor.at.localeCompare(a.cursor.at) || (a.cursor.id < b.cursor.id ? 1 : -1));

    const page = rows.slice(0, dto.size);
    return {
      items: page.map(({ item }) => item),
      nextCursor: rows.length > dto.size ? encodeCursor(page.at(-1)!.cursor) : null,
    };
  }

  /** Every photo of a photos item, for one bigger than the item names (FEED_ITEM_ASSET_CAP). */
  async getFeedPhotos(auth: AuthDto, dto: FamilyFeedPhotosQueryDto): Promise<FamilyFeedPhotosResponseDto> {
    const { familyId } = await requireFamilyRole(this.familyRepository, auth);
    if (dto.from > dto.to) {
      throw new BadRequestException('from must not be after to');
    }
    return this.familyRepository.getFeedGroupPhotos(familyId, dto);
  }
}

const toPhotos = (row: FeedPhotoGroupRow): FamilyFeedItemDto => ({
  type: 'photos',
  id: row.id,
  userId: row.userId,
  userName: row.userName,
  createdAt: row.createdAt,
  assetIds: row.assetIds,
  durations: row.durations,
  count: row.count,
  videoCount: row.videoCount,
  startedAt: row.startedAt,
});

const toComment = (row: FeedCommentRow): FamilyFeedItemDto => ({
  type: 'comment',
  id: row.id,
  userId: row.userId,
  userName: row.userName,
  createdAt: row.createdAt,
  text: row.text,
  assetId: row.assetId,
  startedAt: row.startedAt,
  commentCount: row.commentCount,
  commenters: row.commenters,
});

const toAlbum = (row: FeedAlbumRow): FamilyFeedItemDto => ({
  type: 'album',
  id: row.id,
  albumId: row.id,
  userId: row.userId,
  userName: row.userName,
  createdAt: row.createdAt,
  albumName: row.albumName,
  coverAssetId: row.coverAssetId,
  count: row.count,
});
