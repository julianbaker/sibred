/* eslint-disable unicorn/no-await-expression-member, unicorn/consistent-function-scoping, unicorn/no-unnecessary-parameters */
import { Kysely } from 'kysely';
import { vi } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetVisibility, JobName, SourceType, StorageFolder } from 'src/enum.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { lockFamilyGraph } from 'src/family/graph-lock.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { PersonInFamilyTreeError, PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { MediaService } from 'src/services/media.service.js';
import { MetadataService } from 'src/services/metadata.service.js';
import { PersonService } from 'src/services/person.service.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

// Review fixes: the cover race, face suggestions, the one pet/person kind rule and the forced rebuild.

let db: Kysely<DB>;

const real = [
  AccessRepository,
  AssetJobRepository,
  AssetRepository,
  ClusterGroupRepository,
  ConfigRepository,
  CryptoRepository,
  DatabaseRepository,
  FamilyRepository,
  MediaRepository,
  PersonRepository,
  SearchRepository,
  SystemMetadataRepository,
  UserRepository,
];

const setup = <S extends typeof MediaService | typeof MetadataService | typeof PersonService>(Service: S) => {
  const result = newMediumService(Service as never, {
    database: db,
    real,
    mock: [JobRepository, LoggingRepository, StorageRepository, MachineLearningRepository],
  }) as unknown as { sut: InstanceType<S>; ctx: MediumTestContext };
  const jobs = result.ctx.getMock(JobRepository) as unknown as {
    queue: ReturnType<typeof vitest.fn>;
    queueAll: ReturnType<typeof vitest.fn>;
  };
  jobs.queue.mockResolvedValue(void 0);
  jobs.queueAll.mockResolvedValue(void 0);
  return { ...result, jobs };
};

/** An admin and a member of the server's one family. */
const newFamily = async (ctx: MediumTestContext) => {
  const clusterGroupId = await ctx.get(ClusterGroupRepository).getOrCreateScope();
  const { user: admin } = await ctx.newUser({ clusterGroupId });
  const { user: member } = await ctx.newUser({ clusterGroupId });
  const family = await db.insertInto('family').values({ clusterGroupId }).returning('id').executeTakeFirstOrThrow();
  await db
    .insertInto('family_member')
    .values([
      { userId: admin.id, familyId: family.id, role: FamilyRole.Admin },
      { userId: member.id, familyId: family.id, role: FamilyRole.Member },
    ])
    .execute();
  return { familyId: family.id, admin, member };
};

const embedding = (axis: number) => '[' + Array.from({ length: 512 }, (_, index) => (index === axis ? 1 : 0)) + ']';

type Where = 'live' | 'locked' | 'hidden' | 'trashed';
const WHERE: Record<Where, { visibility?: AssetVisibility; deletedAt?: Date }> = {
  live: {},
  locked: { visibility: AssetVisibility.Locked },
  hidden: { visibility: AssetVisibility.Hidden },
  trashed: { deletedAt: new Date() },
};

const addFace = async (
  ctx: MediumTestContext,
  {
    ownerId,
    personGroupId = null,
    where = 'live',
    axis,
    sourceType = SourceType.MachineLearning,
    softDeleted = false,
    size = 0,
  }: {
    ownerId: string;
    personGroupId?: string | null;
    where?: Where;
    axis?: number;
    sourceType?: SourceType;
    softDeleted?: boolean;
    size?: number;
  },
) => {
  const { asset } = await ctx.newAsset({ ownerId, ...WHERE[where] });
  const faceId = crypto.randomUUID();
  await db
    .insertInto('asset_face')
    .values({
      id: faceId,
      assetId: asset.id,
      personGroupId,
      sourceType,
      deletedAt: softDeleted ? new Date() : null,
      boundingBoxX2: size,
      boundingBoxY2: size,
    })
    .execute();
  if (axis !== undefined) {
    await db
      .insertInto('face_search')
      .values({ faceId, embedding: embedding(axis) })
      .execute();
  }
  return { faceId, assetId: asset.id };
};

const person = (personGroupId: string) =>
  db
    .selectFrom('family_person')
    .select(['faceAssetId', 'thumbnailPath'])
    .where('personGroupId', '=', personGroupId)
    .executeTakeFirstOrThrow();

beforeAll(async () => {
  StorageCore.setMediaLocation('/data');
  db = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  await db.deleteFrom('family').execute();
  await db.deleteFrom('person_group').execute();
  await db.deleteFrom('asset_face').execute();
});

afterEach(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

const PRIVATE: Where[] = ['locked', 'hidden', 'trashed'];

describe('the cover race', () => {
  it('stores a new picture only while the person still has that cover, on a photo the family may see', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const cover = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    const other = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: cover.faceId, thumbnailPath: '/old.jpeg' });

    // the cover moved to another face while the picture was cut
    expect(await repo.setThumbnailIfCover(id, other.faceId, '/moved.jpeg')).toEqual({
      updated: false,
      previousPath: '',
    });
    // the photo was trashed while the picture was cut
    await db.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', cover.assetId).execute();
    expect(await repo.setThumbnailIfCover(id, cover.faceId, '/late.jpeg')).toEqual({
      updated: false,
      previousPath: '/old.jpeg',
    });
    expect((await person(id)).thumbnailPath).toBe('/old.jpeg');
  });

  it('stores it, and says which picture it replaced, while everything still holds', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const cover = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: cover.faceId, thumbnailPath: '/old.jpeg' });

    expect(await repo.setThumbnailIfCover(id, cover.faceId, '/new.jpeg')).toEqual({
      updated: true,
      previousPath: '/old.jpeg',
    });
    expect((await person(id)).thumbnailPath).toBe('/new.jpeg');
  });

  it.each(PRIVATE)(
    'does not serve a stored picture whose photo is now %s, even before the cover repair ran',
    async (where) => {
      const { ctx } = setup(PersonService);
      const { familyId, admin } = await newFamily(ctx);
      const repo = ctx.get(PersonRepository);
      const id = await repo.createPerson(familyId, { name: 'Amy' });
      const cover = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
      await repo.update(id, { faceAssetId: cover.faceId, thumbnailPath: '/amy.jpeg' });
      expect(await repo.getThumbnailPath(id)).toEqual({ thumbnailPath: '/amy.jpeg' });

      await db
        .updateTable('asset')
        .set(WHERE[where].deletedAt ? { deletedAt: new Date() } : { visibility: WHERE[where].visibility })
        .where('id', '=', cover.assetId)
        .execute();

      expect(await repo.getThumbnailPath(id)).toBeUndefined();
    },
  );
});

