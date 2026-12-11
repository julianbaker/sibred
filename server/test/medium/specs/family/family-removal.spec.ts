import { UnauthorizedException } from '@nestjs/common';
import { hash } from 'bcrypt';
import { Kysely } from 'kysely';
import { AlbumUserRole, AssetVisibility, JobName, JobStatus, Permission, UserStatus } from 'src/enum.js';
import { FamilyAlbumService } from 'src/family/family-album.service.js';
import { FamilyInviteService } from 'src/family/family-invite.service.js';
import {
  requireFamilyAlbumUsers,
  requireNoFamilyClusterChange,
  requireNotLocked,
  requireNotRemoved,
} from 'src/family/family-membership.js';
import { FamilyInviteRequestStatus, FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { FamilyService } from 'src/family/family.service.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { ApiKeyRepository } from 'src/repositories/api-key.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { EmailRepository } from 'src/repositories/email.repository.js';
import { EventRepository } from 'src/repositories/event.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { NotificationRepository } from 'src/repositories/notification.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { SharedLinkRepository } from 'src/repositories/shared-link.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { TelemetryRepository } from 'src/repositories/telemetry.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { WebsocketRepository } from 'src/repositories/websocket.repository.js';
import { DB } from 'src/schema/index.js';
import { down as undoMemberRemoved } from 'src/schema/migrations/1795680000000-FamilyMemberRemoved.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AuthService } from 'src/services/auth.service.js';
import { NotificationService } from 'src/services/notification.service.js';
import { checkAccess } from 'src/utils/access.js';
import { mediumFactory, newMediumService } from 'test/medium.factory.js';
import { factory, newUuid } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

/**
Removing a family member locks their sign-in (password, session token, API key) and keeps their photos in the
family; Restore brings them back; Delete Account starts Immich's delayed deletion and Restore still cancels it.
*/

let defaultDatabase: Kysely<DB>;

const PASSWORD = 'a-good-password';

const setup = () => {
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
    mock: [LoggingRepository, EventRepository, WebsocketRepository, JobRepository],
  });
  family.ctx.getMock(EventRepository).emit.mockResolvedValue();
  family.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  family.ctx.getMock(WebsocketRepository).disconnectUser.mockReturnValue();
  const auth = newMediumService(AuthService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      ApiKeyRepository,
      ClusterGroupRepository,
      ConfigRepository,
      CryptoRepository,
      DatabaseRepository,
      FamilyRepository,
      SessionRepository,
      SystemMetadataRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, StorageRepository, EventRepository, TelemetryRepository],
  });
  return {
    sut: family.sut,
    ctx: family.ctx,
    events: family.ctx.getMock(EventRepository),
    websocket: family.ctx.getMock(WebsocketRepository),
    jobs: family.ctx.getMock(JobRepository),
    auth: auth.sut,
    authCtx: auth.ctx,
    access: family.ctx.get(AccessRepository),
    family: family.ctx.get(FamilyRepository),
  };
};

type Setup = ReturnType<typeof setup>;

/** An admin and a member (with a real password), and an outsider's photo is not involved. */
const newFamily = async (s: Setup, memberRole = FamilyRole.Member) => {
  const { user: admin } = await s.ctx.newUser({ isAdmin: true });
  const { user: member } = await s.ctx.newUser({ password: await hash(PASSWORD, 4) });
  const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
  await s.sut.create(adminAuth, {});
  await s.sut.addMember(adminAuth, { userId: member.id, role: memberRole });
  return { admin, member, adminAuth, memberAuth: factory.auth({ user: member }) };
};

/** Startup joins every account without a membership, so earlier tests' leftovers are set aside for those that run it. */
const setAsideOtherUsers = (keep: string[]) =>
  defaultDatabase.updateTable('user').set({ deletedAt: new Date() }).where('id', 'not in', keep).execute();

const login = (s: Setup, email: string, password = PASSWORD) =>
  s.auth.login({ email, password }, mediumFactory.loginDetails());

const authenticateWith = (s: Setup, headers: Record<string, string>) =>
  s.auth.authenticate({
    headers,
    queryParams: {},
    metadata: { adminRoute: false, sharedLinkRoute: false, uri: 'test' },
  });

const newSessionToken = async (s: Setup, userId: string, token: string) => {
  const hashed = s.authCtx.get(CryptoRepository).hashSha256(token);
  await s.authCtx.newSession({ userId, token: hashed });
};

const newApiKey = async (s: Setup, userId: string, key: string) => {
  await s.authCtx.get(ApiKeyRepository).create({
    key: s.authCtx.get(CryptoRepository).hashSha256(key),
    name: 'test key',
    userId,
    permissions: [Permission.All],
  });
};

const canDownload = async (s: Setup, auth: ReturnType<typeof factory.auth>, assetId: string) => {
  const allowed = await checkAccess(s.access, { auth, permission: Permission.AssetDownload, ids: [assetId] });
  return allowed.has(assetId);
};

const partnerPairs = async (s: Setup) => {
  const rows = await s.ctx.database.selectFrom('partner').select(['sharedById', 'sharedWithId']).execute();
  return new Set(rows.map((row) => `${row.sharedById}>${row.sharedWithId}`));
};

const memberRow = (s: Setup, userId: string) =>
  s.ctx.database.selectFrom('family_member').selectAll().where('userId', '=', userId).executeTakeFirstOrThrow();

const setupNotifications = () => {
  const notifications = newMediumService(NotificationService, {
    database: defaultDatabase,
    real: [
      AccessRepository,
      AlbumRepository,
      ConfigRepository,
      FamilyRepository,
      NotificationRepository,
      SystemMetadataRepository,
      UserRepository,
    ],
    mock: [LoggingRepository, JobRepository, EmailRepository, WebsocketRepository, StorageRepository, EventRepository],
  });
  notifications.ctx.getMock(JobRepository).queue.mockResolvedValue();
  notifications.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  notifications.ctx.getMock(EmailRepository).renderEmail.mockResolvedValue({ html: '<p/>', text: '' });
  return notifications;
};

