/* eslint-disable unicorn/no-await-expression-member, unicorn/consistent-function-scoping */
import { Kysely } from 'kysely';
import { vi } from 'vitest';
import { AssetVisibility, JobName, SourceType } from 'src/enum.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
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

// A person's picture is served to every member, so it may only ever be cut from a face on a live Timeline or
// Archive photo of the family: never a Locked or Hidden one, never one in the trash.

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
  }: { ownerId: string; personGroupId?: string | null; where?: Where; axis?: number },
) => {
  const { asset } = await ctx.newAsset({ ownerId, ...WHERE[where] });
  const faceId = crypto.randomUUID();
  await db
    .insertInto('asset_face')
    .values({ id: faceId, assetId: asset.id, personGroupId, sourceType: SourceType.MachineLearning })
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

describe.each(PRIVATE)('a person whose only face is on a %s photo', (where) => {
  it('gets no cover from the nightly missing-pictures job', async () => {
    const { sut, ctx, jobs } = setup(MediaService);
    const { familyId, admin } = await newFamily(ctx);
    const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
    await addFace(ctx, { ownerId: admin.id, personGroupId, where });

    await sut.handleQueueGenerateThumbnails({ force: false });

    expect(await person(personGroupId)).toEqual({ faceAssetId: null, thumbnailPath: '' });
    expect(jobs.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.PersonGenerateThumbnail }));
    expect(jobs.queueAll).not.toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ name: JobName.PersonGenerateThumbnail })]),
    );
  });

  it('is not given a picture by the picture job, and a cover set earlier is forgotten with its file', async () => {
    const { sut, ctx, jobs } = setup(MediaService);
    const generateThumbnail = vitest.spyOn(ctx.get(MediaRepository), 'generateThumbnail');
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const personGroupId = await repo.createPerson(familyId, { name: 'Amy' });
    const { faceId } = await addFace(ctx, { ownerId: admin.id, personGroupId, where });
    await repo.update(personGroupId, { faceAssetId: faceId, thumbnailPath: '/data/thumbs/people/amy.jpeg' });

    await expect(sut.handleGeneratePersonThumbnail({ personGroupId })).resolves.not.toBe('failed');

    expect(await person(personGroupId)).toEqual({ faceAssetId: null, thumbnailPath: '' });
    expect(generateThumbnail).not.toHaveBeenCalled();
    expect(jobs.queue).toHaveBeenCalledWith({
      name: JobName.FileDelete,
      data: { files: ['/data/thumbs/people/amy.jpeg'] },
    });
  });

  it('is not named, found or given a cover by an imported face region', async () => {
    const { sut, ctx } = setup(MetadataService);
    const { admin } = await newFamily(ctx);
    const { asset } = await ctx.newAsset({ ownerId: admin.id, ...WHERE[where] });

    await (sut as any).applyTaggedFaces(
      { id: asset.id, ownerId: admin.id, clusterGroupId: 'x', faces: [], originalPath: asset.originalPath },
      {
        RegionInfo: {
          AppliedToDimensions: { W: 1000, H: 100, Unit: 'pixel' },
          RegionList: [{ Type: 'Face', Name: 'Zed', Area: { X: 0.1, Y: 0.4, W: 0.2, H: 0.4, Unit: 'normalized' } }],
        },
      },
    );

    const rows = await db.selectFrom('family_person').select(['name', 'faceAssetId', 'thumbnailPath']).execute();
    expect(rows).toEqual([]);
  });
});