describe('clearing a private cover while a picture job writes', () => {
  it('reports the path that was written last, so no new file is left behind', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const cover = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: cover.faceId, thumbnailPath: '/old.jpeg' });

    // the job has the row locked and is about to store its crop (the photo is already trashed, the check passed
    // earlier); the repair starts meanwhile and has to wait for the lock
    await db.updateTable('asset').set({ deletedAt: new Date() }).where('id', '=', cover.assetId).execute();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const job = db.transaction().execute(async (trx) => {
      await trx
        .updateTable('family_person')
        .set({ thumbnailPath: '/new.jpeg' })
        .where('personGroupId', '=', id)
        .execute();
      locked();
      await held;
    });
    await lockTaken;
    const clearing = family.clearPrivateCovers(familyId, id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await job;

    expect(await clearing).toEqual(['/new.jpeg']);
    expect(await person(id)).toEqual({ faceAssetId: null, thumbnailPath: '' });
  });
});

describe('face suggestions', () => {
  it('ranks by a reference face only if the family may see it', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const a = await repo.createPerson(familyId, { name: 'A' });
    const b = await repo.createPerson(familyId, { name: 'B' });
    const faceA = await addFace(ctx, { ownerId: admin.id, personGroupId: a, axis: 0 });
    const faceB = await addFace(ctx, { ownerId: admin.id, personGroupId: b, axis: 1 });
    await repo.update(a, { faceAssetId: faceA.faceId });
    await repo.update(b, { faceAssetId: faceB.faceId });
    const names = async (closestFaceAssetId: string) =>
      (
        await repo.getAllForFamily({ take: 10, skip: 0 }, admin.id, {
          familyId,
          withHidden: false,
          closestFaceAssetId,
        })
      ).items.map((item) => item.name);

    const visible = await addFace(ctx, { ownerId: admin.id, axis: 1 });
    expect(await names(visible.faceId)).toEqual(['B', 'A']);

    for (const where of PRIVATE) {
      const hidden = await addFace(ctx, { ownerId: admin.id, axis: 1, where });
      // as if there were no reference at all: the usual order
      expect(await names(hidden.faceId), where).toEqual(['A', 'B']);
    }
    // a face that belongs to nobody in the family
    const { user: stranger } = await ctx.newUser();
    const foreign = await addFace(ctx, { ownerId: stranger.id, axis: 1 });
    expect(await names(foreign.faceId)).toEqual(['A', 'B']);
  });
});

