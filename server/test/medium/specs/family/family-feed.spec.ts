import { UnauthorizedException } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import request from 'supertest';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { FamilyFeedController } from 'src/family/family-feed.controller.js';
import { FamilyFeedService } from 'src/family/family-feed.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { ControllerContext, controllerSetup, getKyselyDB } from 'test/utils.js';

// The family feed, through the HTTP layer (request validation, auth guard and response serialization)
// with a real service and database. Family tables use uuid v7 ids, which the response must carry.

// 15:00 UTC on 2026-12-03 is 07:00 in Los Angeles
const NOW = new Date('2026-12-03T15:00:00.000Z');
const at = (iso: string) => new Date(iso);

let defaultDatabase: Kysely<DB>;
let http: ControllerContext;
let setup: ReturnType<typeof newSetup>;

const newSetup = () => {
  const feed = newMediumService(FamilyFeedService, {
    database: defaultDatabase,
    real: [FamilyRepository, UserRepository],
    mock: [LoggingRepository],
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
  return { feed: feed.sut, ctx: feed.ctx, family: family.sut };
};

// an admin, two members (ann, bob), a viewer, and a member who left
const newFamily = async () => {
  const { ctx, family } = setup;
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: ann } = await ctx.newUser({ name: 'Ann' });
  const { user: bob } = await ctx.newUser({ name: 'Bob' });
  const { user: viewer } = await ctx.newUser();
  const { user: former } = await ctx.newUser({ name: 'Former' });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } as any });
  await family.create(adminAuth, {});
  for (const [user, role] of [
    [ann, FamilyRole.Member],
    [bob, FamilyRole.Member],
    [viewer, FamilyRole.Viewer],
    [former, FamilyRole.Member],
  ] as const) {
    await family.addMember(adminAuth, { userId: user.id, role });
  }
  return { admin, ann, bob, viewer, former };
};

const upload = async (ownerId: string, iso: string, extra: Record<string, unknown> = {}) => {
  const { asset } = await setup.ctx.newAsset({ ownerId, createdAt: at(iso), ...extra });
  return asset.id;
};

const comment = async (familyId: string, assetId: string, userId: string, text: string, iso: string) => {
  const row = await defaultDatabase
    .insertInto('family_comment')
    .values({ familyId, assetId, userId, text, createdAt: at(iso) })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
};

const familyIdOf = async (userId: string) => {
  const row = await defaultDatabase
    .selectFrom('family_member')
    .select('familyId')
    .where('userId', '=', userId)
    .executeTakeFirstOrThrow();
  return row.familyId;
};

const getFeed = (user: { id: string }, query: Record<string, string | number> = {}) => {
  http.authenticate.mockResolvedValue(factory.auth({ user: user as any }));
  return request(http.getHttpServer()).get('/family/feed').query(query);
};

const feedBody = async (user: { id: string }, query: Record<string, string | number> = {}) => {
  const { body } = await getFeed(user, query);
  return body;
};

const itemsOf = async (user: { id: string }, query: Record<string, string | number> = {}) => {
  const body = await feedBody(user, query);
  return body.items;
};