describe('recognition', () => {
  const recognizeAll = async (sut: PersonService, ids: string[]) => {
    for (const id of ids) {
      await sut.handleRecognizeFaces({ id, deferred: true });
    }
  };

  it('does not make a face on a trashed photo the cover of the person it starts', async () => {
    const { sut, ctx } = setup(PersonService);
    const { admin } = await newFamily(ctx);
    const faces = [
      await addFace(ctx, { ownerId: admin.id, axis: 11, where: 'trashed' }),
      await addFace(ctx, { ownerId: admin.id, axis: 11, where: 'trashed' }),
      await addFace(ctx, { ownerId: admin.id, axis: 11, where: 'trashed' }),
    ];

    await recognizeAll(
      sut,
      faces.map(({ faceId }) => faceId),
    );

    const rows = await db.selectFrom('family_person').select(['faceAssetId', 'thumbnailPath']).execute();
    for (const row of rows) {
      expect(row).toEqual({ faceAssetId: null, thumbnailPath: '' });
    }
  });

  it('does not start a person from a Locked photo', async () => {
    const { sut, ctx } = setup(PersonService);
    const { admin } = await newFamily(ctx);
    const faces = [
      await addFace(ctx, { ownerId: admin.id, axis: 12, where: 'locked' }),
      await addFace(ctx, { ownerId: admin.id, axis: 12, where: 'locked' }),
      await addFace(ctx, { ownerId: admin.id, axis: 12, where: 'locked' }),
    ];

    await recognizeAll(
      sut,
      faces.map(({ faceId }) => faceId),
    );

    expect(await db.selectFrom('family_person').select('personGroupId').execute()).toEqual([]);
  });

  it('makes the first face on a live photo the cover of a new person', async () => {
    const { sut, ctx } = setup(PersonService);
    const { admin } = await newFamily(ctx);
    const faces = [
      await addFace(ctx, { ownerId: admin.id, axis: 13 }),
      await addFace(ctx, { ownerId: admin.id, axis: 13 }),
      await addFace(ctx, { ownerId: admin.id, axis: 13 }),
    ];

    await recognizeAll(
      sut,
      faces.map(({ faceId }) => faceId),
    );

    const rows = await db.selectFrom('family_person').select('faceAssetId').execute();
    expect(rows).toHaveLength(1);
    expect(faces.map(({ faceId }) => faceId)).toContain(rows[0].faceAssetId);
  });
});

describe('imported face regions', () => {
  const tags = {
    RegionInfo: {
      AppliedToDimensions: { W: 1000, H: 100, Unit: 'pixel' },
      RegionList: [{ Type: 'Face', Name: 'Zed', Area: { X: 0.1, Y: 0.4, W: 0.2, H: 0.4, Unit: 'normalized' } }],
    },
  };

  it("are imported for a removed member's photo too, and get a cover on it", async () => {
    const { sut, ctx } = setup(MetadataService);
    const { admin, member } = await newFamily(ctx);
    await db.updateTable('family_member').set({ removedAt: new Date() }).where('userId', '=', member.id).execute();
    const { asset } = await ctx.newAsset({ ownerId: member.id });

    await (sut as any).applyTaggedFaces(
      { id: asset.id, ownerId: member.id, clusterGroupId: 'x', faces: [], originalPath: asset.originalPath },
      tags,
    );

    const rows = await db.selectFrom('family_person').select(['name', 'faceAssetId']).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Zed');
    const face = await db
      .selectFrom('asset_face')
      .select('id')
      .where('assetId', '=', asset.id)
      .executeTakeFirstOrThrow();
    expect(rows[0].faceAssetId).toBe(face.id);
    expect(admin.id).toBeDefined();
  });
});

