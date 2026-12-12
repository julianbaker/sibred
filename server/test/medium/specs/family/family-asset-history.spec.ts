/* eslint-disable unicorn/no-await-expression-member */
import { Kysely } from 'kysely';
import { AssetVisibility } from 'src/enum.js';
import { FamilyAssetHistoryService } from 'src/family/family-asset-history.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { OcrRepository } from 'src/repositories/ocr.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SharedLinkAssetRepository } from 'src/repositories/shared-link-asset.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetService } from 'src/services/asset.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

// A photo's edit history: who may read it and change edits back, and that uploads never overwrite a corrected date.

let defaultDatabase: Kysely<DB>;

const setup = () => {
  const assets = newMediumService(AssetService, {
    database: defaultDatabase,
    real: [
      AssetRepository,
      AssetEditRepository,
      AssetJobRepository,
      AlbumRepository,
      AccessRepository,
      FamilyRepository,
      SharedLinkAssetRepository,
      StackRepository,
      UserRepository,
    ],
    mock: [EventRepository, LoggingRepository, JobRepository, StorageRepository, OcrRepository, WebsocketRepository],
  });
  const history = newMediumService(FamilyAssetHistoryService, {
    database: defaultDatabase,
    real: [AssetRepository, FamilyRepository, UserRepository],
    mock: [LoggingRepository, JobRepository],
  });
  const family = newMediumService(FamilyService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      AlbumRepository,
      ClusterGroupRepository,
      FamilyRepository,
      PersonRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, EventRepository],
  });
  assets.ctx.getMock(JobRepository).queue.mockResolvedValue();
  assets.ctx.getMock(JobRepository).queueAll.mockResolvedValue();
  history.ctx.getMock(JobRepository).queue.mockResolvedValue();
  return { assets: assets.sut, history: history.sut, historyCtx: history.ctx, ctx: assets.ctx, family: family.sut };
};

type Setup = ReturnType<typeof setup>;

// an admin, a member who uploaded the photo, another member, a viewer and a member who then left
const newFamily = async ({ ctx, family }: Setup) => {
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: owner } = await ctx.newUser();
  const { user: other } = await ctx.newUser();
  const { user: viewer } = await ctx.newUser();
  const { user: former } = await ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await family.create(adminAuth, {});
  for (const [user, role] of [
    [owner, FamilyRole.Member],
    [other, FamilyRole.Member],
    [viewer, FamilyRole.Viewer],
    [former, FamilyRole.Member],
  ] as const) {
    await family.addMember(adminAuth, { userId: user.id, role });
  }
  const { asset } = await ctx.newAsset({ ownerId: owner.id });
  await ctx.newExif({
    assetId: asset.id,
    description: '',
    dateTimeOriginal: new Date('2015-06-01T12:00:00.000Z'),
    timeZone: 'UTC+0',
    latitude: 10,
    longitude: 20,
  });
  const auth = (user: { id: string }) => factory.auth({ user: user as any });
  return { admin, owner, other, viewer, former, asset, auth, adminAuth: auth(admin) };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  await defaultDatabase.deleteFrom('family').execute();
  await defaultDatabase.deleteFrom('partner').execute();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

const currentExif = (s: Setup, assetId: string) =>
  s.ctx.database.selectFrom('asset_exif').selectAll().where('assetId', '=', assetId).executeTakeFirstOrThrow();

const exifField = async (s: Setup, assetId: string, field: 'description' | 'lockedProperties' | 'dateTimeOriginal') => {
  const row = await currentExif(s, assetId);
  return row[field];
};