// every page of the feed, following nextCursor
const getAllPages = async (user: { id: string }, size: number, extra: Record<string, string> = {}) => {
  const items: any[] = [];
  let before: string | undefined;
  for (let page = 0; page < 100; page++) {
    const { status, body } = await getFeed(user, { size, ...extra, ...(before && { before }) });
    expect(status).toBe(200);
    expect(body.items.length).toBeLessThanOrEqual(size);
    items.push(...body.items);
    if (!body.nextCursor) {
      return items;
    }
    before = body.nextCursor;
  }
  throw new Error('the feed never ended');
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
  setup = newSetup();
  http = await controllerSetup(FamilyFeedController, [{ provide: FamilyFeedService, useValue: setup.feed }]);
  return () => http.close();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  http.reset();
  await defaultDatabase.deleteFrom('family').execute();
  await defaultDatabase.deleteFrom('partner').execute();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe('GET /family/feed', () => {
  describe('grouping', () => {
    it('groups today by upload session: a gap over 30 minutes starts a new one, per person', async () => {
      const f = await newFamily();
      const a1 = await upload(f.ann.id, '2026-12-03T12:00:00Z');
      const a2 = await upload(f.ann.id, '2026-12-03T12:30:00Z'); // exactly 30 minutes: same session
      const b1 = await upload(f.bob.id, '2026-12-03T12:10:00Z'); // between Ann's uploads, still its own group
      const a3 = await upload(f.ann.id, '2026-12-03T13:01:00Z'); // 31 minutes: new session

      const { status, body } = await getFeed(f.viewer);
      expect(status).toBe(200);
      expect(body.nextCursor).toBeNull();
      expect(body.items).toEqual([
        expect.objectContaining({
          type: 'photos',
          userId: f.ann.id,
          userName: 'Ann',
          assetIds: [a3],
          count: 1,
          startedAt: '2026-12-03T13:01:00.000Z',
          createdAt: '2026-12-03T13:01:00.000Z',
        }),
        expect.objectContaining({
          type: 'photos',
          userId: f.ann.id,
          assetIds: [a2, a1],
          count: 2,
          startedAt: '2026-12-03T12:00:00.000Z',
          createdAt: '2026-12-03T12:30:00.000Z',
        }),
        expect.objectContaining({ type: 'photos', userId: f.bob.id, assetIds: [b1], count: 1 }),
      ]);
      expect(new Set(body.items.map((item: any) => item.id)).size).toBe(3);
    });

    it('groups earlier days per person per day, whatever the gaps', async () => {
      const f = await newFamily();
      const d1a = await upload(f.ann.id, '2026-12-01T08:00:00Z');
      const d1b = await upload(f.ann.id, '2026-12-01T20:00:00Z');
      const d2 = await upload(f.ann.id, '2026-12-02T10:00:00Z');
      const bob = await upload(f.bob.id, '2026-12-01T09:00:00Z');

      const body = await feedBody(f.ann);
      expect(body.items.map((item: any) => [item.userId, item.assetIds, item.count])).toEqual([
        [f.ann.id, [d2], 1],
        [f.ann.id, [d1b, d1a], 2],
        [f.bob.id, [bob], 1],
      ]);
      expect(body.items[1].startedAt).toBe('2026-12-01T08:00:00.000Z');
      expect(body.items[1].createdAt).toBe('2026-12-01T20:00:00.000Z');
    });

    it('gives a group a stable id that survives later uploads to it', async () => {
      const f = await newFamily();
      await upload(f.ann.id, '2026-12-03T12:00:00Z');
      const [first] = await itemsOf(f.ann);
      await upload(f.ann.id, '2026-12-03T12:20:00Z');
      const [second] = await itemsOf(f.ann);
      expect(second.count).toBe(2);
      expect(second.id).toBe(first.id);
    });

    it('names at most 50 photos in a group and still counts them all', async () => {
      const f = await newFamily();
      const ids: string[] = [];
      for (let i = 0; i < 55; i++) {
        ids.push(await upload(f.ann.id, new Date(Date.parse('2026-12-02T10:00:00Z') + i * 1000).toISOString()));
      }
      const [item] = await itemsOf(f.bob);
      expect(item.count).toBe(55);
      expect(item.assetIds).toEqual(ids.slice(5).toReversed());
    });

    it('uses the time zone of the viewer for what is today', async () => {
      const f = await newFamily();
      // 07:50Z is 23:50 on Dec 2 in Los Angeles, 08:10Z is 00:10 on Dec 3: 20 minutes apart
      const late = await upload(f.ann.id, '2026-12-03T07:50:00Z');
      const early = await upload(f.ann.id, '2026-12-03T08:10:00Z');

      // in UTC both are today and one session
      const utc = await itemsOf(f.bob);
      expect(utc.map((item: any) => item.assetIds)).toEqual([[early, late]]);

      // in Los Angeles the first belongs to yesterday: a separate group, even though it is within 30 minutes
      const la = await itemsOf(f.bob, { timeZone: 'America/Los_Angeles' });
      expect(la.map((item: any) => item.assetIds)).toEqual([[early], [late]]);
    });
  });

  describe('mixed feed and paging', () => {
    it('merges photos and comments newest first, the requester’s own included', async () => {
      const f = await newFamily();
      const familyId = await familyIdOf(f.ann.id);
      const photo = await upload(f.ann.id, '2026-12-02T10:00:00Z');
      const c1 = await comment(familyId, photo, f.bob.id, 'Lovely', '2026-12-03T09:00:00Z');
      const today = await upload(f.bob.id, '2026-12-03T10:00:00Z');
      const c2 = await comment(familyId, today, f.ann.id, 'Nice one', '2026-12-03T11:00:00Z');

      const body = await feedBody(f.ann);
      expect(body.items.map((item: any) => [item.type, item.id])).toEqual([
        ['comment', c2],
        ['photos', expect.stringContaining(f.bob.id)],
        ['comment', c1],
        ['photos', expect.stringContaining(f.ann.id)],
      ]);
      expect(body.items[0]).toEqual({
        type: 'comment',
        id: c2,
        userId: f.ann.id,
        userName: 'Ann',
        text: 'Nice one',
        assetId: today,
        createdAt: '2026-12-03T11:00:00.000Z',
        startedAt: '2026-12-03T11:00:00.000Z',
        commentCount: 1,
        commenters: [{ userId: f.ann.id, userName: 'Ann' }],
      });
    });

    it('pages without gaps or duplicates, including ties', async () => {
      const f = await newFamily();
      const familyId = await familyIdOf(f.ann.id);
      const photo = await upload(f.ann.id, '2026-11-20T10:00:00Z');
      // comments at the very same instant on photos of their own (a photo's comments of a day are one post), and
      // uploads in groups of every kind
      for (let i = 0; i < 7; i++) {
        const own = await upload(f.ann.id, `2026-11-19T1${i}:00:00Z`);
        await comment(familyId, own, f.bob.id, `tie ${i}`, '2026-12-01T10:00:00Z');
      }
      for (let day = 1; day <= 6; day++) {
        await upload(f.ann.id, `2026-11-${20 + day}T10:00:00Z`);
        await upload(f.bob.id, `2026-11-${20 + day}T11:00:00Z`);
        await comment(familyId, photo, f.bob.id, `day ${day}`, `2026-11-${20 + day}T12:00:00Z`);
      }
      for (let i = 0; i < 4; i++) {
        await upload(f.bob.id, `2026-12-03T${String(8 + i * 2).padStart(2, '0')}:00:00Z`); // four sessions today
      }

      const all = await itemsOf(f.viewer, { size: 50 });
      expect(all.length).toBe(1 + 1 + 7 + 6 * 3 + 4);
      for (const size of [1, 2, 3, 5, 7]) {
        const paged = await getAllPages(f.viewer, size);
        expect(paged.map((item) => item.id)).toEqual(all.map((item: any) => item.id));
      }
    });

    it('does not split or repeat a group that is still growing between pages', async () => {
      const f = await newFamily();
      await upload(f.bob.id, '2026-12-03T14:00:00Z');
      await upload(f.ann.id, '2026-12-03T12:00:00Z');
      const first = await feedBody(f.ann, { size: 1 });
      expect(first.items[0].userId).toBe(f.bob.id);
      // Ann uploads again after the first page was read: her group moves to the top and is not in page two
      await upload(f.ann.id, '2026-12-03T12:10:00Z');
      const second = await feedBody(f.ann, { size: 1, before: first.nextCursor });
      expect(second.items.map((item: any) => [item.userId, item.count])).toEqual([[f.ann.id, 2]]);
      expect(second.nextCursor).toBeNull();
    });

    it('makes one post of a photo’s comments of a day, named by the latest, with who wrote them', async () => {
      const f = await newFamily();
      const familyId = await familyIdOf(f.ann.id);
      const photo = await upload(f.ann.id, '2026-11-20T10:00:00Z');
      const other = await upload(f.ann.id, '2026-11-20T10:05:00Z');
      // in Los Angeles: Dec 1 (two writers, three comments), Dec 2 (one), and the other photo on Dec 1
      await comment(familyId, photo, f.bob.id, 'First', '2026-12-01T18:00:00Z');
      await comment(familyId, photo, f.admin.id, 'Second', '2026-12-01T19:00:00Z');
      const latest = await comment(familyId, photo, f.bob.id, 'Third', '2026-12-01T20:00:00Z');
      const nextDay = await comment(familyId, photo, f.ann.id, 'Next day', '2026-12-02T09:00:00Z'); // 01:00 Dec 2 there
      const elsewhere = await comment(familyId, other, f.ann.id, 'Other photo', '2026-12-01T21:00:00Z');

      const laItems = await itemsOf(f.viewer, { timeZone: 'America/Los_Angeles' });
      const comments = laItems.filter((item: any) => item.type === 'comment');
      expect(comments.map((item: any) => item.id)).toEqual([nextDay, elsewhere, latest]);
      expect(comments[2]).toEqual({
        type: 'comment',
        id: latest,
        userId: f.bob.id,
        userName: 'Bob',
        text: 'Third',
        assetId: photo,
        createdAt: '2026-12-01T20:00:00.000Z',
        startedAt: '2026-12-01T18:00:00.000Z',
        commentCount: 3,
        commenters: [
          { userId: f.bob.id, userName: 'Bob' },
          { userId: f.admin.id, userName: f.admin.name },
        ],
      });

      // in UTC the 09:00 comment is Dec 2 too, but 18:00-21:00 Dec 1 stay one day: same posts
      const utcItems = await itemsOf(f.viewer);
      const utc = utcItems.filter((item: any) => item.type === 'comment');
      expect(utc.map((item: any) => [item.id, item.commentCount])).toEqual([
        [nextDay, 1],
        [elsewhere, 1],
        [latest, 3],
      ]);
      // a comment just after midnight UTC on Dec 2 is still Dec 1 in Los Angeles, and joins that day's post
      const late = await comment(familyId, photo, f.admin.id, 'Late', '2026-12-02T03:00:00Z');
      const laAfter = await itemsOf(f.viewer, { timeZone: 'America/Los_Angeles' });
      const la = laAfter.filter((item: any) => item.assetId === photo);
      expect(la.map((item: any) => [item.id, item.commentCount, item.text])).toEqual([
        [nextDay, 1, 'Next day'],
        [late, 4, 'Late'],
      ]);
      expect(la[1].commenters.map((commenter: any) => commenter.userId)).toEqual([f.admin.id, f.bob.id]);
    });

    it('counts videos and gives each photo of a group its length, null for photos', async () => {
      const f = await newFamily();
      const video = await upload(f.ann.id, '2026-12-03T12:02:00Z', { type: AssetType.Video, duration: 42_000 });
      const photo = await upload(f.ann.id, '2026-12-03T12:01:00Z');
      const noLength = await upload(f.ann.id, '2026-12-03T12:00:00Z', { type: AssetType.Video, duration: null });

      const [item] = await itemsOf(f.viewer);
      expect(item.assetIds).toEqual([video, photo, noLength]);
      expect(item.durations).toEqual([42_000, null, 0]);
      expect(item.count).toBe(3);
      expect(item.videoCount).toBe(2);
    });

    it('is empty with no activity', async () => {
      const f = await newFamily();
      const { status, body } = await getFeed(f.viewer);
      expect(status).toBe(200);
      expect(body).toEqual({ items: [], nextCursor: null });
    });
  });

  describe('visibility', () => {
    it('leaves out trashed, locked, hidden and former members’ photos and comments on them', async () => {
      const f = await newFamily();
      const familyId = await familyIdOf(f.ann.id);
      const shown = await upload(f.ann.id, '2026-12-01T10:00:00Z');
      const archived = await upload(f.ann.id, '2026-12-01T11:00:00Z', { visibility: AssetVisibility.Archive });
      const trashed = await upload(f.ann.id, '2026-12-01T12:00:00Z', { deletedAt: at('2026-12-02T00:00:00Z') });
      const locked = await upload(f.ann.id, '2026-12-01T13:00:00Z', { visibility: AssetVisibility.Locked });
      const hidden = await upload(f.ann.id, '2026-12-01T14:00:00Z', { visibility: AssetVisibility.Hidden });
      const formerPhoto = await upload(f.former.id, '2026-12-01T15:00:00Z');
      const kept = [
        await comment(familyId, shown, f.bob.id, 'kept', '2026-12-02T10:00:00Z'),
        await comment(familyId, archived, f.bob.id, 'kept too', '2026-12-02T11:00:00Z'),
      ];
      for (const [i, id] of [trashed, locked, hidden, formerPhoto].entries()) {
        await comment(familyId, id, f.bob.id, `hidden ${i}`, `2026-12-02T1${2 + i}:00:00Z`);
      }
      await defaultDatabase.deleteFrom('family_member').where('userId', '=', f.former.id).execute();

      const body = await feedBody(f.bob);
      const comments = body.items.filter((item: any) => item.type === 'comment');
      expect(comments.map((item: any) => item.id).sort((a: string, b: string) => a.localeCompare(b))).toEqual(
        [...kept].sort((a: string, b: string) => a.localeCompare(b)),
      );
      const photos = body.items.filter((item: any) => item.type === 'photos');
      expect(photos).toHaveLength(1);
      expect(photos[0].count).toBe(2);
      expect([...photos[0].assetIds].sort((a: string, b: string) => a.localeCompare(b))).toEqual(
        [shown, archived].sort((a: string, b: string) => a.localeCompare(b)),
      );
      expect(body.items).toHaveLength(3);
    });

    it('never shows a former member the family’s feed, or another family’s photos', async () => {
      const f = await newFamily();
      const other = await setup.ctx.newUser();
      const stranger = await setup.ctx.newUser();
      await upload(f.ann.id, '2026-12-01T10:00:00Z');
      await upload(other.user.id, '2026-12-01T10:00:00Z'); // in no family
      await defaultDatabase.deleteFrom('family_member').where('userId', '=', f.former.id).execute();

      for (const user of [f.former, stranger.user]) {
        const { status } = await getFeed(user);
        expect(status).toBe(400);
      }
      const body = await feedBody(f.bob);
      expect(body.items.map((item: any) => item.userId)).toEqual([f.ann.id]);
    });

    it('lets a viewer read it', async () => {
      const f = await newFamily();
      await upload(f.ann.id, '2026-12-01T10:00:00Z');
      const { status, body } = await getFeed(f.viewer);
      expect(status).toBe(200);
      expect(body.items).toHaveLength(1);
    });
  });

  describe('request validation', () => {
    it.each([
      ['size 0', { size: 0 }],
      ['size 51', { size: 51 }],
      ['size not a number', { size: 'many' }],
      ['an unknown time zone', { timeZone: 'Mars/Olympus' }],
      ['a cursor that is not one', { before: 'abc' }],
    ])('rejects %s', async (_, query) => {
      const f = await newFamily();
      const { status } = await getFeed(f.ann, query);
      expect(status).toBe(400);
    });

    it('accepts the largest size and an IANA zone', async () => {
      const f = await newFamily();
      const { status } = await getFeed(f.ann, { size: 50, timeZone: 'Europe/Berlin' });
      expect(status).toBe(200);
    });

    it('requires authentication', async () => {
      http.authenticate.mockRejectedValue(new UnauthorizedException());
      const { status } = await request(http.getHttpServer()).get('/family/feed');
      expect(status).toBe(401);
    });
  });
});

const getPhotos = (user: { id: string }, query: Record<string, string>) => {
  http.authenticate.mockResolvedValue(factory.auth({ user: user as any }));
  return request(http.getHttpServer()).get('/family/feed/photos').query(query);
};

// a photos item's own fields, as the app has them from the feed
const rangeOf = (item: any) => ({ userId: item.userId, from: item.startedAt, to: item.createdAt });

describe('GET /family/feed/photos', () => {
  it('returns every photo of an item bigger than the feed names, newest first', async () => {
    const f = await newFamily();
    const ids: string[] = [];
    for (let i = 0; i < 55; i++) {
      ids.push(await upload(f.ann.id, new Date(Date.parse('2026-12-02T10:00:00Z') + i * 1000).toISOString()));
    }
    const [item] = await itemsOf(f.bob);
    const { status, body } = await getPhotos(f.bob, rangeOf(item));
    expect(status).toBe(200);
    expect(body.assetIds).toEqual(ids.toReversed());
    expect(body.durations).toEqual(ids.map(() => null));
  });

  it('keeps to the item: not the uploader’s other groups, nor anyone else’s photos in its time', async () => {
    const f = await newFamily();
    await upload(f.ann.id, '2026-12-01T10:00:00Z'); // the day before
    const first = await upload(f.ann.id, '2026-12-02T09:00:00Z');
    await upload(f.bob.id, '2026-12-02T09:30:00Z'); // someone else, in between
    const last = await upload(f.ann.id, '2026-12-02T18:00:00Z');
    const items = await itemsOf(f.bob);
    const item = items.find((entry: any) => entry.userId === f.ann.id && entry.count === 2);
    const { body } = await getPhotos(f.bob, rangeOf(item));
    expect(body.assetIds).toEqual([last, first]);
  });

  it('finds the first and last photo when their times carry microseconds', async () => {
    const f = await newFamily();
    const first = await upload(f.ann.id, '2026-12-02T09:00:00Z');
    const last = await upload(f.ann.id, '2026-12-02T10:00:00Z');
    await defaultDatabase
      .updateTable('asset')
      .set({ createdAt: sql`'2026-12-02T09:00:00.123456Z'::timestamptz` as any })
      .where('id', '=', first)
      .execute();
    await defaultDatabase
      .updateTable('asset')
      .set({ createdAt: sql`'2026-12-02T10:00:00.987654Z'::timestamptz` as any })
      .where('id', '=', last)
      .execute();
    const [item] = await itemsOf(f.bob);
    const { body } = await getPhotos(f.bob, rangeOf(item));
    expect(body.assetIds).toEqual([last, first]);
  });

  it('leaves out trashed, locked and hidden photos, as the feed does', async () => {
    const f = await newFamily();
    const shown = await upload(f.ann.id, '2026-12-01T10:00:00Z');
    await upload(f.ann.id, '2026-12-01T11:00:00Z', { deletedAt: at('2026-12-02T00:00:00Z') });
    await upload(f.ann.id, '2026-12-01T12:00:00Z', { visibility: AssetVisibility.Locked });
    await upload(f.ann.id, '2026-12-01T13:00:00Z', { visibility: AssetVisibility.Hidden });
    const archived = await upload(f.ann.id, '2026-12-01T14:00:00Z', { visibility: AssetVisibility.Archive });
    const { body } = await getPhotos(f.bob, {
      userId: f.ann.id,
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-01T23:59:59.999Z',
    });
    expect(body.assetIds).toEqual([archived, shown]);
  });

  it('never shows another family’s or a former member’s photos', async () => {
    const f = await newFamily();
    const outsider = await setup.ctx.newUser();
    await upload(outsider.user.id, '2026-12-01T10:00:00Z');
    await upload(f.former.id, '2026-12-01T10:00:00Z');
    await defaultDatabase.deleteFrom('family_member').where('userId', '=', f.former.id).execute();
    const range = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z' };
    for (const userId of [outsider.user.id, f.former.id]) {
      const { status, body } = await getPhotos(f.bob, { userId, ...range });
      expect(status).toBe(200);
      expect(body.assetIds).toEqual([]);
    }
    const { status } = await getPhotos(outsider.user, { userId: f.ann.id, ...range });
    expect(status).toBe(400);
  });

  it('lets a viewer read it', async () => {
    const f = await newFamily();
    const id = await upload(f.ann.id, '2026-12-01T10:00:00Z');
    const { status, body } = await getPhotos(f.viewer, {
      userId: f.ann.id,
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-01T23:59:59.999Z',
    });
    expect(status).toBe(200);
    expect(body.assetIds).toEqual([id]);
  });

  describe('request validation', () => {
    it.each([
      ['no userId', { from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T01:00:00.000Z' }],
      [
        'a userId that is not a uuid',
        { userId: 'ann', from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T01:00:00.000Z' },
      ],
      [
        'a from that is not a date',
        { userId: '01890a5d-ac96-774b-bcce-f5c3bd6f3a2b', from: 'yesterday', to: '2026-12-01T01:00:00.000Z' },
      ],
      [
        'from after to',
        {
          userId: '01890a5d-ac96-774b-bcce-f5c3bd6f3a2b',
          from: '2026-12-01T02:00:00.000Z',
          to: '2026-12-01T01:00:00.000Z',
        },
      ],
    ])('rejects %s', async (_, query) => {
      const f = await newFamily();
      const { status } = await getPhotos(f.ann, query as Record<string, string>);
      expect(status).toBe(400);
    });

    it('requires authentication', async () => {
      http.authenticate.mockRejectedValue(new UnauthorizedException());
      const { status } = await request(http.getHttpServer()).get('/family/feed/photos');
      expect(status).toBe(401);
    });
  });
});