describe('pet or person: one rule', () => {
  it('picks the same kind of face automatically and by choice, and the family list agrees', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);

    // a person, with a soft-deleted pet box (larger) and a live stray pet box (larger): still a person
    const p = await repo.createPerson(familyId, { name: 'P' });
    const pFace = await addFace(ctx, { ownerId: admin.id, personGroupId: p, size: 10 });
    await addFace(ctx, {
      ownerId: admin.id,
      personGroupId: p,
      size: 90,
      sourceType: SourceType.Pet,
      softDeleted: true,
    });
    const stray = await addFace(ctx, { ownerId: admin.id, personGroupId: p, size: 80, sourceType: SourceType.Pet });
    // a pet: every live face is a pet's; a soft-deleted person face does not count
    const q = await repo.createPerson(familyId, { name: 'Q' });
    const qFace = await addFace(ctx, { ownerId: admin.id, personGroupId: q, size: 10, sourceType: SourceType.Pet });
    const gone = await addFace(ctx, { ownerId: admin.id, personGroupId: q, size: 90, softDeleted: true });

    const without = await family.getPeopleWithoutCover(familyId);
    expect(without.find((row) => row.personGroupId === p)?.faceId).toBe(pFace.faceId);
    expect(without.find((row) => row.personGroupId === q)?.faceId).toBe(qFace.faceId);

    // choosing by hand: the stray pet box is never a person's picture, and a pet's is a pet's face
    expect(await family.getShareableFaceInAsset(familyId, p, stray.assetId)).toBeUndefined();
    expect(await family.getShareableFaceInAsset(familyId, q, qFace.assetId)).toEqual({ id: qFace.faceId });
    expect(await family.getShareableFaceInAsset(familyId, q, gone.assetId)).toBeUndefined();

    const people = await family.getFamilyPeople(familyId);
    expect(!!people.find((row) => row.personGroupId === p)?.hasPetFaces).toBe(false);
    expect(!!people.find((row) => row.personGroupId === q)?.hasPetFaces).toBe(true);

    // a person who was set to be a pet by hand takes the pet box
    await repo.update(p, { kind: 'pet' } as never);
    expect(await family.getShareableFaceInAsset(familyId, p, stray.assetId)).toEqual({ id: stray.faceId });
    expect(await family.getShareableFaceInAsset(familyId, p, pFace.assetId)).toBeUndefined();
  });
});