describe('imported face regions on re-extraction', () => {
  const tags = {
    RegionInfo: {
      AppliedToDimensions: { W: 1000, H: 100, Unit: 'pixel' },
      RegionList: [{ Type: 'Face', Name: 'Zed', Area: { X: 0.1, Y: 0.4, W: 0.2, H: 0.4, Unit: 'normalized' } }],
    },
  };
  const run = async (sut: MetadataService, ownerId: string, assetId: string, originalPath: string) => {
    const faces = await db
      .selectFrom('asset_face')
      .select(['id', 'sourceType', 'personGroupId'])
      .where('assetId', '=', assetId)
      .execute();
    await (sut as any).applyTaggedFaces({ id: assetId, ownerId, clusterGroupId: 'x', faces, originalPath }, tags);
  };

  it('keeps the chosen photo as the cover when the same person is read again', async () => {
    const { sut, ctx } = setup(MetadataService);
    const { admin } = await newFamily(ctx);
    const { asset } = await ctx.newAsset({ ownerId: admin.id });
    await run(sut, admin.id, asset.id, asset.originalPath);
    const first = await db
      .selectFrom('family_person')
      .select(['personGroupId', 'faceAssetId'])
      .executeTakeFirstOrThrow();
    await db.updateTable('family_person').set({ thumbnailPath: '/data/thumbs/people/zed.jpeg' }).execute();

    await run(sut, admin.id, asset.id, asset.originalPath);

    const after = await db
      .selectFrom('family_person')
      .select(['personGroupId', 'faceAssetId'])
      .executeTakeFirstOrThrow();
    const face = await db
      .selectFrom('asset_face')
      .select('id')
      .where('assetId', '=', asset.id)
      .executeTakeFirstOrThrow();
    expect(after.personGroupId).toBe(first.personGroupId);
    expect(first.faceAssetId).not.toBe(face.id);
    expect(after.faceAssetId).toBe(face.id);
  });

  it('keeps a cover a member picked while the photo was being read again', async () => {
    const { sut, ctx } = setup(MetadataService);
    const { admin } = await newFamily(ctx);
    const { asset } = await ctx.newAsset({ ownerId: admin.id });
    const { asset: other } = await ctx.newAsset({ ownerId: admin.id });
    await run(sut, admin.id, asset.id, asset.originalPath);
    const person = await db.selectFrom('family_person').select('personGroupId').executeTakeFirstOrThrow();
    const picked = await addFace(ctx, { ownerId: admin.id, personGroupId: person.personGroupId });
    expect(other.id).toBeDefined();
    // the old face is the cover when the read starts; a member picks another face before the cover is written
    const faces = await db
      .selectFrom('asset_face')
      .select(['id', 'sourceType', 'personGroupId'])
      .where('assetId', '=', asset.id)
      .execute();
    await db.updateTable('family_person').set({ faceAssetId: faces[0].id }).execute();
    const family = ctx.get(FamilyRepository);
    const originalSet = family.setPersonCover.bind(family);
    vi.spyOn(family, 'setPersonCover').mockImplementation(async (id, faceId, options) => {
      // a member's choice lands just before the repair writes
      await originalSet(id, picked.faceId);
      return originalSet(id, faceId, options);
    });

    await (sut as any).applyTaggedFaces(
      { id: asset.id, ownerId: admin.id, clusterGroupId: 'x', faces, originalPath: asset.originalPath },
      tags,
    );

    const after = await db.selectFrom('family_person').select('faceAssetId').executeTakeFirstOrThrow();
    expect(after.faceAssetId).toBe(picked.faceId);
  });

  it('does not match a name to an existing person, or save a face, from a Locked photo', async () => {
    const { sut, ctx } = setup(MetadataService);
    const { familyId, admin } = await newFamily(ctx);
    const existing = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Zed' });
    const { asset } = await ctx.newAsset({ ownerId: admin.id, visibility: AssetVisibility.Locked });

    await run(sut, admin.id, asset.id, asset.originalPath);

    expect(await db.selectFrom('asset_face').select('id').where('assetId', '=', asset.id).execute()).toEqual([]);
    expect(await db.selectFrom('family_person').select('personGroupId').execute()).toEqual([
      { personGroupId: existing },
    ]);
  });
});

