import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { isoDatetimeToDate } from 'src/validation.js';

export const FEED_DEFAULT_SIZE = 20;
export const FEED_MAX_SIZE = 50;
/** Photos named in one feed item; the item's `count` still says how many there are in all. */
export const FEED_ITEM_ASSET_CAP = 50;

const isTimeZone = (value: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

const FamilyFeedQuerySchema = z
  .object({
    before: z
      .string()
      .max(200)
      .optional()
      .describe('Cursor from the previous page (`nextCursor`); omit for the first page'),
    size: z.coerce.number().int().min(1).max(FEED_MAX_SIZE).default(FEED_DEFAULT_SIZE).describe('Number of items'),
    timeZone: z
      .string()
      .max(64)
      .refine(isTimeZone, 'Invalid time zone')
      .default('UTC')
      .describe('IANA time zone of the viewer; decides which uploads are from today'),
  })
  .meta({ id: 'FamilyFeedQueryDto' });

const FamilyFeedItemTypeSchema = z
  .enum(['photos', 'comment', 'album'])
  .describe('Feed item type')
  .meta({ id: 'FamilyFeedItemType' });

const FamilyFeedCommenterSchema = z
  .object({
    userId: z.uuid().nullable().describe('Null once the commenter’s account is gone'),
    userName: z.string().nullable(),
  })
  .meta({ id: 'FamilyFeedCommenterDto' });

const durations = z
  .array(z.number().int().nullable())
  .describe('Per photo of `assetIds`, in the same order: a video’s length in milliseconds, or null for a photo');

// Ids come from family tables (uuid v7), so any uuid version is accepted
const FamilyFeedItemSchema = z
  .object({
    type: FamilyFeedItemTypeSchema,
    id: z
      .string()
      .describe(
        'Item id: the uploader and the start of a photos group (stable), a comment post’s latest comment id, or an album’s id',
      ),
    userId: z
      .uuid()
      .nullable()
      .describe(
        'Who uploaded, wrote the latest comment, or published the album (null once a commenter’s account is gone)',
      ),
    userName: z.string().nullable(),
    createdAt: isoDatetimeToDate.describe(
      'When the item happened: the latest upload in a group, the latest comment, or when the album was published',
    ),
    assetIds: z.array(z.uuid()).optional().describe('Photos: the group’s photos, newest first (capped; see `count`)'),
    durations: durations.optional(),
    count: z
      .number()
      .int()
      .optional()
      .describe('Photos: how many photos and videos the group has in all. Album: how many photos and videos it has'),
    videoCount: z.number().int().optional().describe('Photos: how many of `count` are videos'),
    startedAt: isoDatetimeToDate
      .optional()
      .describe('Photos: the first upload in the group. Comment: the post’s first comment'),
    text: z.string().optional().describe('Comment: the latest comment’s text'),
    assetId: z.uuid().optional().describe('Comment: the photo the comments are on'),
    commentCount: z.number().int().optional().describe('Comment: how many comments the post holds (that day’s)'),
    albumId: z.uuid().optional().describe('Album: the published album (also the item’s `id`)'),
    albumName: z.string().optional().describe('Album: its name'),
    coverAssetId: z.uuid().optional().describe('Album: a photo to show as the cover'),
    commenters: z
      .array(FamilyFeedCommenterSchema)
      .optional()
      .describe('Comment: who wrote the post’s comments, each once, latest first'),
  })
  .meta({ id: 'FamilyFeedItemDto' });

const FamilyFeedResponseSchema = z
  .object({
    items: z.array(FamilyFeedItemSchema).describe('Newest first'),
    nextCursor: z.string().nullable().describe('Pass as `before` for the next page; null at the end'),
  })
  .meta({ id: 'FamilyFeedResponseDto' });

const FamilyFeedPhotosQuerySchema = z
  .object({
    userId: z.uuid().describe('The uploader: the photos item’s `userId`'),
    from: isoDatetimeToDate.describe('The photos item’s `startedAt`'),
    to: isoDatetimeToDate.describe('The photos item’s `createdAt`'),
  })
  .meta({ id: 'FamilyFeedPhotosQueryDto' });

const FamilyFeedPhotosResponseSchema = z
  .object({
    assetIds: z.array(z.uuid()).describe('Every photo of the item, newest first'),
    durations,
  })
  .meta({ id: 'FamilyFeedPhotosResponseDto' });

export class FamilyFeedQueryDto extends createZodDto(FamilyFeedQuerySchema) {}
export class FamilyFeedPhotosQueryDto extends createZodDto(FamilyFeedPhotosQuerySchema) {}
export class FamilyFeedPhotosResponseDto extends createZodDto(FamilyFeedPhotosResponseSchema) {}
export class FamilyFeedItemDto extends createZodDto(FamilyFeedItemSchema) {}
export class FamilyFeedResponseDto extends createZodDto(FamilyFeedResponseSchema) {}
