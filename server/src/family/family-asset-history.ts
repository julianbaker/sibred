import { FAMILY_HISTORY_FIELDS } from 'src/family/family-asset-history.dto.js';

export type HistoryField = (typeof FAMILY_HISTORY_FIELDS)[number];
type Values = Record<string, unknown>;

/** The recorded keys that make up each field a person sees. */
export const FIELD_KEYS: Record<HistoryField, string[]> = {
  description: ['description'],
  date: ['dateTimeOriginal', 'timeZone'],
  place: ['latitude', 'longitude'],
};

/** A field is listed only when the change recorded both what it was and what it became. */
export const fieldValues = (field: HistoryField, before: Values | null, after: Values | null) => {
  const keys = FIELD_KEYS[field];
  if (!before || !after) {
    return;
  }
  // a date is listed by its instant: a bare time zone entry always comes with one
  const anchor = field === 'place' ? keys.filter((key) => key in after) : [keys[0]];
  if (anchor.length === 0 || anchor.some((key) => !(key in after && key in before))) {
    return;
  }
  const pickKeys = (source: Values) =>
    Object.fromEntries(
      keys.filter((key) => key in source && key in before && key in after).map((key) => [key, source[key]]),
    );
  return { before: pickKeys(before), after: pickKeys(after) };
};

export const fieldsOf = (before: Values | null, after: Values | null): HistoryField[] =>
  FAMILY_HISTORY_FIELDS.filter((field) => fieldValues(field, before, after));

const instant = (value: unknown) => {
  const time = new Date(value as string).getTime();
  return Number.isNaN(time) ? value : time;
};

const same = (key: string, a: unknown, b: unknown) => {
  if (key === 'description') {
    return (a ?? '') === (b ?? '');
  }
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  return key === 'dateTimeOriginal' ? instant(a) === instant(b) : a === b;
};

/** True when the photo's current values are the ones in `values` (compared key by key). */
export const matchesCurrent = (values: Values, current: Values) =>
  Object.entries(values).every(([key, value]) => same(key, value, current[key]));