describe('a forced rebuild of the people', () => {
  it('keeps an unnamed person who is starred, hidden or has a color, and removes the rest', async () => {
    const { sut, ctx } = setup(PersonService);
    (ctx.getMock(StorageRepository) as unknown as { unlink: ReturnType<typeof vi.fn> }).unlink.mockResolvedValue(
      void 0,
    );
    (ctx.getMock(StorageRepository) as unknown as { crawl: ReturnType<typeof vi.fn> }).crawl.mockResolvedValue([]);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const starred = await repo.createPerson(familyId, {});
    const hidden = await repo.createPerson(familyId, { isHidden: true });
    const colored = await repo.createPerson(familyId, {});
    const plain = await repo.createPerson(familyId, {});
    await repo.update(colored, { color: 'red' } as never);
    await repo.setFavorite(admin.id, starred, true);
    for (const id of [starred, hidden, colored, plain]) {
      await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    }

    await repo.unassignFaces({ sourceType: SourceType.MachineLearning });
    await sut.handlePersonCleanup();

    const left = (await db.selectFrom('family_person').select('personGroupId').execute()).map(
      (row) => row.personGroupId,
    );
    expect(left.toSorted()).toEqual([starred, hidden, colored].toSorted());
    // the star survived with the person
    expect(
      await db
        .selectFrom('family_person_favorite')
        .select('personGroupId')
        .where('personGroupId', '=', starred)
        .execute(),
    ).toHaveLength(1);
  });
});

const storageMock = (ctx: MediumTestContext) =>
  ctx.getMock(StorageRepository) as unknown as {
    crawl: ReturnType<typeof vi.fn>;
    stat: ReturnType<typeof vi.fn>;
    unlink: ReturnType<typeof vi.fn>;
  };

describe('changing a cover', () => {
  it('clears the old face’s picture with the change, retires its file, and serves nothing until the new cut', async () => {
    const { sut, ctx, jobs } = setup(FamilyPeopleService as never) as unknown as ReturnType<typeof setup> & {
      sut: FamilyPeopleService;
    };
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const a = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    const b = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: a.faceId, thumbnailPath: '/a.jpeg' });

    await sut.changeCover(id, b.faceId);
    // photo A is locked before B's picture is cut: nothing of A can be served
    await db.updateTable('asset').set({ visibility: AssetVisibility.Locked }).where('id', '=', a.assetId).execute();

    expect(await person(id)).toEqual({ faceAssetId: b.faceId, thumbnailPath: '' });
    expect(await repo.getThumbnailPath(id)).toBeUndefined();
    expect(jobs.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: ['/a.jpeg'] } });
  });

  it('changes nothing when the face is already the cover', async () => {
    const { ctx } = setup(FamilyPeopleService as never);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const a = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: a.faceId, thumbnailPath: '/a.jpeg' });

    expect(await family.setPersonCover(id, a.faceId)).toBe('');
    expect(await person(id)).toEqual({ faceAssetId: a.faceId, thumbnailPath: '/a.jpeg' });
  });

  it('a repair fills an empty cover but never replaces one a member picked meanwhile', async () => {
    const { ctx } = setup(FamilyPeopleService as never);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const a = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    const b = await addFace(ctx, { ownerId: admin.id, personGroupId: id });

    // the repair found no cover; by the time it writes, a member has picked A
    await family.setPersonCover(id, a.faceId);
    await repo.update(id, { thumbnailPath: '/a.jpeg' });
    expect(await family.setPersonCover(id, b.faceId, { onlyIfEmpty: true })).toBe('');
    expect(await person(id)).toEqual({ faceAssetId: a.faceId, thumbnailPath: '/a.jpeg' });

    // with no cover it does fill one
    const empty = await repo.createPerson(familyId, { name: 'Bo' });
    expect(await family.setPersonCover(empty, b.faceId, { onlyIfEmpty: true })).toBe('');
    expect(await person(empty)).toEqual({ faceAssetId: b.faceId, thumbnailPath: '' });
  });
});