/** A family where the member is on the admin's album as a viewer, as a published album leaves them. */
const sharedAlbum = async (s: Setup) => {
  const f = await newFamily(s);
  const { album } = await s.ctx.newAlbum({ ownerId: f.admin.id });
  await s.ctx.newAlbumUser({ albumId: album.id, userId: f.member.id, role: AlbumUserRole.Viewer });
  return { ...f, album };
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

describe('removing a family member', () => {
  describe('locks their sign-in', () => {
    it('refuses their correct password with the error a wrong password gets, and Restore brings it back', async () => {
      const s = setup();
      const { member, adminAuth } = await newFamily(s);
      await expect(login(s, member.email)).resolves.toEqual(expect.objectContaining({ userId: member.id }));

      await s.sut.removeMember(adminAuth, member.id);

      const locked = await login(s, member.email).catch((error) => error);
      const wrong = await login(s, member.email, 'not-the-password').catch((error) => error);
      const unknown = await login(s, 'nobody@family.test').catch((error) => error);
      expect(locked.message).toBe('Incorrect email or password');
      expect(locked.getStatus()).toBe(401);
      expect([wrong.message, wrong.getStatus()]).toEqual([locked.message, locked.getStatus()]);
      expect([unknown.message, unknown.getStatus()]).toEqual([locked.message, locked.getStatus()]);

      await s.sut.restoreMember(adminAuth, member.id);

      await expect(login(s, member.email)).resolves.toEqual(expect.objectContaining({ userId: member.id }));
    });

    it('signs them out everywhere at once: sessions and API keys are deleted, and open pages are told', async () => {
      const s = setup();
      const { member, adminAuth } = await newFamily(s);
      await newSessionToken(s, member.id, 'phone-token');
      await newSessionToken(s, member.id, 'laptop-token');
      await newApiKey(s, member.id, 'member-key');
      const sessions = await s.ctx.database
        .selectFrom('session')
        .select('id')
        .where('userId', '=', member.id)
        .execute();
      expect(sessions).toHaveLength(2);
      await expect(authenticateWith(s, { 'x-immich-user-token': 'phone-token' })).resolves.toBeDefined();
      await expect(authenticateWith(s, { 'x-api-key': 'member-key' })).resolves.toBeDefined();

      await s.sut.removeMember(adminAuth, member.id);

      // right away, in this order: the notice to each session's page, then the sockets are dropped
      for (const { id } of sessions) {
        expect(s.websocket.clientSend).toHaveBeenCalledWith('on_session_delete', id, id);
      }
      expect(s.websocket.disconnectUser).toHaveBeenCalledWith(member.id);
      const sendOrder = s.websocket.clientSend.mock.invocationCallOrder.at(-1)!;
      expect(sendOrder).toBeLessThan(s.websocket.disconnectUser.mock.invocationCallOrder[0]);

      expect(await s.ctx.database.selectFrom('session').select('id').where('userId', '=', member.id).execute()).toEqual(
        [],
      );
      expect(await s.ctx.database.selectFrom('api_key').select('id').where('userId', '=', member.id).execute()).toEqual(
        [],
      );
      await expect(authenticateWith(s, { 'x-immich-user-token': 'phone-token' })).rejects.toThrow('Invalid user token');
      await expect(authenticateWith(s, { 'x-api-key': 'member-key' })).rejects.toThrow('Invalid API key');
    });

    it('refuses a session or API key that appears after the removal, with the same errors', async () => {
      const s = setup();
      const { member, adminAuth } = await newFamily(s);
      await s.sut.removeMember(adminAuth, member.id);

      // as if a sign-in raced the removal
      await newSessionToken(s, member.id, 'late-token');
      await newApiKey(s, member.id, 'late-key');

      await expect(authenticateWith(s, { 'x-immich-user-token': 'late-token' })).rejects.toThrow('Invalid user token');
      await expect(authenticateWith(s, { 'x-api-key': 'late-key' })).rejects.toThrow('Invalid API key');
      const unknownToken = await authenticateWith(s, { 'x-immich-user-token': 'never-existed' }).catch(
        (error) => error,
      );
      const lateToken = await authenticateWith(s, { 'x-immich-user-token': 'late-token' }).catch((error) => error);
      expect([lateToken.message, lateToken.getStatus()]).toEqual([unknownToken.message, unknownToken.getStatus()]);
    });

    it('lets other people sign in as before', async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s);
      await newSessionToken(s, admin.id, 'admin-token');

      await s.sut.removeMember(adminAuth, member.id);

      await expect(authenticateWith(s, { 'x-immich-user-token': 'admin-token' })).resolves.toBeDefined();
    });
  });

  describe('keeps their photos in the family', () => {
    it('still opens them to the rest of the family, in the family lists, with the sharing rows untouched', async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: member.id });
      const { asset: adminAsset } = await s.ctx.newAsset({ ownerId: admin.id });
      const partnersBefore = await partnerPairs(s);
      const familyRow = await s.family.getMembership(admin.id);

      await s.sut.removeMember(adminAuth, member.id);

      expect(await canDownload(s, adminAuth, asset.id)).toBe(true);
      const familyAssets = await s.family.getFamilyAssetIds(familyRow!.familyId, [asset.id, adminAsset.id]);
      expect(familyAssets.size).toBe(2);
      expect(await partnerPairs(s)).toEqual(partnersBefore);
      const report = await s.family.getReport(familyRow!.familyId);
      expect(report.assets).toBe(2);
      expect(report.members).toBe(1);
    });

    it('is out of the member lists, role checks and member-only lookups, but still counts as the owner of the photos', async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s, FamilyRole.Viewer);
      const membership = (await s.family.getMembership(admin.id))!;
      expect(await s.family.getMemberIds(membership.familyId)).toEqual(expect.arrayContaining([admin.id, member.id]));

      await s.sut.removeMember(adminAuth, member.id);

      expect(await s.family.getMembership(member.id)).toBeUndefined();
      expect(await s.family.getMemberIds(membership.familyId)).toEqual([admin.id]);
      expect(await s.family.getMemberIds(membership.familyId, { includeRemoved: true })).toEqual(
        expect.arrayContaining([admin.id, member.id]),
      );
      const members = await s.family.getMembers(membership.familyId);
      expect(members.map(({ userId }) => userId)).toEqual([admin.id]);
      const roles = await s.family.getMemberRoles(membership.familyId, [admin.id, member.id]);
      expect(roles.has(admin.id)).toBe(true);
      expect(roles.has(member.id)).toBe(false);
      expect(await s.family.isSameFamily(admin.id, member.id)).toBe(false);
      expect(await s.family.isSignInLocked(member.id)).toBe(true);
      expect(await s.family.isSignInLocked(admin.id)).toBe(false);
      // the family's boundary check does not flag them, so startup does not move them out of the group
      const family = await s.family.getFamily(membership.familyId);
      expect(await s.family.getClusterOutsiders(family!.clusterGroupId)).toEqual([]);
    });

    it('is not moved to a cluster group of their own, at removal or at startup', async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s);

      await s.sut.removeMember(adminAuth, member.id);
      await s.sut.onBootstrap();

      const rows = await s.ctx.database
        .selectFrom('user')
        .select(['id', 'clusterGroupId'])
        .where('id', 'in', [admin.id, member.id])
        .execute();
      expect(new Set(rows.map((row) => row.clusterGroupId)).size).toBe(1);
    });

    it('keeps the role in the row, with who removed them and when', async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s, FamilyRole.Viewer);

      await s.sut.removeMember(adminAuth, member.id);

      const row = await memberRow(s, member.id);
      expect(row.role).toBe(FamilyRole.Viewer);
      expect(row.removedById).toBe(admin.id);
      expect(row.removedAt).toBeInstanceOf(Date);
    });
  });

  describe('Restore', () => {
    it('brings back their role and sign-in, writes a history entry, and shares with them again', async () => {
      const s = setup();
      const { admin, member, adminAuth } = await newFamily(s, FamilyRole.Viewer);
      await s.sut.removeMember(adminAuth, member.id);
      // someone joins while they are away
      const { user: newcomer } = await s.ctx.newUser();
      await s.sut.addMember(adminAuth, { userId: newcomer.id, role: FamilyRole.Member });
      expect(await partnerPairs(s)).not.toContain(`${newcomer.id}>${member.id}`);

      const family = await s.sut.restoreMember(adminAuth, member.id);

      expect(family.removedMembers).toEqual([]);
      expect(family.members).toContainEqual(expect.objectContaining({ userId: member.id, role: FamilyRole.Viewer }));
      const membership = await s.family.getMembership(member.id);
      expect(membership?.role).toBe(FamilyRole.Viewer);
      const row = await memberRow(s, member.id);
      expect([row.removedAt, row.removedById]).toEqual([null, null]);
      expect(await partnerPairs(s)).toEqual(
        new Set([
          `${admin.id}>${member.id}`,
          `${member.id}>${admin.id}`,
          `${admin.id}>${newcomer.id}`,
          `${newcomer.id}>${admin.id}`,
          `${member.id}>${newcomer.id}`,
          `${newcomer.id}>${member.id}`,
        ]),
      );
      const [latest] = await s.sut.getHistory(adminAuth, { take: 1, skip: 0 });
      expect(latest).toEqual(
        expect.objectContaining({
          action: 'member.restore',
          userId: admin.id,
          entityId: member.id,
          after: { role: 'viewer' },
        }),
      );
    });

    it('is for admins and for removed members only', async () => {
      const s = setup();
      const { admin, member, adminAuth, memberAuth } = await newFamily(s);
      await expect(s.sut.restoreMember(adminAuth, member.id)).rejects.toThrow('Not a removed member');
      await expect(s.sut.restoreMember(adminAuth, admin.id)).rejects.toThrow('Not a removed member');
      await s.sut.removeMember(adminAuth, member.id);
      await expect(s.sut.restoreMember(memberAuth, member.id)).rejects.toThrow('not in a family');
    });
  });

  describe('Delete Account', () => {
    it('starts the delayed deletion and keeps them in the removed list as pending', async () => {
      const s = setup();
      const { member, adminAuth } = await newFamily(s);
      const { asset } = await s.ctx.newAsset({ ownerId: member.id });
      await s.sut.removeMember(adminAuth, member.id);

      const family = await s.sut.deleteMemberAccount(adminAuth, member.id);

      expect(family.removedMembers).toEqual([expect.objectContaining({ userId: member.id, pendingDeletion: true })]);
      const user = await s.ctx.database
        .selectFrom('user')
        .selectAll()
        .where('id', '=', member.id)
        .executeTakeFirstOrThrow();
      expect(user.deletedAt).toBeInstanceOf(Date);
      expect(user.status).toBe(UserStatus.Deleted);
      // not a forced deletion: no purge job, and the photos are still there until the delay passes
      expect(s.jobs.queue).not.toHaveBeenCalled();
      expect(s.events.emit).toHaveBeenCalledWith('UserTrash', expect.objectContaining({ id: member.id }));
      expect(await s.ctx.database.selectFrom('asset').select('id').where('id', '=', asset.id).execute()).toHaveLength(
        1,
      );
      const [latest] = await s.sut.getHistory(adminAuth, { take: 1, skip: 0 });
      expect(latest).toEqual(expect.objectContaining({ action: 'member.delete-account', entityId: member.id }));
      await expect(login(s, member.email)).rejects.toThrow('Incorrect email or password');
      await expect(s.sut.deleteMemberAccount(adminAuth, member.id)).rejects.toThrow('already been started');
    });

    it('can still be undone with Restore, which cancels the deletion and brings the person back', async () => {
      const s = setup();
      const { member, adminAuth } = await newFamily(s, FamilyRole.Member);
      const { album } = await s.ctx.newAlbum({ ownerId: member.id });
      await s.sut.removeMember(adminAuth, member.id);
      await s.sut.deleteMemberAccount(adminAuth, member.id);

      const family = await s.sut.restoreMember(adminAuth, member.id);

      expect(family.removedMembers).toEqual([]);
      expect(family.members.map(({ userId }) => userId)).toContain(member.id);
      const user = await s.ctx.database
        .selectFrom('user')
        .selectAll()
        .where('id', '=', member.id)
        .executeTakeFirstOrThrow();
      expect([user.deletedAt, user.status]).toEqual([null, UserStatus.Active]);
      const albumRow = await s.ctx.database
        .selectFrom('album')
        .select('deletedAt')
        .where('id', '=', album.id)
        .executeTakeFirstOrThrow();
      expect(albumRow.deletedAt).toBeNull();
      expect(s.events.emit).toHaveBeenCalledWith('UserRestore', expect.objectContaining({ id: member.id }));
      await expect(login(s, member.email)).resolves.toEqual(expect.objectContaining({ userId: member.id }));
    });

    it('is only for a removed member, and only for a family admin', async () => {
      const s = setup();
      const { admin, member, adminAuth, memberAuth } = await newFamily(s);

      await expect(s.sut.deleteMemberAccount(adminAuth, member.id)).rejects.toThrow('Not a removed member');
      await expect(s.sut.deleteMemberAccount(adminAuth, admin.id)).rejects.toThrow('Not a removed member');
      await s.sut.removeMember(adminAuth, member.id);
      await expect(s.sut.deleteMemberAccount(memberAuth, member.id)).rejects.toThrow('not in a family');
      const user = await s.ctx.database
        .selectFrom('user')
        .select('deletedAt')
        .where('id', '=', member.id)
        .executeTakeFirstOrThrow();
      expect(user.deletedAt).toBeNull();
    });

    it('does not restore an account an administrator is deleting for good', async () => {
      const s = setup();
      const { member, adminAuth } = await newFamily(s);
      await s.sut.removeMember(adminAuth, member.id);
      await s.ctx.database
        .updateTable('user')
        .set({ status: UserStatus.Removing, deletedAt: new Date() })
        .where('id', '=', member.id)
        .execute();

      await expect(s.sut.restoreMember(adminAuth, member.id)).rejects.toThrow('being deleted');
      const row = await memberRow(s, member.id);
      expect(row.removedAt).not.toBeNull();
    });
  });

  describe('accounts made in Administration > Users', () => {
    it("join the family as a Member, with the family's sharing", async () => {
      const s = setup();
      const { admin } = await newFamily(s);
      const { user: created } = await s.ctx.newUser();

      await s.sut.onUserSignup({ notify: false, id: created.id });

      const membership = await s.family.getMembership(created.id);
      expect(membership?.role).toBe(FamilyRole.Member);
      const partner = await s.ctx.database
        .selectFrom('partner')
        .selectAll()
        .where('sharedById', '=', admin.id)
        .where('sharedWithId', '=', created.id)
        .executeTakeFirst();
      expect(partner?.inTimeline).toBe(true);
    });

    it('does nothing when there is no family yet, and never adds an account twice', async () => {
      const s = setup();
      const { user: first } = await s.ctx.newUser();
      await s.sut.onUserSignup({ notify: false, id: first.id });
      expect(await s.family.getMembership(first.id)).toBeUndefined();

      const { member } = await newFamily(s);
      await s.sut.onUserSignup({ notify: false, id: member.id });
      const rows = await s.ctx.database
        .selectFrom('family_member')
        .select('userId')
        .where('userId', '=', member.id)
        .execute();
      expect(rows).toHaveLength(1);
    });
  });
});

