import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { isoDatetimeToDate } from 'src/validation.js';

const FamilyAlbumEditorsSchema = z
  .object({
    userIds: z
      .array(z.uuid())
      .max(200)
      .default([])
      .describe('The family members who can edit the album: add photos, remove the ones they added, comment'),
  })
  .meta({ id: 'FamilyAlbumEditorsDto' });

const FamilyAlbumEditorParamSchema = z.object({ id: z.uuidv4(), userId: z.uuidv4() });

export class FamilyAlbumEditorParamDto extends createZodDto(FamilyAlbumEditorParamSchema) {}

const FamilyAlbumSchema = z
  .object({
    albumId: z.uuid(),
    ownerId: z.uuid(),
    isOwner: z.boolean().describe('Only the owner renames, publishes, makes private, picks editors and deletes'),
    published: z.boolean().describe('Shared with the whole family; false means only the owner has it'),
    publishedAt: isoDatetimeToDate.nullable(),
    publishedBy: z.uuid().nullable(),
    editorIds: z.array(z.uuid()).describe('Who can edit (not the owner); empty while the album is private'),
    canAdd: z.boolean().describe('You can add photos: you own the album, or you are an editor of a published one'),
    canRemoveAny: z.boolean().describe('You can remove any photo: you own the album'),
    removableAssetIds: z
      .array(z.uuid())
      .describe('Photos you may remove although you do not own the album: the ones you added, still in it'),
  })
  .meta({ id: 'FamilyAlbumResponseDto' });

const FamilyAlbumSummarySchema = z
  .object({
    albumId: z.uuid(),
    ownerId: z.uuid(),
    isOwner: z.boolean(),
    published: z.boolean(),
    publishedAt: isoDatetimeToDate.nullable(),
    canAdd: z.boolean(),
  })
  .meta({ id: 'FamilyAlbumSummaryDto' });

export class FamilyAlbumEditorsDto extends createZodDto(FamilyAlbumEditorsSchema) {}
export class FamilyAlbumResponseDto extends createZodDto(FamilyAlbumSchema) {}
export class FamilyAlbumSummaryDto extends createZodDto(FamilyAlbumSummarySchema) {}