describe('merge, delete and repair against a picture job', () => {
  const holdRow = async (id: string, thumbnailPath: string) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const job = db.transaction().execute(async (trx) => {
      await trx.updateTable('family_person').set({ thumbnailPath }).where('personGroupId', '=', id).execute();
      locked();
      await held;
    });
    await lockTaken;
    return {
      finish: async () => {
        release();
        await job;
      },
    };
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 300));

  it('a merge adopts the picture a job just stored, not the one it replaced', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const target = await repo.createPerson(familyId, { name: 'Target' });
    const source = await repo.createPerson(familyId, { name: 'Source' });
    const face = await addFace(ctx, { ownerId: admin.id, personGroupId: source });
    await repo.update(source, { faceAssetId: face.faceId, thumbnailPath: '/P.jpeg' });

    const job = await holdRow(source, '/Q.jpeg');
    const merging = family.mergeFamilyPeople(familyId, target, [source], () => ({ values: {}, relations: [] }));
    await pause();
    await job.finish();
    const result = await merging;

    expect((await person(target)).thumbnailPath).toBe('/Q.jpeg');
    expect(result.files).toEqual([]);
  });

  it('a delete returns the picture stored when the row was locked', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const face = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: face.faceId, thumbnailPath: '/P.jpeg' });

    const job = await holdRow(id, '/Q.jpeg');
    const deleting = repo.delete([id]);
    await pause();
    await job.finish();

    expect(await deleting).toEqual([{ personGroupId: id, thumbnailPath: '/Q.jpeg' }]);
  });

  it(
    'merges and cover repairs running together lock in one order and never deadlock',
    { timeout: 60_000 },
    async () => {
      const { ctx } = setup(PersonService);
      const { familyId, admin } = await newFamily(ctx);
      const repo = ctx.get(PersonRepository);
      const family = ctx.get(FamilyRepository);
      for (let round = 0; round < 8; round++) {
        const ids: string[] = [];
        for (let index = 0; index < 4; index++) {
          const id = await repo.createPerson(familyId, { name: `P${round}-${index}` });
          const face = await addFace(ctx, { ownerId: admin.id, personGroupId: id, where: 'trashed' });
          await repo.update(id, { faceAssetId: face.faceId, thumbnailPath: `/${id}.jpeg` });
          ids.push(id);
        }
        await expect(
          Promise.all([
            family.mergeFamilyPeople(familyId, ids[3], [ids[1]], () => ({ values: {}, relations: [] })),
            family.clearPrivateCovers(familyId),
            family.mergeFamilyPeople(familyId, ids[2], [ids[0]], () => ({ values: {}, relations: [] })),
          ]),
        ).resolves.toBeDefined();
      }
    },
  );

  it('a merge adopts the first source, in the order asked for, that has a cover', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const make = async () => {
      const id = await repo.createPerson(familyId, { name: crypto.randomUUID() });
      const face = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
      await repo.update(id, { faceAssetId: face.faceId, thumbnailPath: `/${id}.jpeg` });
      return { id, faceId: face.faceId };
    };
    const [a, b, c] = [await make(), await make(), await make()];
    const first = await repo.createPerson(familyId, { name: 'T1' });
    const second = await repo.createPerson(familyId, { name: 'T2' });
    const noCover = await repo.createPerson(familyId, { name: 'None' });

    await family.mergeFamilyPeople(familyId, first, [noCover, c.id, a.id], () => ({ values: {}, relations: [] }));
    await family.mergeFamilyPeople(familyId, second, [b.id], () => ({ values: {}, relations: [] }));

    expect((await person(first)).faceAssetId).toBe(c.faceId);
    expect((await person(second)).faceAssetId).toBe(b.faceId);
  });
});