describe('notifications after a removal', () => {
  it('sends no email and no notification about an album update to a removed member, and still tells others', async () => {
    const s = setup();
    const { admin, member, adminAuth, album } = await sharedAlbum(s);
    const n = setupNotifications();
    const jobs = n.ctx.getMock(JobRepository);
    const email = n.ctx.getMock(EmailRepository);
    const websocket = n.ctx.getMock(WebsocketRepository);

    // before the removal the job notifies the member (the control)
    await expect(n.sut.handleAlbumUpdate({ id: album.id, recipientId: member.id })).resolves.toBeDefined();
    const before = await defaultDatabase
      .selectFrom('notification')
      .select('id')
      .where('userId', '=', member.id)
      .execute();
    expect(before).toHaveLength(1);
    await defaultDatabase.deleteFrom('notification').where('userId', '=', member.id).execute();
    websocket.clientSend.mockClear();
    email.renderEmail.mockClear();
    jobs.queue.mockClear();

    await s.sut.removeMember(adminAuth, member.id);
    const result = await n.sut.handleAlbumUpdate({ id: album.id, recipientId: member.id });

    expect(result).toBe(JobStatus.Skipped);
    expect(
      await defaultDatabase.selectFrom('notification').select('id').where('userId', '=', member.id).execute(),
    ).toEqual([]);
    expect(websocket.clientSend).not.toHaveBeenCalledWith('on_notification', member.id, expect.anything());
    expect(email.renderEmail).not.toHaveBeenCalled();
    expect(jobs.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: JobName.SendMail }));
    // the owner is still notified
    await expect(n.sut.handleAlbumUpdate({ id: album.id, recipientId: admin.id })).resolves.toBeDefined();
  });

  it('sends no invite email or notification to a removed member', async () => {
    const s = setup();
    const { member, adminAuth, album } = await sharedAlbum(s);
    const n = setupNotifications();
    await s.sut.removeMember(adminAuth, member.id);

    const result = await n.sut.handleAlbumInvite({ id: album.id, recipientId: member.id, senderName: 'Admin' });

    expect(result).toBe(JobStatus.Skipped);
    expect(
      await defaultDatabase.selectFrom('notification').select('id').where('userId', '=', member.id).execute(),
    ).toEqual([]);
    expect(n.ctx.getMock(EmailRepository).renderEmail).not.toHaveBeenCalled();
  });

  it('sends no cluster group request to a removed member', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    const n = setupNotifications();
    await s.sut.removeMember(adminAuth, member.id);

    await n.sut.onClusterGroupRequest({ clusterGroupId: newUuid(), userId: member.id, senderName: 'Admin' });

    expect(
      await defaultDatabase.selectFrom('notification').select('id').where('userId', '=', member.id).execute(),
    ).toEqual([]);
  });
});

