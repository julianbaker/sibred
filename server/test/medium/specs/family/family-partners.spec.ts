import { Kysely, sql } from 'kysely';
import { SharingDirection } from 'src/enum.js';
import { getFamilyPeerIds, getUploadRecipients } from 'src/family/family-partner.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MapRepository } from 'src/repositories/map.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { up as grantBackfillUp } from 'src/schema/migrations/1795670000000-FamilyPartnerGrantBackfill.js';
import { MapService } from 'src/services/map.service.js';
import { PartnerService } from 'src/services/partner.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

// The partner rows between family members are managed by the server and never exposed.

let defaultDatabase: Kysely<DB>;

const setup = () => {
  const partners = newMediumService(PartnerService, {
    database: defaultDatabase,
    real: [AccessRepository, FamilyRepository, PartnerRepository, UserRepository],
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
  return { sut: partners.sut, ctx: partners.ctx, family: family.sut };
};

/** A family of two, and a friend outside the family who shares with the member the stock way. */
const newFamilyAndFriend = async ({ ctx, family }: ReturnType<typeof setup>) => {
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: member } = await ctx.newUser();
  const { user: friend } = await ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await family.create(adminAuth, {});
  await family.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
  await ctx.newPartner({ sharedById: friend.id, sharedWithId: member.id });
  return { admin, adminAuth, member: factory.auth({ user: member }), friend };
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

describe('family partner sharing', () => {
  it('lists only partners outside the family', async () => {
    const setupResult = setup();
    const { member, friend } = await newFamilyAndFriend(setupResult);

    const sharedWithMe = await setupResult.sut.search(member, { direction: SharingDirection.SharedWith });
    expect(sharedWithMe.map(({ id }) => id)).toEqual([friend.id]);

    const sharedByMe = await setupResult.sut.search(member, { direction: SharingDirection.SharedBy });
    expect(sharedByMe).toEqual([]);
  });

  it('refuses to stop sharing with a family member', async () => {
    const setupResult = setup();
    const { admin, member } = await newFamilyAndFriend(setupResult);

    await expect(setupResult.sut.remove(member, admin.id)).rejects.toThrow('Sharing within the family is automatic');
    await expect(setupResult.sut.update(member, admin.id, { inTimeline: false })).rejects.toThrow(
      'Sharing within the family is automatic',
    );
  });

  it('leaves sharing with someone outside the family as it is in stock Immich', async () => {
    const setupResult = setup();
    const { member, friend } = await newFamilyAndFriend(setupResult);

    await expect(setupResult.sut.update(member, friend.id, { inTimeline: false })).resolves.toEqual(
      expect.objectContaining({ id: friend.id, inTimeline: false }),
    );
  });

  it('tells every family member about a new upload, and only the owner outside the family', async () => {
    const setupResult = setup();
    const { admin, member, friend } = await newFamilyAndFriend(setupResult);
    const family = setupResult.ctx.get(FamilyRepository);

    const recipients = await getUploadRecipients(family, member.user.id);
    expect(new Set(recipients)).toEqual(new Set([member.user.id, admin.id]));
    expect(await getUploadRecipients(family, friend.id)).toBe(friend.id);
  });

  it('puts the whole family on the map, even with the partner switch off', async () => {
    const setupResult = setup();
    const { admin, member, friend } = await newFamilyAndFriend(setupResult);
    const map = newMediumService(MapService, {
      database: defaultDatabase,
      real: [AlbumRepository, FamilyRepository, PartnerRepository],
      mock: [LoggingRepository, MapRepository],
    });
    map.ctx.getMock(MapRepository).getMapMarkers.mockResolvedValue([]);

    await map.sut.getMapMarkers(member, { withPartners: false });

    const [, userIds] = map.ctx.getMock(MapRepository).getMapMarkers.mock.calls[0];
    expect(new Set(userIds)).toEqual(new Set([member.user.id, admin.id]));
    expect(userIds).not.toContain(friend.id);
  });

  it('records rows the family wrote before grants existed, so taking back the family sharing ends it', async () => {
    const setupResult = setup();
    const { admin, member, friend } = await newFamilyAndFriend(setupResult);
    // sharing the admin and the member had set up themselves before the family
    await defaultDatabase
      .updateTable('partner')
      .set({ createdAt: sql`now() - interval '30 days'` })
      .where('sharedById', '=', member.user.id)
      .where('sharedWithId', '=', admin.id)
      .execute();
    // as on a server whose family predates the grant table: nothing recorded
    await defaultDatabase.deleteFrom('family_partner_grant').execute();

    await grantBackfillUp(defaultDatabase as Kysely<any>);
    await setupResult.family.releaseSharingFromCli();

    const rows = await defaultDatabase.selectFrom('partner').select(['sharedById', 'sharedWithId']).execute();
    expect(rows).toEqual(
      expect.arrayContaining([
        { sharedById: member.user.id, sharedWithId: admin.id },
        { sharedById: friend.id, sharedWithId: member.user.id },
      ]),
    );
    expect(rows).not.toContainEqual({ sharedById: admin.id, sharedWithId: member.user.id });
    expect(rows).toHaveLength(2);
  });
  describe('after a member is removed', () => {
    it('keeps their photos shared and hidden: the partner rows stay, and they are still a family peer', async () => {
      const setupResult = setup();
      const { admin, adminAuth, member } = await newFamilyAndFriend(setupResult);
      const before = await defaultDatabase
        .selectFrom('partner')
        .select(['sharedById', 'sharedWithId', 'inTimeline'])
        .execute();

      await setupResult.family.removeMember(adminAuth, member.user.id);

      const after = await defaultDatabase
        .selectFrom('partner')
        .select(['sharedById', 'sharedWithId', 'inTimeline'])
        .execute();
      expect(new Set(after.map((row) => `${row.sharedById}>${row.sharedWithId}`))).toEqual(
        new Set(before.map((row) => `${row.sharedById}>${row.sharedWithId}`)),
      );
      const family = setupResult.ctx.get(FamilyRepository);
      const peers = await getFamilyPeerIds(family, admin.id);
      expect(peers.has(member.user.id)).toBe(true);
      // the managed rows from them stay out of the admin's partner list
      const shared = await setupResult.sut.search(factory.auth({ user: admin }), {
        direction: SharingDirection.SharedWith,
      });
      expect(shared.map(({ id }) => id)).not.toContain(member.user.id);
    });

    it('is left out of upload notifications, and nobody is told when they upload', async () => {
      const setupResult = setup();
      const { admin, adminAuth, member } = await newFamilyAndFriend(setupResult);
      const family = setupResult.ctx.get(FamilyRepository);

      await setupResult.family.removeMember(adminAuth, member.user.id);

      expect(await getUploadRecipients(family, admin.id)).toBe(admin.id);
      expect(await getUploadRecipients(family, member.user.id)).toBe(member.user.id);
    });

    it('still puts their photos on the map for the rest of the family', async () => {
      const setupResult = setup();
      const { admin, adminAuth, member } = await newFamilyAndFriend(setupResult);
      await setupResult.family.removeMember(adminAuth, member.user.id);
      const map = newMediumService(MapService, {
        database: defaultDatabase,
        real: [AlbumRepository, FamilyRepository, PartnerRepository],
        mock: [LoggingRepository, MapRepository],
      });
      map.ctx.getMock(MapRepository).getMapMarkers.mockResolvedValue([]);

      await map.sut.getMapMarkers(factory.auth({ user: admin }), { withPartners: false });

      const [, userIds] = map.ctx.getMock(MapRepository).getMapMarkers.mock.calls[0];
      expect(new Set(userIds)).toEqual(new Set([admin.id, member.user.id]));
    });

    it("writes a new member's sharing from the removed member, and none to the removed member", async () => {
      const setupResult = setup();
      const { admin, adminAuth, member } = await newFamilyAndFriend(setupResult);
      await setupResult.family.removeMember(adminAuth, member.user.id);
      await defaultDatabase.deleteFrom('partner').execute();
      const { user: newcomer } = await setupResult.ctx.newUser();

      await setupResult.family.addMember(adminAuth, { userId: newcomer.id, role: FamilyRole.Member });

      const rows = await defaultDatabase.selectFrom('partner').select(['sharedById', 'sharedWithId']).execute();
      const pairs = new Set(rows.map((row) => `${row.sharedById}>${row.sharedWithId}`));
      expect(pairs).toEqual(
        new Set([
          `${admin.id}>${newcomer.id}`,
          `${newcomer.id}>${admin.id}`,
          `${member.user.id}>${admin.id}`,
          `${member.user.id}>${newcomer.id}`,
        ]),
      );
    });
  });
});