describe('candidate embeddings in suggestions', () => {
  it('does not rank by a candidate whose cover was just locked', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const a = await repo.createPerson(familyId, { name: 'A' });
    const b = await repo.createPerson(familyId, { name: 'B' });
    const faceA = await addFace(ctx, { ownerId: admin.id, personGroupId: a, axis: 0 });
    const coverB = await addFace(ctx, { ownerId: admin.id, personGroupId: b, axis: 1 });
    await addFace(ctx, { ownerId: admin.id, personGroupId: b, axis: 2 });
    await repo.update(a, { faceAssetId: faceA.faceId });
    await repo.update(b, { faceAssetId: coverB.faceId });
    const reference = await addFace(ctx, { ownerId: admin.id, axis: 1 });
    const names = async () =>
      (
        await repo.getAllForFamily({ take: 10, skip: 0 }, admin.id, {
          familyId,
          withHidden: false,
          closestFaceAssetId: reference.faceId,
        })
      ).items.map((item) => item.name);

    expect(await names()).toEqual(['B', 'A']);
    await db
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Locked })
      .where('id', '=', coverB.assetId)
      .execute();
    expect(await names()).toEqual(['A', 'B']);
  });
});

describe('person pictures nothing points to', () => {
  it('deletes only old, unreferenced files inside the people folder', async () => {
    const { sut, ctx } = setup(FamilyPeopleService as never) as unknown as ReturnType<typeof setup> & {
      sut: FamilyPeopleService;
    };
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const folder = StorageCore.getFolderLocation(StorageFolder.Thumbnails, 'people');
    const used = `${folder}/ab/cd/used.jpeg`;
    const orphan = `${folder}/ab/cd/orphan.jpeg`;
    const fresh = `${folder}/ab/cd/fresh.jpeg`;
    const elsewhere = '/data/thumbs/user/ab/cd/other.jpeg';
    const id = await repo.createPerson(familyId, { name: 'Amy' });
    const face = await addFace(ctx, { ownerId: admin.id, personGroupId: id });
    await repo.update(id, { faceAssetId: face.faceId, thumbnailPath: used });
    const storage = storageMock(ctx);
    storage.crawl.mockResolvedValue([used, orphan, fresh, elsewhere]);
    storage.stat
      .mockResolvedValueOnce({ mtimeMs: Date.now() - 3 * 3_600_000 })
      .mockResolvedValueOnce({ mtimeMs: Date.now() - 3 * 3_600_000 })
      .mockResolvedValueOnce({ mtimeMs: Date.now() - 60_000 })
      .mockResolvedValueOnce({ mtimeMs: Date.now() - 3 * 3_600_000 });
    storage.unlink.mockResolvedValue(void 0);

    expect(await sut.deleteOrphanPictures()).toBe(1);

    expect(storage.unlink).toHaveBeenCalledTimes(1);
    expect(storage.unlink).toHaveBeenCalledWith(orphan);
  });
});