describe('server admin, promotion and the websocket handshake', () => {
  it('refuses a removal when the person was promoted to server admin in the meantime (checked in the transaction)', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    const membership = await s.family.getMembership(adminAuth.user.id);
    await s.ctx.database.updateTable('user').set({ isAdmin: true }).where('id', '=', member.id).execute();

    const result = await s.family.removeMemberChecked(membership!.familyId, member.id, adminAuth.user.id);

    expect(result).toEqual({ result: 'server-admin' });
    const after = await s.family.getMembership(member.id);
    expect(after?.role).toBe(FamilyRole.Member);
  });

  it('refuses Delete Account for someone promoted to server admin after the removal, and changes nothing', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: member.id });
    await s.sut.removeMember(adminAuth, member.id);
    await s.ctx.database.updateTable('user').set({ isAdmin: true }).where('id', '=', member.id).execute();

    await expect(s.sut.deleteMemberAccount(adminAuth, member.id)).rejects.toThrow('Take away their admin rights');

    const user = await s.ctx.database
      .selectFrom('user')
      .select('deletedAt')
      .where('id', '=', member.id)
      .executeTakeFirstOrThrow();
    expect(user.deletedAt).toBeNull();
    const albumRow = await s.ctx.database
      .selectFrom('album')
      .select('deletedAt')
      .where('id', '=', album.id)
      .executeTakeFirstOrThrow();
    expect(albumRow.deletedAt).toBeNull();
  });

  it('deletes sessions and API keys that raced the removal when the person is restored', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);
    await newSessionToken(s, member.id, 'raced-token');
    await newApiKey(s, member.id, 'raced-key');

    await s.sut.restoreMember(adminAuth, member.id);

    expect(await s.ctx.database.selectFrom('session').select('id').where('userId', '=', member.id).execute()).toEqual(
      [],
    );
    expect(await s.ctx.database.selectFrom('api_key').select('id').where('userId', '=', member.id).execute()).toEqual(
      [],
    );
    await expect(authenticateWith(s, { 'x-immich-user-token': 'raced-token' })).rejects.toThrow('Invalid user token');
  });

  it('refuses the cookie of a removed member at the websocket handshake', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);
    await newSessionToken(s, member.id, 'socket-token');

    // the handshake authenticates with the request's headers, exactly like this (app.module setAuthFn)
    const error = await s.auth
      .authenticate({
        headers: { cookie: 'immich_access_token=socket-token' },
        queryParams: {},
        metadata: { adminRoute: false, sharedLinkRoute: false, uri: '/api/socket.io' },
      })
      .catch((error_) => error_);

    expect(error.message).toBe('Invalid user token');
    expect(error.getStatus()).toBe(401);
  });

  it('tells the CLI to use Restore for a removed member, not "already in a family"', async () => {
    const s = setup();
    const { admin, member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);

    await expect(s.sut.addMemberFromCli({ email: member.email, role: FamilyRole.Member })).rejects.toThrow('Restore');
    await expect(s.sut.setupFromCli({ email: member.email })).rejects.toThrow('Restore');
    await expect(s.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member })).rejects.toThrow('Restore');
    expect(admin.id).toBeDefined();
  });
});