describe('who may read a photo’s edit history', () => {
  it('lets a family admin and the photo’s owner read it', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });

    for (const user of [f.admin, f.owner]) {
      const entries = await s.history.list(f.auth(user), f.asset.id);
      expect(entries).toEqual([
        expect.objectContaining({
          field: 'description',
          before: { description: '' },
          after: { description: 'Beach' },
          userId: f.other.id,
          userName: f.other.name,
          revertible: true,
        }),
      ]);
    }
  });

  it.each(['other', 'viewer', 'former'] as const)('refuses %s', async (who) => {
    const s = setup();
    const f = await newFamily(s);
    if (who === 'former') {
      await s.ctx.database.deleteFrom('family_member').where('userId', '=', f.former.id).execute();
    }
    await expect(s.history.list(f.auth(f[who]), f.asset.id)).rejects.toThrow('Only a family admin or the photo');
    await expect(s.history.revert(f.auth(f[who]), f.asset.id, { id: f.asset.id, field: 'date' })).rejects.toThrow(
      'Only a family admin or the photo',
    );
  });

  it('refuses the photo’s owner once they have left the family, and a user outside any family', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { user: stranger } = await s.ctx.newUser();
    await s.ctx.database.deleteFrom('family_member').where('userId', '=', f.owner.id).execute();
    await expect(s.history.list(f.auth(f.owner), f.asset.id)).rejects.toThrow('Only a family admin');
    await expect(s.history.list(f.auth(stranger), f.asset.id)).rejects.toThrow('Only a family admin');
    // the admin no longer sees a photo whose owner left
    await expect(s.history.list(f.adminAuth, f.asset.id)).rejects.toThrow('Only a family admin');
  });

  it.each([
    ['trashed', { deletedAt: new Date() }],
    ['locked', { visibility: AssetVisibility.Locked }],
    ['hidden', { visibility: AssetVisibility.Hidden }],
  ])('refuses everyone once the photo is %s', async (_, change) => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });
    await s.ctx.database.updateTable('asset').set(change).where('id', '=', f.asset.id).execute();

    for (const user of [f.admin, f.owner]) {
      await expect(s.history.list(f.auth(user), f.asset.id)).rejects.toThrow('Only a family admin');
    }
  });

  it('leaves the entries of a photo the family no longer shares out of the family-wide feed', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: second } = await s.ctx.newAsset({ ownerId: f.owner.id });
    await s.ctx.newExif({ assetId: second.id, description: '' });
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });
    await s.assets.update(f.auth(f.other), second.id, { description: 'Park' });
    await s.ctx.database.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', f.asset.id).execute();

    const feed = await s.family.getHistory(f.adminAuth, { take: 100, skip: 0 });
    const assetEntries = feed.filter((entry) => entry.entityType === 'asset');
    expect(assetEntries.map((entry) => entry.entityId)).toEqual([second.id]);
  });

  it('leaves out entries that only name a photo the family no longer shares: a deleted comment, a new cover', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset: second } = await s.ctx.newAsset({ ownerId: f.owner.id });
    const familyId = (await s.ctx.get(FamilyRepository).getMembership(f.admin.id))!.familyId;
    const entry = (assetId: string, kind: 'comment' | 'cover') => ({
      familyId,
      userId: f.admin.id,
      action: kind === 'comment' ? 'comment.delete' : 'person.update',
      entityType: kind === 'comment' ? 'comment' : 'person',
      entityId: null,
      before: kind === 'comment' ? { text: 'secret words', assetId, userId: f.other.id } : null,
      after: kind === 'cover' ? { cover: assetId } : null,
    });
    await s.ctx
      .get(FamilyRepository)
      .addHistoryMany([
        entry(f.asset.id, 'comment'),
        entry(f.asset.id, 'cover'),
        entry(second.id, 'comment'),
        entry(second.id, 'cover'),
      ]);
    await s.ctx.database.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', f.asset.id).execute();

    const feed = await s.family.getHistory(f.adminAuth, { take: 100, skip: 0 });
    const named = feed.filter((row) => row.entityType === 'comment' || row.after?.cover);
    expect(named).toHaveLength(2);
    expect(JSON.stringify(named)).not.toContain(f.asset.id);
    expect(JSON.stringify(named)).toContain(second.id);
  });
});

describe('listing', () => {
  it('lists changes newest first, with dates and places as values', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });
    await s.assets.update(f.auth(f.owner), f.asset.id, { dateTimeOriginal: '2016-07-02T08:30:00.000+02:00' });
    await s.assets.updateAll(f.auth(f.admin), { ids: [f.asset.id], latitude: 48.85, longitude: 2.35 });

    const entries = await s.history.list(f.adminAuth, f.asset.id);
    expect(entries.map((entry) => entry.field)).toEqual(['place', 'date', 'description']);
    expect(entries[0]).toMatchObject({
      before: { latitude: 10, longitude: 20 },
      after: { latitude: 48.85, longitude: 2.35 },
    });
    expect(entries[1]).toMatchObject({
      before: { dateTimeOriginal: '2015-06-01T12:00:00.000Z', timeZone: 'UTC+0' },
      after: { dateTimeOriginal: '2016-07-02T06:30:00.000Z', timeZone: 'UTC+2' },
      userId: f.owner.id,
    });
  });

  it('records a bulk shift of the date with its before and after', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.updateAll(f.auth(f.other), { ids: [f.asset.id], dateTimeRelative: 90 });

    const [entry] = await s.history.list(f.adminAuth, f.asset.id);
    expect(entry).toMatchObject({
      field: 'date',
      before: { dateTimeOriginal: '2015-06-01T12:00:00.000Z' },
      after: { dateTimeOriginal: '2015-06-01T13:30:00.000Z' },
    });
  });

  it('is empty for a photo nobody changed', async () => {
    const s = setup();
    const f = await newFamily(s);
    await expect(s.history.list(f.adminAuth, f.asset.id)).resolves.toEqual([]);
  });
});

