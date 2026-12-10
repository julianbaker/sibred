// family fork: how an edit-history entry reads (P144; the iPhone app's lib/edit-history.ts, same wording)
import {
  FamilyAssetHistoryField,
  type FamilyAssetHistoryEntryDto,
  type FamilyAssetHistoryValuesDto,
} from '@immich/sdk';

/** The change's field in plain words. */
export const fieldName = (field: FamilyAssetHistoryField) =>
  ({
    [FamilyAssetHistoryField.Description]: 'Caption',
    [FamilyAssetHistoryField.Date]: 'Date',
    [FamilyAssetHistoryField.Place]: 'Place',
  })[field];

/** "UTC+2" or "UTC-5:30" (how the server keeps a fixed offset) as minutes; null for a named zone or none. */
const fixedOffset = (timeZone: string) => {
  const match = /^UTC([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(timeZone);
  return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0)) : null;
};

/** The photo's wall-clock time, as the Info panel shows it: "Jun 1, 2015, 12:00 PM". */
const formatInstant = (iso: string, timeZone: string | null | undefined) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const offset = timeZone ? fixedOffset(timeZone) : null;
  const options = { dateStyle: 'medium', timeStyle: 'short' } as const;
  if (offset !== null) {
    return new Date(date.getTime() + offset * 60_000).toLocaleString(undefined, { ...options, timeZone: 'UTC' });
  }
  try {
    return date.toLocaleString(undefined, { ...options, timeZone: timeZone || 'UTC' });
  } catch {
    return date.toLocaleString(undefined, { ...options, timeZone: 'UTC' });
  }
};

/** One side of a change ("before" or "after") as text. */
export const valueText = (
  field: FamilyAssetHistoryField,
  values: FamilyAssetHistoryValuesDto,
  fallbackTimeZone?: string | null,
) => {
  if (field === FamilyAssetHistoryField.Description) {
    return values.description?.trim() || 'No Caption';
  }
  if (field === FamilyAssetHistoryField.Date) {
    return values.dateTimeOriginal
      ? formatInstant(values.dateTimeOriginal, values.timeZone ?? fallbackTimeZone)
      : 'No Date';
  }
  const { latitude, longitude } = values;
  return typeof latitude === 'number' && typeof longitude === 'number'
    ? `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`
    : 'No Place';
};

/** "Julian, Dec 3, 2026, 2:14 PM". */
export const whoAndWhen = (entry: Pick<FamilyAssetHistoryEntryDto, 'userName' | 'createdAt'>) =>
  `${entry.userName ?? 'Someone'}, ${new Date(entry.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;

/** Whether the person may see a photo's edit history: family admins and the photo's owner. */
export const canSeeHistory = (isAdmin: boolean, userId: string | undefined, ownerId: string) =>
  isAdmin || userId === ownerId;