/** Runs `start` while another transaction holds the family lock, so everything it starts queues up at the lock. */
const whileFamilyLocked = async (familyId: string, start: () => Array<Promise<unknown>>) => {
  let pending: Promise<PromiseSettledResult<unknown>[]> | undefined;
  await defaultDatabase.transaction().execute(async (trx) => {
    await trx.selectFrom('family').select('id').where('id', '=', familyId).forUpdate().execute();
    pending = Promise.allSettled(start());
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  return pending!;
};

const accountState = async (userId: string) => {
  const user = await defaultDatabase
    .selectFrom('user')
    .select(['deletedAt', 'status'])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
  const member = await defaultDatabase
    .selectFrom('family_member')
    .select(['removedAt'])
    .where('userId', '=', userId)
    .executeTakeFirstOrThrow();
  return { ...user, removedAt: member.removedAt };
};

const setupInvites = async () => {
  const invites = newMediumService(FamilyInviteService, {
    database: defaultDatabase,
    real: [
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
    ],
    mock: [LoggingRepository, EventRepository, WebsocketRepository],
  });
  invites.ctx.getMock(EventRepository).emit.mockResolvedValue();
  invites.ctx.getMock(WebsocketRepository).clientSend.mockReturnValue();
  const config = await invites.ctx.getConfig({ withCache: false });
  await invites.ctx.updateConfig({
    ...config,
    server: { ...config.server, externalDomain: 'https://photos.example.com' },
  });
  return invites;
};

describe('Delete Account, Restore and the purge job (one lock, no interleaving)', () => {
  it('Delete Account and Restore started together always end in one consistent state', async () => {
    for (let round = 0; round < 4; round++) {
      await defaultDatabase.deleteFrom('family').execute();
      const s = setup();
      const { member, adminAuth } = await newFamily(s);
      const { album } = await s.ctx.newAlbum({ ownerId: member.id });
      await s.sut.removeMember(adminAuth, member.id);
      const membership = await s.family.getMembership(adminAuth.user.id);

      const results = await whileFamilyLocked(membership!.familyId, () => [
        s.sut.deleteMemberAccount(adminAuth, member.id),
        s.sut.restoreMember(adminAuth, member.id),
      ]);

      // either order ends restored: delete then restore cancels it; restore then delete finds nobody removed
      const state = await accountState(member.id);
      expect(state.removedAt).toBeNull();
      expect([state.deletedAt, state.status]).toEqual([null, UserStatus.Active]);
      const albumRow = await defaultDatabase
        .selectFrom('album')
        .select('deletedAt')
        .where('id', '=', album.id)
        .executeTakeFirstOrThrow();
      expect(albumRow.deletedAt).toBeNull();
      const [deleted, restored] = results;
      expect(restored.status).toBe('fulfilled');
      if (deleted.status === 'rejected') {
        expect(String(deleted.reason.message)).toContain('Not a removed member');
      }
    }
  });

  it('a restore that runs before a purge claim wins: nothing is claimed; a claim that runs first refuses the restore', async () => {
    const s = setup();
    const users = s.ctx.get(UserRepository);
    const { member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);
    await s.sut.deleteMemberAccount(adminAuth, member.id);
    await defaultDatabase
      .updateTable('user')
      .set({ deletedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) })
      .where('id', '=', member.id)
      .execute();
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    // the purge claims first
    await expect(users.claimForDeletion(member.id, { deletedBefore: cutoff })).resolves.toEqual({ id: member.id });
    await expect(s.sut.restoreMember(adminAuth, member.id)).rejects.toThrow('being deleted');
    await expect(users.restoreUnlessRemoving(member.id)).resolves.toBeUndefined();
    const awaited1 = await accountState(member.id);
    expect(awaited1.status).toBe(UserStatus.Removing);
    const awaited2 = await accountState(member.id);
    expect(awaited2.removedAt).not.toBeNull();
    // the removed list tells the web not to offer either action any more
    const family = await s.sut.getMyFamily(adminAuth);
    expect(family.removedMembers).toEqual([
      expect.objectContaining({ userId: member.id, canRestore: false, canDeleteAccount: false }),
    ]);
    // a retry of the same purge still goes through
    await expect(users.claimForDeletion(member.id, { deletedBefore: cutoff })).resolves.toEqual({ id: member.id });
  });

  it('claims nothing for an account restored first', async () => {
    const s = setup();
    const users = s.ctx.get(UserRepository);
    const { member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);
    await s.sut.deleteMemberAccount(adminAuth, member.id);
    await s.sut.restoreMember(adminAuth, member.id);

    await expect(users.claimForDeletion(member.id, { deletedBefore: new Date() })).resolves.toBeUndefined();
    const awaited3 = await accountState(member.id);
    expect(awaited3.status).toBe(UserStatus.Active);
  });

  it('a purge claim and Restore started together: exactly one wins', async () => {
    for (let round = 0; round < 4; round++) {
      await defaultDatabase.deleteFrom('family').execute();
      const s = setup();
      const users = s.ctx.get(UserRepository);
      const { member, adminAuth } = await newFamily(s);
      await s.sut.removeMember(adminAuth, member.id);
      await s.sut.deleteMemberAccount(adminAuth, member.id);
      await defaultDatabase
        .updateTable('user')
        .set({ deletedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) })
        .where('id', '=', member.id)
        .execute();
      const membership = await s.family.getMembership(adminAuth.user.id);

      const [restore, claim] = await whileFamilyLocked(membership!.familyId, () => [
        s.sut.restoreMember(adminAuth, member.id),
        users.claimForDeletion(member.id, { deletedBefore: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }),
      ]);

      const state = await accountState(member.id);
      if (restore.status === 'fulfilled') {
        expect(state.status).toBe(UserStatus.Active);
        expect(state.removedAt).toBeNull();
        expect((claim as PromiseFulfilledResult<unknown>).value).toBeUndefined();
      } else {
        expect(state.status).toBe(UserStatus.Removing);
        expect(state.removedAt).not.toBeNull();
        expect((claim as PromiseFulfilledResult<unknown>).value).toEqual({ id: member.id });
      }
    }
  });

  it('refuses Administration restoring a claimed account, and the family actor who was demoted meanwhile', async () => {
    const s = setup();
    const { admin, member, adminAuth } = await newFamily(s);
    const { user: second } = await s.ctx.newUser();
    await s.sut.addMember(adminAuth, { userId: second.id, role: FamilyRole.Admin });
    await s.sut.removeMember(adminAuth, member.id);
    const membership = await s.family.getMembership(admin.id);
    await s.sut.updateMember(adminAuth, second.id, { role: FamilyRole.Member });

    // a stale admin (demoted after the request passed its first check) is refused inside the transaction
    await expect(s.family.deleteRemovedAccountChecked(membership!.familyId, member.id, second.id)).resolves.toEqual({
      result: 'not-admin',
    });
    await expect(s.family.restoreMemberChecked(membership!.familyId, member.id, second.id)).resolves.toEqual({
      result: 'not-admin',
    });
    const awaited4 = await accountState(member.id);
    expect(awaited4.removedAt).not.toBeNull();
  });
});

