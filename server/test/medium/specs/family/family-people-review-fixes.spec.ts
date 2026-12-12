/* eslint-disable unicorn/no-await-expression-member */
import { Kysely } from 'kysely';
import { vi } from 'vitest';
import { AssetVisibility, SourceType } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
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
import { PersonRepository } from 'src/repositories/person.repository.js';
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
