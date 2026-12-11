import { Kysely } from 'kysely';
import { FamilyInviteService } from 'src/family/family-invite.service.js';
import { FamilyInviteStatus, FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { NotificationRepository } from 'src/repositories/notification.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const real = [
  AccessRepository,
  AlbumRepository,
  ClusterGroupRepository,
  ConfigRepository,
  CryptoRepository,
  FamilyRepository,
  NotificationRepository,
  PersonRepository,
  SessionRepository,
  SystemMetadataRepository,
  UserRepository,
];

/** Invite links need the External Domain, so the tests start with it set. */
const setServerAddress = async ({ ctx }: Setup, externalDomain: string) => {
  const config = await ctx.getConfig({ withCache: false });
  await ctx.updateConfig({ ...config, server: { ...config.server, externalDomain } });
};

const setup = () => {
  const invites = newMediumService(FamilyInviteService, {
    database: defaultDatabase,
    real,
    mock: [LoggingRepository, EventRepository, WebsocketRepository],
  });
  invites.ctx.getMock(EventRepository).emit.mockResolvedValue();
  invites.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  const family = newMediumService(FamilyService, {
    database: defaultDatabase,
    real,
    mock: [LoggingRepository, EventRepository],
  });
  return { sut: invites.sut, ctx: invites.ctx, family: family.sut };
};

type Setup = ReturnType<typeof setup>;

const loginDetails = { isSecure: false, clientIp: '127.0.0.1', deviceType: 'test', deviceOS: 'test', appVersion: null };

let emailCounter = 0;
const newEmail = () => `relative-${Date.now()}-${emailCounter++}@family.test`;

const newFamily = async ({ ctx, family }: Setup) => {
  const { user: admin } = await ctx.newUser({ isAdmin: true });
  const { user: member } = await ctx.newUser();
  const { user: viewer } = await ctx.newUser();
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await family.create(adminAuth, { name: 'Bakers' });
  await family.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
  await family.addMember(adminAuth, { userId: viewer.id, role: FamilyRole.Viewer });
  return {
    admin,
    adminAuth,
    memberAuth: factory.auth({ user: member }),
    viewerAuth: factory.auth({ user: viewer }),
  };
};

const accept = (sut: FamilyInviteService, token: string, email = newEmail()) =>
  sut.accept({ token, name: 'Cousin Ann', email, password: 'a-good-password' }, loginDetails);

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  await defaultDatabase.deleteFrom('family').execute();
  await defaultDatabase.deleteFrom('partner').execute();
  await setServerAddress(setup(), 'https://photos.example.com');
});