describe('invites and requests are serialized with removal', () => {
  it('an invite request and a removal started together never leave a pending request of a removed member', async () => {
    for (let round = 0; round < 4; round++) {
      await defaultDatabase.deleteFrom('family').execute();
      const s = setup();
      const invites = await setupInvites();
      const { member, adminAuth, memberAuth } = await newFamily(s);
      const membership = await s.family.getMembership(adminAuth.user.id);

      await whileFamilyLocked(membership!.familyId, () => [
        invites.sut.createRequest(memberAuth, { name: 'A Cousin' }),
        s.sut.removeMember(adminAuth, member.id),
      ]);

      const pending = await defaultDatabase
        .selectFrom('family_invite_request')
        .select('id')
        .where('requestedById', '=', member.id)
        .where('status', '=', FamilyInviteRequestStatus.Pending)
        .execute();
      expect(pending).toEqual([]);
    }
  });

  it('approving a request and removing its requester started together never leave a usable invite', async () => {
    for (let round = 0; round < 4; round++) {
      await defaultDatabase.deleteFrom('family').execute();
      const s = setup();
      const invites = await setupInvites();
      const { member, adminAuth, memberAuth } = await newFamily(s);
      const request = await invites.sut.createRequest(memberAuth, { name: 'A Cousin' });
      const membership = await s.family.getMembership(adminAuth.user.id);

      await whileFamilyLocked(membership!.familyId, () => [
        invites.sut.approveRequest(adminAuth, request.id, { role: FamilyRole.Member, maxUses: 1, expiresInDays: 7 }),
        s.sut.removeMember(adminAuth, member.id),
      ]);

      const usable = await defaultDatabase
        .selectFrom('family_invite')
        .innerJoin('family_invite_request', 'family_invite_request.inviteId', 'family_invite.id')
        .select('family_invite.id')
        .where('family_invite_request.requestedById', '=', member.id)
        .where('family_invite.revokedAt', 'is', null)
        .execute();
      expect(usable).toEqual([]);
      const stillPending = await defaultDatabase
        .selectFrom('family_invite_request')
        .select('id')
        .where('id', '=', request.id)
        .where('status', '=', FamilyInviteRequestStatus.Pending)
        .execute();
      expect(stillPending).toEqual([]);
    }
  });

  it('a removed admin creates no invite, approves no request, and a removed member asks for nothing', async () => {
    const s = setup();
    const { admin, member, adminAuth } = await newFamily(s);
    const { user: second } = await s.ctx.newUser();
    await s.sut.addMember(adminAuth, { userId: second.id, role: FamilyRole.Admin });
    const membership = await s.family.getMembership(admin.id);
    const request = await s.family.createInviteRequestChecked({
      familyId: membership!.familyId,
      requestedById: member.id,
      name: 'A Cousin',
    });
    await s.sut.removeMember(adminAuth, second.id);
    const invite = {
      familyId: membership!.familyId,
      tokenHash: Buffer.from('hash'),
      role: FamilyRole.Member,
      maxUses: 1,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdById: second.id,
    };

    await expect(s.family.createInviteChecked(invite, {})).resolves.toBeUndefined();
    await expect(
      s.family.approveInviteRequest(
        request!.id,
        membership!.familyId,
        { ...invite, tokenHash: Buffer.from('h2') },
        'tok',
        second.id,
      ),
    ).resolves.toBeUndefined();
    await s.sut.removeMember(adminAuth, member.id);
    await expect(
      s.family.createInviteRequestChecked({ familyId: membership!.familyId, requestedById: member.id, name: 'Again' }),
    ).resolves.toBeUndefined();
    const created = await defaultDatabase.selectFrom('family_invite').select('id').execute();
    expect(created).toEqual([]);
  });
});

