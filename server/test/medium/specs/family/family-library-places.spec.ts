import { Kysely } from 'kysely';
import { AssetType, AssetVisibility } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

// The Library's City filter lists every place the Library can show, videos included, one entry per
// (city, state, country): "Paris, France" and "Paris, Texas" stay apart.

let defaultDatabase: Kysely<DB>;

const setup = () =>
  newMediumService(FamilyService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      AlbumRepository,
      ClusterGroupRepository,
      FamilyRepository,
      PartnerRepository,
      PersonRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, EventRepository],
  });

type Place = { city: string; state?: string | null; country?: string | null };

const newPlaced = async (
  { ctx }: ReturnType<typeof setup>,
  ownerId: string,
  place: Place,
  asset: { type?: AssetType; visibility?: AssetVisibility; deletedAt?: Date } = {},
) => {
  const { asset: created } = await ctx.newAsset({ ownerId, ...asset });
  await ctx.newExif({ assetId: created.id, state: null, country: null, ...place });
};

const newFamily = async (s: ReturnType<typeof setup>) => {
  const { ctx, sut } = s;
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: member } = await ctx.newUser();
  const { user: stranger } = await ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await sut.create(adminAuth, {});
  await sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
  return { admin, member, stranger, memberAuth: factory.auth({ user: member }) };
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

describe('family library places', () => {
  it('keeps cities of one name apart and lists a place once', async () => {
    const s = setup();
    const { admin, member, memberAuth } = await newFamily(s);
    await newPlaced(s, admin.id, { city: 'Paris', state: 'Île-de-France', country: 'France' });
    await newPlaced(s, member.id, { city: 'Paris', state: 'Île-de-France', country: 'France' });
    await newPlaced(s, member.id, { city: 'Paris', state: 'Texas', country: 'United States of America' });
    await newPlaced(s, member.id, { city: 'Tokyo', state: null, country: 'Japan' });

    expect(await s.sut.getLibraryPlaces(memberAuth)).toEqual([
      { city: 'Paris', state: 'Île-de-France', country: 'France' },
      { city: 'Paris', state: 'Texas', country: 'United States of America' },
      { city: 'Tokyo', state: null, country: 'Japan' },
    ]);
  });

  it('counts a city with only videos, and every family member’s photos', async () => {
    const s = setup();
    const { admin, memberAuth } = await newFamily(s);
    await newPlaced(s, admin.id, { city: 'Oslo', country: 'Norway' }, { type: AssetType.Video });

    expect(await s.sut.getLibraryPlaces(memberAuth)).toEqual([{ city: 'Oslo', state: null, country: 'Norway' }]);
  });

  it('leaves out archived, locked and trashed photos, photos without a city, and people outside the family', async () => {
    const s = setup();
    const { admin, stranger, memberAuth } = await newFamily(s);
    await newPlaced(s, admin.id, { city: 'Archived' }, { visibility: AssetVisibility.Archive });
    await newPlaced(s, admin.id, { city: 'Locked' }, { visibility: AssetVisibility.Locked });
    await newPlaced(s, admin.id, { city: 'Trashed' }, { deletedAt: new Date() });
    await newPlaced(s, admin.id, { city: '' });
    await newPlaced(s, admin.id, { city: null as unknown as string });
    await newPlaced(s, stranger.id, { city: 'Elsewhere' });

    expect(await s.sut.getLibraryPlaces(memberAuth)).toEqual([]);
  });
});