afterAll(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe(FamilyInviteService.name, () => {
  describe('links', () => {
    it('shows the token once, when the link is created', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);

      const invite = await setupResult.sut.create(adminAuth, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 });
      expect(invite.token).toEqual(expect.any(String));
      expect(invite.path).toBe(`/invite/${invite.token}`);
      expect(invite.url).toBe(`https://photos.example.com/invite/${invite.token}`);
      expect(invite.status).toBe(FamilyInviteStatus.Active);

      const [listed] = await setupResult.sut.getAll(adminAuth);
      expect(listed.id).toBe(invite.id);
      expect(listed.token).toBeUndefined();
    });

    it('refuses to create a link or a request while the server address is not set', async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      await setServerAddress(setupResult, '');

      await expect(
        setupResult.sut.create(adminAuth, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 }),
      ).rejects.toThrow('Set the server address');
      await expect(setupResult.sut.createRequest(memberAuth, { name: 'Cousin Ann' })).rejects.toThrow(
        'Set the server address',
      );
      expect(await setupResult.sut.getAll(adminAuth)).toEqual([]);
    });

    it('lets only family admins create links', async () => {
      const setupResult = setup();
      const { memberAuth } = await newFamily(setupResult);
      await expect(
        setupResult.sut.create(memberAuth, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 }),
      ).rejects.toThrow('Only a family admin');
    });

    it('previews the family without signing in', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);
      const { token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Viewer,
        maxUses: 1,
        expiresInDays: 7,
      });

      await expect(setupResult.sut.preview({ token: token! })).resolves.toEqual(
        expect.objectContaining({ familyName: 'Bakers', role: FamilyRole.Viewer, valid: true }),
      );
    });
  });

  describe('accept', () => {
    it('creates the account in the family with the link’s role and signs in', async () => {
      const setupResult = setup();
      const { admin, adminAuth } = await newFamily(setupResult);
      const { token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Viewer,
        maxUses: 1,
        expiresInDays: 7,
      });

      const login = await accept(setupResult.sut, token!);

      expect(login.accessToken).toEqual(expect.any(String));
      const membership = await setupResult.ctx.get(FamilyRepository).getMembership(login.userId);
      expect(membership?.role).toBe(FamilyRole.Viewer);
      const partner = await setupResult.ctx.database
        .selectFrom('partner')
        .selectAll()
        .where('sharedById', '=', admin.id)
        .where('sharedWithId', '=', login.userId)
        .executeTakeFirst();
      expect(partner?.inTimeline).toBe(true);

      const [invite] = await setupResult.sut.getAll(adminAuth);
      expect(invite.status).toBe(FamilyInviteStatus.UsedUp);
      expect(invite.usedBy).toEqual([expect.objectContaining({ userId: login.userId, name: 'Cousin Ann' })]);
    });

    it('refuses a single-use link the second time', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);
      const { token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });

      await accept(setupResult.sut, token!);
      await expect(accept(setupResult.sut, token!)).rejects.toThrow('no longer valid');
    });

    it('lets a multi-use link be used until it expires', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);
      const { token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Member,
        maxUses: null,
        expiresInDays: 7,
      });

      await accept(setupResult.sut, token!);
      await accept(setupResult.sut, token!);

      const [invite] = await setupResult.sut.getAll(adminAuth);
      expect(invite.uses).toBe(2);
      expect(invite.status).toBe(FamilyInviteStatus.Active);
    });

    it('refuses an expired link', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);
      const { id, token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });
      await setupResult.ctx.database
        .updateTable('family_invite')
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where('id', '=', id)
        .execute();

      await expect(setupResult.sut.preview({ token: token! })).resolves.toEqual(
        expect.objectContaining({ valid: false, status: FamilyInviteStatus.Expired }),
      );
      await expect(accept(setupResult.sut, token!)).rejects.toThrow('no longer valid');
    });

    it('refuses a revoked link', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);
      const { id, token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });

      await setupResult.sut.revoke(adminAuth, id);

      await expect(accept(setupResult.sut, token!)).rejects.toThrow('no longer valid');
    });

    it('does not use up the link when the email is already taken', async () => {
      const setupResult = setup();
      const { admin, adminAuth } = await newFamily(setupResult);
      const { token } = await setupResult.sut.create(adminAuth, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });

      await expect(accept(setupResult.sut, token!, admin.email)).rejects.toThrow('Email is not available');

      const [invite] = await setupResult.sut.getAll(adminAuth);
      expect(invite.uses).toBe(0);
    });

    it('refuses an unknown link', async () => {
      const setupResult = setup();
      await newFamily(setupResult);
      await expect(accept(setupResult.sut, 'not-a-real-token-at-all')).rejects.toThrow('Invite link not found');
    });
  });

  describe('requests', () => {
    it('lets a member ask, notifies the admins, and gives the member the approved link', async () => {
      const setupResult = setup();
      const { admin, adminAuth, memberAuth } = await newFamily(setupResult);

      const request = await setupResult.sut.createRequest(memberAuth, { name: 'Cousin Ann', note: 'Mum’s side' });
      expect(request).toEqual(expect.objectContaining({ status: 'pending', path: null }));

      const notifications = await setupResult.ctx.database
        .selectFrom('notification')
        .selectAll()
        .where('userId', '=', admin.id)
        .execute();
      expect(notifications).toEqual([expect.objectContaining({ title: 'Invite request' })]);

      const approved = await setupResult.sut.approveRequest(adminAuth, request.id, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });
      expect(approved.status).toBe('approved');
      expect(approved.path).toMatch(/^\/invite\//);
      expect(approved.url).toBe(`https://photos.example.com${approved.path}`);

      const [mine] = await setupResult.sut.getRequests(memberAuth);
      expect(mine.path).toBe(approved.path);

      await accept(setupResult.sut, approved.path!.replace('/invite/', ''));
      const [afterUse] = await setupResult.sut.getRequests(memberAuth);
      expect(afterUse.path).toBeNull();
    });

    it('refuses to approve while the server address is not set, and the request stays pending', async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      const request = await setupResult.sut.createRequest(memberAuth, { name: 'Cousin Ann' });
      await setServerAddress(setupResult, '');

      await expect(
        setupResult.sut.approveRequest(adminAuth, request.id, {
          role: FamilyRole.Member,
          maxUses: 1,
          expiresInDays: 7,
        }),
      ).rejects.toThrow('Set the server address');

      const [still] = await setupResult.sut.getRequests(adminAuth);
      expect(still).toEqual(expect.objectContaining({ status: 'pending', path: null, url: null }));
      expect(await setupResult.sut.getAll(adminAuth)).toEqual([]);
    });

    it('shows members only their own requests', async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      await setupResult.sut.createRequest(adminAuth, { name: 'Uncle Bob' });
      await setupResult.sut.createRequest(memberAuth, { name: 'Cousin Ann' });

      const mine = await setupResult.sut.getRequests(memberAuth);
      expect(mine.map(({ name }) => name)).toEqual(['Cousin Ann']);
      expect(await setupResult.sut.getRequests(adminAuth)).toHaveLength(2);
    });

    it('does not let viewers ask', async () => {
      const setupResult = setup();
      const { viewerAuth } = await newFamily(setupResult);
      await expect(setupResult.sut.createRequest(viewerAuth, { name: 'Cousin Ann' })).rejects.toThrow(
        'Viewers cannot ask',
      );
    });

    it('declines without creating a link, once', async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      const request = await setupResult.sut.createRequest(memberAuth, { name: 'Cousin Ann' });

      await setupResult.sut.declineRequest(adminAuth, request.id);

      const [declined] = await setupResult.sut.getRequests(memberAuth);
      expect(declined).toEqual(expect.objectContaining({ status: 'declined', path: null }));
      expect(await setupResult.sut.getAll(adminAuth)).toEqual([]);
      await expect(setupResult.sut.declineRequest(adminAuth, request.id)).rejects.toThrow('already decided');
    });
  });
  describe('when a member is removed', () => {
    it('revokes the invites they created, so their links stop working', async () => {
      const setupResult = setup();
      const { adminAuth } = await newFamily(setupResult);
      const { user: coAdmin } = await setupResult.ctx.newUser();
      await setupResult.family.addMember(adminAuth, { userId: coAdmin.id, role: FamilyRole.Admin });
      const coAdminAuth = factory.auth({ user: coAdmin });
      const mine = await setupResult.sut.create(coAdminAuth, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 });
      const others = await setupResult.sut.create(adminAuth, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 });

      await setupResult.family.removeMember(adminAuth, coAdmin.id);

      await expect(accept(setupResult.sut, mine.token!)).rejects.toThrow('no longer valid');
      await expect(accept(setupResult.sut, others.token!)).resolves.toBeDefined();
      const listed = await setupResult.sut.getAll(adminAuth);
      expect(listed.find(({ id }) => id === mine.id)?.status).toBe(FamilyInviteStatus.Revoked);
      const history = await setupResult.family.getHistory(adminAuth, { take: 20, skip: 0 });
      expect(history).toContainEqual(expect.objectContaining({ action: 'invite.revoke', entityId: mine.id }));
    });

    it("declines the invite requests they made, and not anyone else's", async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      const { user: other } = await setupResult.ctx.newUser();
      await setupResult.family.addMember(adminAuth, { userId: other.id, role: FamilyRole.Member });
      const otherAuth = factory.auth({ user: other });
      const theirs = await setupResult.sut.createRequest(otherAuth, { name: 'Cousin Ann' });
      const kept = await setupResult.sut.createRequest(memberAuth, { name: 'Uncle Bob' });

      await setupResult.family.removeMember(adminAuth, other.id);

      const requests = await setupResult.sut.getRequests(adminAuth);
      expect(requests.find(({ id }) => id === theirs.id)?.status).toBe('declined');
      expect(requests.find(({ id }) => id === kept.id)?.status).toBe('pending');
      await expect(
        setupResult.sut.approveRequest(adminAuth, theirs.id, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 }),
      ).rejects.toThrow();
    });

    it('revokes the link an admin made for an approved request of theirs', async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      const { user: asker } = await setupResult.ctx.newUser();
      await setupResult.family.addMember(adminAuth, { userId: asker.id, role: FamilyRole.Member });
      const askerAuth = factory.auth({ user: asker });
      const request = await setupResult.sut.createRequest(askerAuth, { name: 'Cousin Ann' });
      const approved = await setupResult.sut.approveRequest(adminAuth, request.id, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });
      const token = approved.path!.replace('/invite/', '');
      const other = await setupResult.sut.createRequest(memberAuth, { name: 'Uncle Bob' });
      const otherApproved = await setupResult.sut.approveRequest(adminAuth, other.id, {
        role: FamilyRole.Member,
        maxUses: 1,
        expiresInDays: 7,
      });

      await setupResult.family.removeMember(adminAuth, asker.id);

      await expect(accept(setupResult.sut, token)).rejects.toThrow('no longer valid');
      await expect(accept(setupResult.sut, otherApproved.path!.replace('/invite/', ''))).resolves.toBeDefined();
      const history = await setupResult.family.getHistory(adminAuth, { take: 20, skip: 0 });
      expect(history).toContainEqual(
        expect.objectContaining({ action: 'invite.revoke', after: { reason: 'creator or requester removed' } }),
      );
    });

    it('does not notify a removed admin of new invite requests', async () => {
      const setupResult = setup();
      const { adminAuth, memberAuth } = await newFamily(setupResult);
      const { user: coAdmin } = await setupResult.ctx.newUser();
      await setupResult.family.addMember(adminAuth, { userId: coAdmin.id, role: FamilyRole.Admin });
      await setupResult.family.removeMember(adminAuth, coAdmin.id);

      await setupResult.sut.createRequest(memberAuth, { name: 'Cousin Ann' });

      const notifications = await setupResult.ctx.database
        .selectFrom('notification')
        .select('userId')
        .where('userId', '=', coAdmin.id)
        .execute();
      expect(notifications).toEqual([]);
    });
  });
});