describe('a forced rebuild against a concurrent edit', () => {
  it('keeps a person who was named or starred after the candidates were listed', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const named = await repo.createPerson(familyId, {});
    const starred = await repo.createPerson(familyId, {});
    const plain = await repo.createPerson(familyId, {});
    const candidates = (await repo.getAllWithoutFaces()).map((row) => row.personGroupId);
    expect(candidates).toEqual(expect.arrayContaining([named, starred, plain]));

    await repo.update(named, { name: 'Now Named' });
    await repo.setFavorite(admin.id, starred, true);
    const deleted = await repo.delete(candidates, { onlyUnneeded: true });

    expect(deleted.map((row) => row.personGroupId)).toContain(plain);
    expect(deleted.map((row) => row.personGroupId)).not.toContain(named);
    expect(deleted.map((row) => row.personGroupId)).not.toContain(starred);
    const left = (await db.selectFrom('family_person').select('personGroupId').execute()).map(
      (row) => row.personGroupId,
    );
    expect(left).toEqual(expect.arrayContaining([named, starred]));
    expect(left).not.toContain(plain);
  });
  it('waits for a star that is being added and then keeps the person', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const person = await repo.createPerson(familyId, {});

    // the star is written but not yet committed when the cleanup starts
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const inserted = new Promise<void>((resolve) => (written = resolve));
    const starring = db.transaction().execute(async (trx) => {
      await trx.insertInto('family_person_favorite').values({ userId: admin.id, personGroupId: person }).execute();
      written();
      await gate;
    });
    await inserted;

    const cleaning = repo.delete([person], { onlyUnneeded: true });
    // the cleanup is blocked on the star's lock; give it time to get there, then let the star commit
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await starring;

    expect(await cleaning).toEqual([]);
    const left = await db
      .selectFrom('family_person')
      .select('personGroupId')
      .where('personGroupId', '=', person)
      .executeTakeFirst();
    expect(left).toBeDefined();
  });
  it('a delete waits for a relation being added and then refuses', async () => {
    const { ctx } = setup(PersonService);
    const { familyId } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const person = await repo.createPerson(familyId, { name: 'Amy' });
    const other = await repo.createPerson(familyId, { name: 'Bo' });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const inserted = new Promise<void>((resolve) => (written = resolve));
    const relating = db.transaction().execute(async (trx) => {
      await lockFamilyGraph(trx, familyId);
      await trx
        .insertInto('family_relation')
        .values({ familyId, personGroupId: other, relatedPersonGroupId: person, type: 'sibling' })
        .execute();
      written();
      await gate;
    });
    await inserted;

    const deleting = repo.delete([person], { notInTreeOf: familyId });
    const outcome = deleting.then(() => 'deleted').catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await relating;

    expect(await outcome).toBeInstanceOf(PersonInFamilyTreeError);
    expect(
      await db.selectFrom('family_person').select('personGroupId').where('personGroupId', '=', person).execute(),
    ).toHaveLength(1);
  });

  it('a merge waits for a star being added to a source and carries it to the target', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const target = await repo.createPerson(familyId, { name: 'Amy' });
    const source = await repo.createPerson(familyId, { name: 'Amy B' });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const inserted = new Promise<void>((resolve) => (written = resolve));
    const starring = db.transaction().execute(async (trx) => {
      await trx.insertInto('family_person_favorite').values({ userId: admin.id, personGroupId: source }).execute();
      written();
      await gate;
    });
    await inserted;

    const merging = family.mergeFamilyPeople(familyId, target, [source], () => ({ values: {}, relations: [] }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await starring;
    expect((await merging).mergedIds).toEqual([source]);

    const stars = await db.selectFrom('family_person_favorite').select(['userId', 'personGroupId']).execute();
    expect(stars).toEqual([{ userId: admin.id, personGroupId: target }]);
  });
  it('a merge and a face being moved to the target do not deadlock', async () => {
    const { ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const family = ctx.get(FamilyRepository);
    const target = await repo.createPerson(familyId, { name: 'Amy' });
    const source = await repo.createPerson(familyId, { name: 'Amy B' });
    const { faceId } = await addFace(ctx, { ownerId: admin.id, personGroupId: source });

    // the move locks the face first and asks for the target's person_group only after the merge has started
    let proceed!: () => void;
    const go = new Promise<void>((resolve) => (proceed = resolve));
    let locked!: () => void;
    const faceLocked = new Promise<void>((resolve) => (locked = resolve));
    const moving = db.transaction().execute(async (trx) => {
      await trx.selectFrom('asset_face').select('id').where('id', '=', faceId).forUpdate().execute();
      locked();
      await go;
      await trx.updateTable('asset_face').set({ personGroupId: target }).where('id', '=', faceId).execute();
    });
    await faceLocked;

    const merging = family.mergeFamilyPeople(familyId, target, [source], () => ({ values: {}, relations: [] }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    proceed();
    const results = await Promise.allSettled([moving, merging]);

    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    const face = await db
      .selectFrom('asset_face')
      .select('personGroupId')
      .where('id', '=', faceId)
      .executeTakeFirstOrThrow();
    expect(face.personGroupId).toBe(target);
  });
});