describe('changing an edit back', () => {
  it('puts the old value back, records it, and the revert can itself be reverted', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });
    const [edit] = await s.history.list(f.auth(f.owner), f.asset.id);

    await s.history.revert(f.auth(f.owner), f.asset.id, { id: edit.id, field: 'description' });
    expect(await exifField(s, f.asset.id, 'description')).toBe('');

    const afterRevert = await s.history.list(f.adminAuth, f.asset.id);
    expect(afterRevert).toHaveLength(2);
    expect(afterRevert[0]).toMatchObject({
      before: { description: 'Beach' },
      after: { description: '' },
      userId: f.owner.id,
      revertible: true,
    });
    expect(afterRevert[1].revertible).toBe(false);

    await s.history.revert(f.adminAuth, f.asset.id, { id: afterRevert[0].id, field: 'description' });
    expect(await exifField(s, f.asset.id, 'description')).toBe('Beach');
  });

  it('puts the date, its time zone and the place back exactly', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { dateTimeOriginal: '2016-07-02T08:30:00.000+02:00' });
    await s.assets.update(f.auth(f.other), f.asset.id, { latitude: 1, longitude: 2 });
    const entries = await s.history.list(f.adminAuth, f.asset.id);

    await s.history.revert(f.adminAuth, f.asset.id, { id: entries[0].id, field: 'place' });
    await s.history.revert(f.adminAuth, f.asset.id, { id: entries[1].id, field: 'date' });

    expect(await currentExif(s, f.asset.id)).toMatchObject({
      dateTimeOriginal: new Date('2015-06-01T12:00:00.000Z'),
      timeZone: 'UTC+0',
      latitude: 10,
      longitude: 20,
    });
    // it goes through the same lock and sidecar path as any edit, so a re-extraction keeps it
    expect(await exifField(s, f.asset.id, 'lockedProperties')).toEqual(
      expect.arrayContaining(['dateTimeOriginal', 'timeZone', 'latitude', 'longitude']),
    );
    expect(s.historyCtx.getMock(JobRepository).queue).toHaveBeenCalledWith({
      name: 'SidecarWrite',
      data: { id: f.asset.id },
    });
  });

  it('refuses with 409 when the value changed again, and allows it once the newer change is undone', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });
    await s.assets.update(f.auth(f.admin), f.asset.id, { description: 'Beach day' });
    const [newer, older] = await s.history.list(f.adminAuth, f.asset.id);
    expect(older.revertible).toBe(false);

    await expect(
      s.history.revert(f.adminAuth, f.asset.id, { id: older.id, field: 'description' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await exifField(s, f.asset.id, 'description')).toBe('Beach day');

    await s.history.revert(f.adminAuth, f.asset.id, { id: newer.id, field: 'description' });
    await s.history.revert(f.adminAuth, f.asset.id, { id: older.id, field: 'description' });
    expect(await exifField(s, f.asset.id, 'description')).toBe('');
  });

  it('refuses a member who does not own the photo, and an unknown change', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { description: 'Beach' });
    const [edit] = await s.history.list(f.adminAuth, f.asset.id);

    await expect(s.history.revert(f.auth(f.other), f.asset.id, { id: edit.id, field: 'description' })).rejects.toThrow(
      'Only a family admin',
    );
    await expect(
      s.history.revert(f.adminAuth, f.asset.id, { id: f.asset.id, field: 'description' }),
    ).rejects.toMatchObject({ status: 404 });
    // a change is revertible only as the field it recorded
    await expect(s.history.revert(f.adminAuth, f.asset.id, { id: edit.id, field: 'place' })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('does not let a viewer who owns the photo change it', async () => {
    const s = setup();
    const f = await newFamily(s);
    const { asset } = await s.ctx.newAsset({ ownerId: f.viewer.id });
    await s.ctx.newExif({ assetId: asset.id, description: '' });
    await s.assets.update(f.auth(f.other), asset.id, { description: 'Beach' });
    const [edit] = await s.history.list(f.auth(f.viewer), asset.id);

    await expect(s.history.revert(f.auth(f.viewer), asset.id, { id: edit.id, field: 'description' })).rejects.toThrow(
      'Viewers cannot change photos',
    );
  });
});

describe('uploads and metadata never overwrite a corrected date', () => {
  it('keeps a corrected date when the file is read again before its sidecar is written', async () => {
    const s = setup();
    const f = await newFamily(s);
    await s.assets.update(f.auth(f.other), f.asset.id, { dateTimeOriginal: '2016-07-02T08:30:00.000+02:00' });

    // what a re-extraction of the file does while the date is still locked: exif is skipped
    await s.ctx.get(AssetRepository).upsertExif({
      exif: { assetId: f.asset.id, dateTimeOriginal: new Date('2001-01-01T00:00:00.000Z'), timeZone: null },
      lockedPropertiesBehavior: 'skip',
    });
    expect(await exifField(s, f.asset.id, 'dateTimeOriginal')).toEqual(new Date('2016-07-02T06:30:00.000Z'));
  });
});