describe('a removed member is refused at write boundaries, not treated as "no family"', () => {
  it('refuses the album-sharing, Locked Folder, cluster-group and upload guards for them', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    const { user: outsider } = await s.ctx.newUser();
    await s.sut.removeMember(adminAuth, member.id);
    const memberAuth = factory.auth({ user: member });

    await expect(requireNotRemoved(s.family, member.id)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(requireFamilyAlbumUsers(s.family, member.id, [outsider.id])).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(requireNotLocked(s.family, memberAuth, AssetVisibility.Locked)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    // leaving the family's group would break the boundary just as it would for a current member
    await expect(requireNoFamilyClusterChange(s.family, member.id)).rejects.toThrow('stay in the family');
    // everyone else is unaffected
    await expect(requireNotRemoved(s.family, adminAuth.user.id)).resolves.toBeUndefined();
  });

  it("refuses a removed viewer's upload that was already in flight, and adds nothing", async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s, FamilyRole.Viewer);
    const media = newMediumService(AssetMediaService, {
      database: defaultDatabase,
      real: [
        AccessRepository,
        AlbumRepository,
        AssetRepository,
        FamilyRepository,
        SharedLinkRepository,
        UserRepository,
      ],
      mock: [EventRepository, LoggingRepository, JobRepository, StorageRepository],
    });
    media.ctx.getMock(StorageRepository).utimes.mockResolvedValue();
    media.ctx.getMock(EventRepository).emit.mockResolvedValue();
    media.ctx.getMock(JobRepository).queue.mockResolvedValue();
    await s.sut.removeMember(adminAuth, member.id);

    const upload = media.sut.uploadAsset(
      factory.auth({ user: { id: member.id } }),
      { fileModifiedAt: new Date(), fileCreatedAt: new Date(), assetData: Buffer.from('late') },
      mediumFactory.uploadFile({ size: 4 }),
    );

    await expect(upload).rejects.toBeInstanceOf(UnauthorizedException);
    expect(await defaultDatabase.selectFrom('asset').select('id').where('ownerId', '=', member.id).execute()).toEqual(
      [],
    );
  });
});

describe('mail and sockets after a removal', () => {
  it('drops a queued mail right before sending when its recipient was removed meanwhile', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    const n = setupNotifications();
    const config = await n.ctx.getConfig({ withCache: false });
    await n.ctx.updateConfig({
      ...config,
      notifications: {
        smtp: {
          ...config.notifications.smtp,
          enabled: true,
          from: 'sibred@family.test',
          transport: { ...config.notifications.smtp.transport, host: 'smtp.family.test' },
        },
      },
    });
    const email = n.ctx.getMock(EmailRepository);
    email.sendEmail.mockResolvedValue({ messageId: 'm1', response: 'ok' } as never);
    const job = { recipientId: member.id, to: member.email, subject: 'Hi', html: '<p/>', text: 'hi' };

    // queued while they were a member: goes out (the control)
    await expect(n.sut.handleSendEmail(job)).resolves.toBe(JobStatus.Success);
    expect(email.sendEmail).toHaveBeenCalledTimes(1);

    await s.sut.removeMember(adminAuth, member.id);
    email.sendEmail.mockClear();

    await expect(n.sut.handleSendEmail(job)).resolves.toBe(JobStatus.Skipped);
    expect(email.sendEmail).not.toHaveBeenCalled();
    // a mail without a recipient id (everything not about a person) is unchanged
    await expect(n.sut.handleSendEmail({ ...job, recipientId: undefined })).resolves.toBe(JobStatus.Success);
  });

  it('sends no welcome email (it carries the password) to an account removed before the job ran', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    const n = setupNotifications();
    await s.sut.removeMember(adminAuth, member.id);

    await expect(n.sut.handleUserSignup({ id: member.id, password: 'secret' })).resolves.toBe(JobStatus.Skipped);
    expect(n.ctx.getMock(EmailRepository).renderEmail).not.toHaveBeenCalled();
  });

  it('skips removed members in album-update socket events and email jobs, and still tells the others', async () => {
    const s = setup();
    const { admin, member, adminAuth, album } = await sharedAlbum(s);
    const n = setupNotifications();
    await s.sut.removeMember(adminAuth, member.id);
    n.ctx.getMock(WebsocketRepository).clientSend.mockClear();
    const jobs = n.ctx.getMock(JobRepository);
    jobs.queue.mockClear();
    jobs.removeJob.mockResolvedValue();

    await n.sut.onAlbumUpdate({ id: album.id, userIds: [admin.id, member.id], recipientIds: [admin.id, member.id] });

    const websocket = n.ctx.getMock(WebsocketRepository);
    expect(websocket.clientSend).toHaveBeenCalledWith('on_album_update', admin.id, album.id);
    expect(websocket.clientSend).not.toHaveBeenCalledWith('on_album_update', member.id, album.id);
    const queued = jobs.queue.mock.calls.map(([job]) => (job as { data: { recipientId?: string } }).data.recipientId);
    expect(queued).toEqual([admin.id]);
  });
});