describe('deleting a face', () => {
  it("gives a person another cover, or none, when the cover's face is deleted", async () => {
    const { sut, ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const personGroupId = await repo.createPerson(familyId, { name: 'Amy' });
    const first = await addFace(ctx, { ownerId: admin.id, personGroupId });
    const second = await addFace(ctx, { ownerId: admin.id, personGroupId });
    await repo.update(personGroupId, { faceAssetId: first.faceId, thumbnailPath: '/data/thumbs/people/amy.jpeg' });

    const auth = (await import('test/small.factory.js')).factory.auth({ user: admin });
    await sut.deleteFace(auth, first.faceId, { force: true });
    expect((await person(personGroupId)).faceAssetId).toBe(second.faceId);

    await sut.deleteFace(auth, second.faceId, { force: false });
    expect(await person(personGroupId)).toEqual({ faceAssetId: null, thumbnailPath: '' });
  });

  it('force-deletes a face that was already soft-deleted', async () => {
    const { sut, ctx } = setup(PersonService);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const personGroupId = await repo.createPerson(familyId, { name: 'Amy' });
    const { faceId } = await addFace(ctx, { ownerId: admin.id, personGroupId });
    const auth = (await import('test/small.factory.js')).factory.auth({ user: admin });

    await sut.deleteFace(auth, faceId, { force: false });
    await sut.deleteFace(auth, faceId, { force: true });

    expect(await repo.getFacePersonGroupId(faceId)).toBeUndefined();
  });
});

describe('FamilyPeopleService old files', () => {
  it('does not wait for a picture that cannot be cut, names the person, and never deletes a file a person points to', async () => {
    const { sut, ctx } = setup(FamilyPeopleService as never) as unknown as ReturnType<typeof setup> & {
      sut: FamilyPeopleService;
    };
    const unlink = (ctx.getMock(StorageRepository) as unknown as { unlink: ReturnType<typeof vi.fn> }).unlink;
    unlink.mockResolvedValue(void 0);
    const { familyId, admin } = await newFamily(ctx);
    const repo = ctx.get(PersonRepository);
    const amy = await repo.createPerson(familyId, { name: 'Amy' });
    const ben = await repo.createPerson(familyId, { name: 'Ben' });
    const amyFace = await addFace(ctx, { ownerId: admin.id, personGroupId: amy });
    const benFace = await addFace(ctx, { ownerId: admin.id, personGroupId: ben });
    await repo.update(amy, { faceAssetId: amyFace.faceId, thumbnailPath: '/data/thumbs/people/amy.jpeg' });
    // Ben has a face but his picture can never be cut
    await repo.update(ben, { faceAssetId: benFace.faceId });
    const metadata = ctx.get(SystemMetadataRepository);
    await metadata.set(
      'family-person-file-cleanup' as never,
      { paths: ['/data/thumbs/old/a.jpeg', '/data/thumbs/people/amy.jpeg'] } as never,
    );
    const warn = vi.spyOn((sut as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn');

    await sut.queueOldFileCleanup(familyId);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Ben'));
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(unlink).toHaveBeenCalledWith('/data/thumbs/old/a.jpeg');
    expect(await metadata.get('family-person-file-cleanup' as never)).toBeFalsy();
  });

  it('keeps a file it could not delete in the list, and tries it again', async () => {
    const { sut, ctx } = setup(FamilyPeopleService as never) as unknown as ReturnType<typeof setup> & {
      sut: FamilyPeopleService;
    };
    const unlink = (ctx.getMock(StorageRepository) as unknown as { unlink: ReturnType<typeof vi.fn> }).unlink;
    const { familyId } = await newFamily(ctx);
    const metadata = ctx.get(SystemMetadataRepository);
    await metadata.set(
      'family-person-file-cleanup' as never,
      { paths: ['/data/thumbs/old/a.jpeg', '/data/thumbs/old/b.jpeg'] } as never,
    );
    unlink.mockResolvedValueOnce(void 0).mockRejectedValueOnce(new Error('EACCES'));

    await sut.queueOldFileCleanup(familyId);
    expect(await metadata.get('family-person-file-cleanup' as never)).toEqual({ paths: ['/data/thumbs/old/b.jpeg'] });

    unlink.mockResolvedValue(void 0);
    await sut.queueOldFileCleanup(familyId);
    expect(unlink).toHaveBeenLastCalledWith('/data/thumbs/old/b.jpeg');
    expect(await metadata.get('family-person-file-cleanup' as never)).toBeFalsy();
  });
});
