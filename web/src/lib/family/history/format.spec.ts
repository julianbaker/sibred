import { canSeeHistory, fieldName, valueText, whoAndWhen } from '#lib/family/history/format.ts';
import { FamilyAssetHistoryField } from '@immich/sdk';

describe('fieldName', () => {
  it('names each field in plain words', () => {
    expect(fieldName(FamilyAssetHistoryField.Description)).toBe('Caption');
    expect(fieldName(FamilyAssetHistoryField.Date)).toBe('Date');
    expect(fieldName(FamilyAssetHistoryField.Place)).toBe('Place');
  });
});

describe('valueText', () => {
  it('shows a caption, or says there is none', () => {
    expect(valueText(FamilyAssetHistoryField.Description, { description: '  Beach  ' })).toBe('Beach');
    expect(valueText(FamilyAssetHistoryField.Description, { description: '  ' })).toBe('No Caption');
    expect(valueText(FamilyAssetHistoryField.Description, {})).toBe('No Caption');
  });

  it('shows a place as coordinates, or says there is none', () => {
    expect(valueText(FamilyAssetHistoryField.Place, { latitude: 48.85661, longitude: 2.35222 })).toBe(
      '48.8566, 2.3522',
    );
    expect(valueText(FamilyAssetHistoryField.Place, { latitude: null, longitude: null })).toBe('No Place');
    expect(valueText(FamilyAssetHistoryField.Place, { latitude: 0, longitude: 0 })).toBe('0.0000, 0.0000');
  });

  it('shows a date in the photo’s own wall-clock time', () => {
    const iso = '2015-06-01T10:00:00.000Z';
    const utc = valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: iso, timeZone: 'UTC' });
    expect(utc).toContain('2015');
    expect(utc).toMatch(/10:00/);
    const plusTwo = valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: iso, timeZone: 'UTC+2' });
    expect(plusTwo).toMatch(/12:00/);
    const minus = valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: iso, timeZone: 'UTC-5:30' });
    expect(minus).toMatch(/4:30/);
  });

  it('uses a named zone, and the photo’s zone when the entry has none', () => {
    const iso = '2015-06-01T10:00:00.000Z';
    expect(valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: iso, timeZone: 'Europe/Paris' })).toMatch(
      /12:00/,
    );
    expect(valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: iso }, 'Europe/Paris')).toMatch(/12:00/);
    expect(valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: iso, timeZone: 'Not/AZone' })).toMatch(/10:00/);
  });

  it('says there is no date, and keeps an unreadable one as it is', () => {
    expect(valueText(FamilyAssetHistoryField.Date, {})).toBe('No Date');
    expect(valueText(FamilyAssetHistoryField.Date, { dateTimeOriginal: 'soon' })).toBe('soon');
  });
});

describe('whoAndWhen', () => {
  it('names who changed it, or says someone', () => {
    expect(whoAndWhen({ userName: 'Julian', createdAt: '2026-12-03T14:14:00.000Z' })).toMatch(/^Julian, .*2026/);
    expect(whoAndWhen({ userName: null, createdAt: '2026-12-03T14:14:00.000Z' })).toMatch(/^Someone, /);
  });
});

describe('canSeeHistory', () => {
  it('is for family admins and the photo’s owner', () => {
    expect(canSeeHistory(true, 'a', 'b')).toBe(true);
    expect(canSeeHistory(false, 'b', 'b')).toBe(true);
    expect(canSeeHistory(false, 'a', 'b')).toBe(false);
    expect(canSeeHistory(false, undefined, 'b')).toBe(false);
  });
});
