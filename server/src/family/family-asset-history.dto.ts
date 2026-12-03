import { createZodDto } from 'nestjs-zod';
import z from 'zod';
import { isoDatetimeToDate } from 'src/validation.js';

export const FAMILY_HISTORY_FIELDS = ['description', 'date', 'place'] as const;

const FieldSchema = z
  .enum(FAMILY_HISTORY_FIELDS)
  .describe('What was changed: the caption, the date and time (with its time zone), or the place')
  .meta({ id: 'FamilyAssetHistoryField' });

const ValuesSchema = z
  .object({
    description: z.string().nullable().optional().describe('Caption'),
    dateTimeOriginal: z.string().nullable().optional().describe('Date and time, ISO 8601 (UTC)'),
    timeZone: z.string().nullable().optional().describe('Time zone of the date and time'),
    latitude: z.number().meta({ format: 'double' }).nullable().optional(),
    longitude: z.number().meta({ format: 'double' }).nullable().optional(),
  })
  .meta({ id: 'FamilyAssetHistoryValuesDto' });

const FamilyAssetHistoryEntrySchema = z
  .object({
    id: z.uuidv4().describe('The recorded change; send it with `field` to change it back'),
    field: FieldSchema,
    before: ValuesSchema.describe('The values before the change (only the keys of this field)'),
    after: ValuesSchema.describe('The values after the change'),
    userId: z.uuidv4().nullable().describe('Who made the change (null once their account is gone)'),
    userName: z.string().nullable(),
    createdAt: isoDatetimeToDate,
    revertible: z
      .boolean()
      .describe('True while the photo still has the value this change set, so it can be changed back'),
  })
  .meta({ id: 'FamilyAssetHistoryEntryDto' });

const FamilyAssetHistoryRevertSchema = z
  .object({
    id: z.uuidv4().describe('The recorded change to change back'),
    field: FieldSchema,
  })
  .meta({ id: 'FamilyAssetHistoryRevertDto' });

export class FamilyAssetHistoryEntryDto extends createZodDto(FamilyAssetHistoryEntrySchema) {}
export class FamilyAssetHistoryRevertDto extends createZodDto(FamilyAssetHistoryRevertSchema) {}
