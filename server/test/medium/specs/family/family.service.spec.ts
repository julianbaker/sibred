import { Kysely } from 'kysely';
import { AlbumUserRole } from 'src/enum.js';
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
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = () =>
  newMediumService(FamilyService, {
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

type Ctx = ReturnType<typeof setup>['ctx'];

const getUser = (ctx: Ctx, id: string) =>
  ctx.database.selectFrom('user').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

const clusterOf = async (ctx: Ctx, id: string) => {
  const user = await getUser(ctx, id);
  return user.clusterGroupId;
};

const getPartners = (ctx: Ctx) =>
  ctx.database.selectFrom('partner').select(['sharedById', 'sharedWithId', 'inTimeline']).execute();

/** Publishes an album to the family, as its owner does with FamilyAlbumService. */
const publishAlbum = (ctx: Ctx, albumId: string, ownerId: string) =>
  ctx.database.insertInto('family_album').values({ albumId, publishedAt: new Date(), publishedBy: ownerId }).execute();

const getAlbumRole = async (ctx: Ctx, albumId: string, userId: string) => {
  const row = await ctx.database
    .selectFrom('album_user')
    .select('role')
    .where('albumId', '=', albumId)
    .where('userId', '=', userId)
    .executeTakeFirst();
  return row?.role;
};

/** A family with an admin, created the way the API does it. */
const newFamily = async ({ sut, ctx }: ReturnType<typeof setup>) => {
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  const family = await sut.create(adminAuth, { name: 'Bakers' });
  return { admin, adminAuth, family };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  // one family per server: each test starts without one
  await defaultDatabase.deleteFrom('family').execute();
  // people that earlier tests left behind would be taken into the new family
  await defaultDatabase.deleteFrom('person_group').execute();
  await defaultDatabase.deleteFrom('partner').execute();
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe(FamilyService.name, () => {
  describe('branding', () => {
    it('shows "sibred" until an admin sets a wordmark, and only admins can', async () => {
      const setupResult = setup();
      const { sut, ctx } = setupResult;
      const { family, adminAuth } = await newFamily(setupResult);
      const { user: member } = await ctx.newUser();
      await sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      expect(await sut.getBranding()).toEqual({ wordmark: 'sibred', appUrl: null });

      const updated = await sut.update(adminAuth, { wordmark: '  The Bakers  ', name: 'Baker family' });
      expect(updated).toEqual(expect.objectContaining({ id: family.id, name: 'Baker family', wordmark: 'The Bakers' }));
      expect(await sut.getBranding()).toEqual({ wordmark: 'The Bakers', appUrl: null });

      await expect(sut.update(factory.auth({ user: member }), { wordmark: 'Mine' })).rejects.toThrow(
        'Only a family admin',
      );

      await sut.update(adminAuth, { wordmark: '' });
      expect(await sut.getBranding()).toEqual({ wordmark: 'sibred', appUrl: null });
    });
  });

  describe('create', () => {
    it('makes the admin the first family admin, in their own cluster group', async () => {
      const ctx = setup();
      const { admin, family } = await newFamily(ctx);

      expect(family).toEqual(
        expect.objectContaining({
          name: 'Bakers',
          role: FamilyRole.Admin,
          members: [expect.objectContaining({ userId: admin.id, role: FamilyRole.Admin })],
        }),
      );
      const stored = await ctx.ctx.database.selectFrom('family').selectAll().executeTakeFirstOrThrow();
      expect(stored.clusterGroupId).toBe(await clusterOf(ctx.ctx, admin.id));
    });

    it('rejects a user who is not a server admin', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      await expect(sut.create(factory.auth({ user }), {})).rejects.toThrow('Only a server admin');
    });

    it('allows only one family per server', async () => {
      const ctx = setup();
      await newFamily(ctx);
      const { user: other } = await ctx.ctx.newUser({ isAdmin: true });
      await expect(ctx.sut.create(factory.auth({ user: { ...other, isAdmin: true } }), {})).rejects.toThrow(
        'A family already exists',
      );
    });

    it('is refused while the feature is off', async () => {
      process.env.IMMICH_FAMILY_ENABLED = 'false';
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser({ isAdmin: true });
      await expect(sut.create(factory.auth({ user: { ...user, isAdmin: true } }), {})).rejects.toThrow('not enabled');
    });
  });

  describe('addMember', () => {
    it('moves the user into the family cluster group and writes no partner rows', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { user: member } = await ctx.ctx.newUser();

      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      expect(await clusterOf(ctx.ctx, member.id)).toBe(await clusterOf(ctx.ctx, admin.id));
      expect(await getPartners(ctx.ctx)).toEqual([]);
    });

    it('opens published albums to the new member through the family rule, with no album rows', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { album } = await ctx.ctx.newAlbum({ ownerId: admin.id });
      await publishAlbum(ctx.ctx, album.id, admin.id);
      const { user: viewer } = await ctx.ctx.newUser();
      const { user: member } = await ctx.ctx.newUser();

      await ctx.sut.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      expect(await getAlbumRole(ctx.ctx, album.id, viewer.id)).toBeUndefined();
      expect(await getAlbumRole(ctx.ctx, album.id, member.id)).toBeUndefined();
      expect(await getAlbumRole(ctx.ctx, album.id, admin.id)).toBe(AlbumUserRole.Owner);
    });

    it('does not add the new member to private albums', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { album } = await ctx.ctx.newAlbum({ ownerId: admin.id });
      const { user: member } = await ctx.ctx.newUser();

      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      expect(await getAlbumRole(ctx.ctx, album.id, member.id)).toBeUndefined();
    });

    it('keeps the new member’s own albums private', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { user: member } = await ctx.ctx.newUser();
      const { album } = await ctx.ctx.newAlbum({ ownerId: member.id });

      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      expect(await getAlbumRole(ctx.ctx, album.id, admin.id)).toBeUndefined();
    });

    it('rejects a member who is not a family admin', async () => {
      const ctx = setup();
      const { adminAuth } = await newFamily(ctx);
      const { user: member } = await ctx.ctx.newUser();
      const { user: other } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      await expect(
        ctx.sut.addMember(factory.auth({ user: member }), { userId: other.id, role: FamilyRole.Member }),
      ).rejects.toThrow('Only a family admin');
    });

    it('rejects a user who is already a member', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      await expect(ctx.sut.addMember(adminAuth, { userId: admin.id, role: FamilyRole.Member })).rejects.toThrow(
        'already in a family',
      );
    });
  });

  describe('updateMember', () => {
    it('removes edit rights when a member becomes a viewer', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { album } = await ctx.ctx.newAlbum({ ownerId: admin.id });
      await publishAlbum(ctx.ctx, album.id, admin.id);
      const { user: member } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
      // the owner made them an editor
      await ctx.ctx.database
        .updateTable('album_user')
        .set({ role: AlbumUserRole.Editor })
        .where('albumId', '=', album.id)
        .where('userId', '=', member.id)
        .execute();

      await ctx.sut.updateMember(adminAuth, member.id, { role: FamilyRole.Viewer });

      expect(await getAlbumRole(ctx.ctx, album.id, member.id)).toBeUndefined();
      expect(await getAlbumRole(ctx.ctx, album.id, admin.id)).toBe(AlbumUserRole.Owner);
    });

    it('keeps at least one admin', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      await expect(ctx.sut.updateMember(adminAuth, admin.id, { role: FamilyRole.Member })).rejects.toThrow(
        'at least one admin',
      );
    });
  });

  describe('removeMember', () => {
    it('locks the person out but changes no sharing and leaves their cluster group alone', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { album } = await ctx.ctx.newAlbum({ ownerId: admin.id });
      await publishAlbum(ctx.ctx, album.id, admin.id);
      const { user: member } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
      const partnersBefore = await getPartners(ctx.ctx);
      const adminCluster = await clusterOf(ctx.ctx, admin.id);

      await ctx.sut.removeMember(adminAuth, member.id);

      expect(await getPartners(ctx.ctx)).toEqual(partnersBefore);
      expect(await getAlbumRole(ctx.ctx, album.id, member.id)).toBeUndefined();
      expect(await clusterOf(ctx.ctx, member.id)).toBe(adminCluster);
      // they are no longer a member: nothing of the family opens for them as a member
      await expect(ctx.sut.getMyFamily(factory.auth({ user: member }))).rejects.toThrow('not in a family');
      const family = await ctx.sut.getMyFamily(adminAuth);
      expect(family.members.map(({ userId }) => userId)).toEqual([admin.id]);
    });

    it('lists the removed member for admins only, with their former role', async () => {
      const ctx = setup();
      const { adminAuth } = await newFamily(ctx);
      const { user: member } = await ctx.ctx.newUser();
      const { user: viewer } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
      await ctx.sut.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });

      await ctx.sut.removeMember(adminAuth, viewer.id);

      const asAdmin = await ctx.sut.getMyFamily(adminAuth);
      expect(asAdmin.removedMembers).toEqual([
        {
          userId: viewer.id,
          name: viewer.name,
          email: viewer.email,
          role: FamilyRole.Viewer,
          removedAt: expect.any(Date),
          pendingDeletion: false,
          canRestore: true,
          canDeleteAccount: true,
        },
      ]);
      const asMember = await ctx.sut.getMyFamily(factory.auth({ user: member }));
      expect(asMember.removedMembers).toEqual([]);
      expect(asMember.members.map(({ userId }) => userId)).not.toContain(viewer.id);
    });

    it('refuses removing yourself, a server admin, someone who is not a member, or someone already removed', async () => {
      const ctx = setup();
      const { adminAuth } = await newFamily(ctx);
      const { user: serverAdmin } = await ctx.ctx.newUser({ isAdmin: true });
      const { user: member } = await ctx.ctx.newUser();
      const { user: outsider } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: serverAdmin.id, role: FamilyRole.Member });
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });

      await expect(ctx.sut.removeMember(adminAuth, adminAuth.user.id)).rejects.toThrow('cannot remove yourself');
      await expect(ctx.sut.removeMember(adminAuth, serverAdmin.id)).rejects.toThrow('Take away their admin rights');
      await expect(ctx.sut.removeMember(adminAuth, outsider.id)).rejects.toThrow('Not a member');
      await ctx.sut.removeMember(adminAuth, member.id);
      await expect(ctx.sut.removeMember(adminAuth, member.id)).rejects.toThrow('Not a member');
    });

    it('keeps at least one admin (decided under the family lock, even when the caller is not a member)', async () => {
      const ctx = setup();
      const { admin, family } = await newFamily(ctx);
      const { user: other } = await ctx.ctx.newUser();

      const result = await ctx.ctx.get(FamilyRepository).removeMemberChecked(family.id, admin.id, other.id);

      expect(result).toEqual({ result: 'last-admin' });
    });

    it('records the removal in the history, with the former role', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { user: member } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Viewer });

      await ctx.sut.removeMember(adminAuth, member.id);

      const [latest] = await ctx.sut.getHistory(adminAuth, { take: 1, skip: 0 });
      expect(latest).toEqual(
        expect.objectContaining({
          action: 'member.remove',
          userId: admin.id,
          entityId: member.id,
          before: { role: 'viewer' },
          after: null,
        }),
      );
    });
  });

  describe('history', () => {
    it('records who added and changed members', async () => {
      const ctx = setup();
      const { admin, adminAuth } = await newFamily(ctx);
      const { user: member } = await ctx.ctx.newUser();
      await ctx.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
      await ctx.sut.updateMember(adminAuth, member.id, { role: FamilyRole.Viewer });

      const history = await ctx.sut.getHistory(adminAuth, { take: 10, skip: 0 });
      expect(history.map(({ action }) => action)).toEqual(['member.role.update', 'member.add', 'family.create']);
      expect(history[0]).toEqual(
        expect.objectContaining({
          userId: admin.id,
          entityId: member.id,
          before: { role: 'member' },
          after: { role: 'viewer' },
        }),
      );
    });
  });

  describe('setupFromCli', () => {
    it('turns an existing admin library into the family, with its people as they are', async () => {
      const { sut, ctx } = setup();
      const { user: admin } = await ctx.newUser({ isAdmin: true });
      const { asset } = await ctx.newAsset({ ownerId: admin.id });
      // a server that recognized people before the family existed has person groups but no family people yet
      const group = await ctx.database
        .insertInto('person_group')
        .values({ clusterGroupId: admin.clusterGroupId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await ctx.newAssetFace({ assetId: asset.id, personGroupId: group.id });

      const report = await sut.setupFromCli({ email: admin.email, name: 'Test family' });

      expect(report).toEqual(
        expect.objectContaining({
          familyName: 'Test family',
          members: 1,
          assets: 1,
          people: 1,
          faces: 1,
          facesWithPerson: 1,
        }),
      );
      const familyPerson = await ctx.database
        .selectFrom('family_person')
        .selectAll()
        .where('personGroupId', '=', group.id)
        .executeTakeFirstOrThrow();
      expect(familyPerson.familyId).toBe(report.familyId);
    });

    it('is safe to run again', async () => {
      const { sut, ctx } = setup();
      const { user: admin } = await ctx.newUser({ isAdmin: true });
      await ctx.newPerson({ ownerId: admin.id, name: 'Grandma' });

      const first = await sut.setupFromCli({ email: admin.email });
      const second = await sut.setupFromCli({ email: admin.email });

      expect(second).toEqual(first);
    });

    it('refuses an unknown email', async () => {
      const { sut } = setup();
      await expect(sut.setupFromCli({ email: 'nobody@example.com' })).rejects.toThrow('No user with the email');
    });
  });

  describe('addMemberFromCli', () => {
    it('brings an existing account into the family, with its photos, and copies no people', async () => {
      const { sut, ctx } = setup();
      const { user: admin } = await ctx.newUser({ isAdmin: true });
      const { user: cousin } = await ctx.newUser();
      await ctx.newAsset({ ownerId: cousin.id });
      const first = await sut.setupFromCli({ email: admin.email });
      await ctx.newPerson({ familyId: first.familyId, name: 'Cousin friend' });

      const report = await sut.addMemberFromCli({ email: cousin.email, role: FamilyRole.Member });

      expect(report).toEqual(expect.objectContaining({ members: 2, assets: 1, namedPeople: 1, people: 1 }));
      expect(await clusterOf(ctx, cousin.id)).toBe(await clusterOf(ctx, admin.id));
    });

    it('needs the family to exist first', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      await expect(sut.addMemberFromCli({ email: user.email, role: FamilyRole.Member })).rejects.toThrow(
        'Create the family first',
      );
    });
  });
});