describe('editors of an album and a removed member', () => {
  it('lists no removed editor, and the owner can revoke the retained grant', async () => {
    const s = setup();
    const { admin, member, adminAuth } = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: admin.id });
    const albums = newMediumService(FamilyAlbumService, {
      database: defaultDatabase,
      real: [AccessRepository, AlbumRepository, FamilyRepository, UserRepository],
      mock: [LoggingRepository, EventRepository],
    });
    await albums.sut.publish(adminAuth, album.id, { userIds: [member.id] });
    const awaited5 = await albums.sut.get(adminAuth, album.id);
    expect(awaited5.editorIds).toEqual([member.id]);

    await s.sut.removeMember(adminAuth, member.id);

    // not listed, but the grant is kept for Restore
    const awaited6 = await albums.sut.get(adminAuth, album.id);
    expect(awaited6.editorIds).toEqual([]);
    const role = () =>
      defaultDatabase
        .selectFrom('album_user')
        .select('role')
        .where('albumId', '=', album.id)
        .where('userId', '=', member.id)
        .executeTakeFirstOrThrow();
    const awaited7 = await role();
    expect(awaited7.role).toBe(AlbumUserRole.Editor);

    const response = await albums.sut.removeEditor(adminAuth, album.id, member.id);

    expect(response.editorIds).toEqual([]);
    const awaited8 = await role();
    expect(awaited8.role).toBe(AlbumUserRole.Viewer);
    // and restoring them does not bring the edit right back
    await s.sut.restoreMember(adminAuth, member.id);
    const awaited9 = await role();
    expect(awaited9.role).toBe(AlbumUserRole.Viewer);
  });

  it('keeps the retained editor grant through a restore when the owner did nothing', async () => {
    const s = setup();
    const { admin, member, adminAuth } = await newFamily(s);
    const { album } = await s.ctx.newAlbum({ ownerId: admin.id });
    const albums = newMediumService(FamilyAlbumService, {
      database: defaultDatabase,
      real: [AccessRepository, AlbumRepository, FamilyRepository, UserRepository],
      mock: [LoggingRepository, EventRepository],
    });
    await albums.sut.publish(adminAuth, album.id, { userIds: [member.id] });
    await s.sut.removeMember(adminAuth, member.id);
    await s.sut.restoreMember(adminAuth, member.id);

    const awaited10 = await albums.sut.get(adminAuth, album.id);
    expect(awaited10.editorIds).toEqual([member.id]);
  });
});

describe('Restore reconciles the person rows', () => {
  it("brings a restored member's hidden flags in line with the family's, including isHidden", async () => {
    const s = setup();
    const { user: admin } = await s.ctx.newUser({ isAdmin: true });
    const { user: member } = await s.ctx.newUser();
    const { person: amy } = await s.ctx.newPerson({ ownerId: admin.id, name: 'Amy' });
    const adminAuth = factory.auth({ user: { ...admin, isAdmin: true } });
    await s.sut.create(adminAuth, {});
    await s.sut.addMember(adminAuth, { userId: member.id, role: FamilyRole.Member });
    const personRow = () =>
      defaultDatabase
        .selectFrom('person')
        .select(['isHidden', 'name'])
        .where('ownerId', '=', member.id)
        .where('personGroupId', '=', amy.personGroupId!)
        .executeTakeFirstOrThrow();
    expect(await personRow()).toEqual({ isHidden: false, name: 'Amy' });
    const membership = await s.family.getMembership(admin.id);

    await s.sut.removeMember(adminAuth, member.id);
    // the family hides Amy and renames her while they are away: nothing reaches a removed member's rows
    await defaultDatabase
      .updateTable('family_person')
      .set({ isHidden: true, name: 'Amelia' })
      .where('personGroupId', '=', amy.personGroupId!)
      .execute();
    await s.family.mirrorHidden(membership!.familyId, amy.personGroupId!, true);
    await s.family.mirrorFamilyPeople(membership!.familyId);
    expect(await personRow()).toEqual({ isHidden: false, name: 'Amy' });

    await s.sut.restoreMember(adminAuth, member.id);

    expect(await personRow()).toEqual({ isHidden: true, name: 'Amelia' });
  });
});

describe('accounts that belong to no family', () => {
  it('cannot sign in while a family exists, until startup joins them; without a family nobody is refused', async () => {
    const s = setup();
    // no family yet: stock behavior, an account with no membership signs in
    const { user: early } = await s.ctx.newUser({ password: await hash(PASSWORD, 4) });
    await expect(login(s, early.email)).resolves.toEqual(expect.objectContaining({ userId: early.id }));

    const { admin } = await newFamily(s);
    // made in Administration; the join failed (here: never ran)
    const { user: stranded } = await s.ctx.newUser({ password: await hash(PASSWORD, 4) });
    const refused = await login(s, stranded.email).catch((error) => error);
    const wrong = await login(s, stranded.email, 'not-the-password').catch((error) => error);
    expect(refused.message).toBe('Incorrect email or password');
    expect([refused.message, refused.getStatus()]).toEqual([wrong.message, wrong.getStatus()]);
    // the family's own people are untouched
    await expect(login(s, admin.email, 'x')).rejects.toThrow('Incorrect email or password');

    await setAsideOtherUsers([admin.id, early.id, stranded.id]);
    await s.sut.onBootstrap();

    const awaited11 = await s.family.getMembership(stranded.id);
    expect(awaited11?.role).toBe(FamilyRole.Member);
    await expect(login(s, stranded.email)).resolves.toEqual(expect.objectContaining({ userId: stranded.id }));
    // the account that existed before the family was joined too (every account on a family server is in it)
    const awaited12 = await s.family.getMembership(early.id);
    expect(awaited12?.role).toBe(FamilyRole.Member);
  });

  it('does not touch a removed member at startup, who stays locked', async () => {
    const s = setup();
    const { admin, member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);

    await setAsideOtherUsers([admin.id, member.id]);
    await s.sut.onBootstrap();

    expect(await s.family.getMembership(member.id)).toBeUndefined();
    const awaited13 = await accountState(member.id);
    expect(awaited13.removedAt).not.toBeNull();
    await expect(login(s, member.email)).rejects.toThrow('Incorrect email or password');
  });
});

describe('the migration that adds removal', () => {
  it('refuses to be undone while removed members exist, and changes nothing', async () => {
    const s = setup();
    const { member, adminAuth } = await newFamily(s);
    await s.sut.removeMember(adminAuth, member.id);

    await expect(undoMemberRemoved(defaultDatabase as never)).rejects.toThrow('removed family members exist');

    const row = await memberRow(s, member.id);
    expect(row.removedAt).not.toBeNull();
  });
});
