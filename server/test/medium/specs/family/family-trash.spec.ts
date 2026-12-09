import { Kysely } from 'kysely';
import { AssetStatus } from 'src/enum.js';
import { FamilyTrashService } from 'src/family/family-trash.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

// Deleting chosen photos from your trash for good touches only the ones that are still yours and still in the trash.

let defaultDatabase: Kysely<DB>;

const setup = () => {
  const trash = newMediumService(FamilyTrashService, {
    database: defaultDatabase,
    real: [AccessRepository, FamilyRepository],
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
  trash.ctx.getMock(JobRepository).queue.mockResolvedValue();
  return { sut: trash.sut, ctx: trash.ctx, family: family.sut };
};

const statusOf = async (id: string) => {
  const asset = await defaultDatabase
    .selectFrom('asset')
    .select('status')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return asset.status;
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  await defaultDatabase.deleteFrom('family').execute();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe('deleting chosen photos from the trash', () => {
  it('deletes only your own photos that are still in the trash', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { user: other } = await ctx.newUser();
    const trashedAt = new Date();
    const { asset: trashed } = await ctx.newAsset({
      ownerId: user.id,
      status: AssetStatus.Trashed,
      deletedAt: trashedAt,
    });
    const { asset: kept } = await ctx.newAsset({ ownerId: user.id, status: AssetStatus.Trashed, deletedAt: trashedAt });
    // recovered on another device between the choice and the confirm
    const { asset: recovered } = await ctx.newAsset({ ownerId: user.id, status: AssetStatus.Active });
    const { asset: theirs } = await ctx.newAsset({
      ownerId: other.id,
      status: AssetStatus.Trashed,
      deletedAt: trashedAt,
    });

    const result = await sut.deleteAssets(factory.auth({ user }), { ids: [trashed.id, recovered.id, theirs.id] });

    expect(result).toEqual({ count: 1 });
    expect(await statusOf(trashed.id)).toBe(AssetStatus.Deleted);
    expect(await statusOf(kept.id)).toBe(AssetStatus.Trashed);
    expect(await statusOf(recovered.id)).toBe(AssetStatus.Active);
    expect(await statusOf(theirs.id)).toBe(AssetStatus.Trashed);
    expect(ctx.getMock(JobRepository).queue).toHaveBeenCalledWith({ name: 'AssetEmptyTrash', data: {} });
  });

  it('queues nothing when none of the photos can go', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user.id, status: AssetStatus.Active });

    expect(await sut.deleteAssets(factory.auth({ user }), { ids: [asset.id] })).toEqual({ count: 0 });
    expect(await statusOf(asset.id)).toBe(AssetStatus.Active);
    expect(ctx.getMock(JobRepository).queue).not.toHaveBeenCalled();
  });

  it('does not let a viewer delete for good', async () => {
    const { sut, ctx, family } = setup();
    const { user: admin } = await ctx.newUser({ isAdmin: true });
    const { user: viewer } = await ctx.newUser();
    const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
    await family.create(adminAuth, {});
    await family.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });
    const { asset } = await ctx.newAsset({ ownerId: viewer.id, status: AssetStatus.Trashed, deletedAt: new Date() });

    await expect(sut.deleteAssets(factory.auth({ user: viewer }), { ids: [asset.id] })).rejects.toThrow('Viewers');
    expect(await statusOf(asset.id)).toBe(AssetStatus.Trashed);
  });
});
