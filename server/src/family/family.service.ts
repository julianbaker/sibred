import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { ImmichWorker, UserStatus } from 'src/enum.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { getFamilyUploaderIds } from 'src/family/family-scope.js';
import {
  FamilyBrandingResponseDto,
  FamilyCreateDto,
  FamilyHistoryQueryDto,
  FamilyHistoryResponseDto,
  FamilyLibraryPlaceDto,
  FamilyMemberCreateDto,
  FamilyMemberUpdateDto,
  FamilyResponseDto,
  FamilyUpdateDto,
} from 'src/family/family.dto.js';
import { FamilyHistoryAction, FamilyRole } from 'src/family/family.enum.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { FamilyMembership, FamilyReport } from 'src/family/family.repository.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import { BaseService } from 'src/services/base.service.js';

type Actor = { userId: string | null };

const ACCOUNT_BEING_PURGED_MESSAGE = 'This account is being deleted and cannot be restored';

const SERVER_ADMIN_MESSAGE =
  'A server admin cannot be removed from the family. Take away their admin rights in Administration first.';

@Injectable()
export class FamilyService extends BaseService {
  /**
  The Library's City filter: every place with a photo or video the Library's search finds (the same uploaders as
  that search: the whole family).
  */
  async getLibraryPlaces(auth: AuthDto): Promise<FamilyLibraryPlaceDto[]> {
    return this.familyRepository.getLibraryPlaces(await getFamilyUploaderIds(this.familyRepository, auth.user.id));
  }

  async getMyFamily(auth: AuthDto): Promise<FamilyResponseDto> {
    const membership = await this.requireMembership(auth);
    return this.mapFamily(membership);
  }

  /** A server admin turns their own cluster group into the family and becomes its first family admin. */
  async create(auth: AuthDto, dto: FamilyCreateDto): Promise<FamilyResponseDto> {
    this.requireEnabled();
    if (!auth.user.isAdmin) {
      throw new ForbiddenException('Only a server admin can create the family');
    }

    if (await this.familyRepository.getAnyFamily()) {
      throw new BadRequestException('A family already exists on this server');
    }

    const user = await this.userRepository.get(auth.user.id, {});
    if (!user) {
      throw new BadRequestException('User not found');
    }

    // the family reuses the admin's cluster group, so everyone in it must be going into the family:
    // stop with a diagnostic instead of importing a non-member's people
    const outsiders = await this.familyRepository.getClusterOutsiders(user.clusterGroupId);
    const others = outsiders.filter((outsider) => outsider.id !== user.id);
    if (others.length > 0) {
      throw new BadRequestException(
        `The face-recognition group of ${user.email} is shared with ${others.map((outsider) => outsider.email).join(', ')}, who would not be in the family. ` +
          `Ask them to leave the group (People, Leave group) or add them to the family, then set up the family again.`,
      );
    }

    // family, first admin and history in one transaction: a failure leaves nothing that blocks a retry
    const family = await this.familyRepository.createFamilyWithAdmin(user.clusterGroupId, dto.name, user.id);
    // the admin's named people (names, birth dates) become the family's; repeated at startup and by setup
    await this.reconcileSharing(family.id);

    return this.mapFamily({ familyId: family.id, clusterGroupId: family.clusterGroupId, role: FamilyRole.Admin });
  }

  /**
  For `immich-admin family-setup`: turns an existing server admin's library into the family, e.g. when
  switching a stock Immich server over to the fork. Safe to run again: it then only reports.
  */
  async setupFromCli({ email, name }: { email: string; name?: string }): Promise<FamilyReport> {
    this.requireEnabled();
    const user = await this.userRepository.getByEmail(email);
    if (!user) {
      throw new BadRequestException(`No user with the email ${email}`);
    }
    await this.requireNotRemoved(user.id, email);
    const existing = await this.familyRepository.getMembership(user.id);
    if (!existing) {
      await this.create(
        { user: { id: user.id, name: user.name, email: user.email, isAdmin: user.isAdmin } } as AuthDto,
        { name },
      );
    }
    const membership = await this.familyRepository.getMembership(user.id);
    if (!membership) {
      throw new BadRequestException('The family could not be created');
    }
    await this.familyRepository.seedFamilyPeople(membership.familyId);
    await this.familyRepository.mirrorFamilyPeople(membership.familyId);
    return this.familyRepository.getReport(membership.familyId);
  }

  /** For `immich-admin family-add-member`: brings an existing account into the family. */
  async addMemberFromCli({ email, role }: { email: string; role: FamilyRole }): Promise<FamilyReport> {
    this.requireEnabled();
    const family = await this.familyRepository.getAnyFamily();
    if (!family) {
      throw new BadRequestException('Create the family first: immich-admin family-setup --email <admin email>');
    }
    const user = await this.userRepository.getByEmail(email);
    if (!user) {
      throw new BadRequestException(`No user with the email ${email}`);
    }
    await this.requireNotRemoved(user.id, email);
    if (!(await this.familyRepository.getMembership(user.id))) {
      await this.addUserToFamily({ familyId: family.id, clusterGroupId: family.clusterGroupId, role }, user.id, role, {
        userId: null,
      });
    }
    return this.familyRepository.getReport(family.id);
  }

  /**
  Adding an existing account moves its faces into the family and shares its whole library with everyone,
  without the account's consent, so only a server admin may do it. Everyone else joins by accepting an invite.
  */
  async addMember(auth: AuthDto, dto: FamilyMemberCreateDto): Promise<FamilyResponseDto> {
    const membership = await this.requireFamilyAdmin(auth);
    if (!auth.user.isAdmin) {
      throw new ForbiddenException('Only a server admin can add an existing account; invite the person instead');
    }
    await this.addUserToFamily(membership, dto.userId, dto.role, { userId: auth.user.id });
    return this.mapFamily(membership);
  }

  async updateMember(auth: AuthDto, userId: string, dto: FamilyMemberUpdateDto): Promise<FamilyResponseDto> {
    const membership = await this.requireFamilyAdmin(auth);
    // checked and written under a lock on the family: two admins cannot both demote themselves
    const change = await this.familyRepository.changeMemberRole(membership.familyId, userId, dto.role, auth.user.id);
    if (change.result === 'not-a-member') {
      throw new BadRequestException('Not a member of this family');
    }
    if (change.result === 'last-admin') {
      throw new BadRequestException('The family needs at least one admin');
    }
    if (change.result === 'changed') {
      await this.reconcileSharing(membership.familyId);
    }

    // the caller may have changed their own role
    const updated = userId === auth.user.id ? { ...membership, role: dto.role } : membership;
    return this.mapFamily(updated);
  }

  /**
  Removing locks the person's sign-in; their photos, albums and the family's sharing stay as they are (their row
  stays, marked removed, with the role they had). Not for yourself, a server admin (demote them in
  Administration first) or the last family admin.
  */
  async removeMember(auth: AuthDto, userId: string): Promise<void> {
    const membership = await this.requireFamilyAdmin(auth);
    if (userId === auth.user.id) {
      throw new BadRequestException('You cannot remove yourself from the family');
    }
    const target = await this.userRepository.get(userId, { withDeleted: true });
    if (target?.isAdmin) {
      throw new BadRequestException(SERVER_ADMIN_MESSAGE);
    }

    // one transaction under a lock on the family: the membership is marked removed, sessions and API keys go,
    // invites they made are revoked and requests declined, and the last admin can never be removed
    const removal = await this.familyRepository.removeMemberChecked(membership.familyId, userId, auth.user.id);
    if (removal.result === 'not-a-member') {
      throw new BadRequestException('Not a member of this family');
    }
    if (removal.result === 'last-admin') {
      throw new BadRequestException('The family needs at least one admin');
    }
    if (removal.result === 'server-admin') {
      throw new BadRequestException(SERVER_ADMIN_MESSAGE);
    }

    this.signOutEverywhere(userId, removal.sessionIds);
  }

  /** Brings a removed member back with the role they had; cancels a pending account deletion. */
  async restoreMember(auth: AuthDto, userId: string): Promise<FamilyResponseDto> {
    const membership = await this.requireFamilyAdmin(auth);

    // one transaction under the family lock: the actor, the removal and the account are rechecked there, so this
    // cannot interleave with Delete Account or the purge job claiming the account
    const result = await this.familyRepository.restoreMemberChecked(membership.familyId, userId, auth.user.id);
    if (result.result === 'not-admin') {
      throw new ForbiddenException('Only a family admin can do this');
    }
    if (result.result === 'not-removed') {
      throw new BadRequestException('Not a removed member of this family');
    }
    if (result.result === 'purging') {
      throw new BadRequestException(ACCOUNT_BEING_PURGED_MESSAGE);
    }

    if (result.accountRestored) {
      const restored = await this.userRepository.get(userId, { withDeleted: true });
      if (restored) {
        await this.eventRepository.emit('UserRestore', restored);
      }
    }

    // sharing with them was skipped while they were removed
    await this.reconcileSharing(membership.familyId);
    return this.mapFamily(membership);
  }

  /**
  Starts Immich's delayed deletion of a removed member's account (soft delete: purged after the server's delay).
  Until then they stay in the removed list, marked as pending deletion, and Restore cancels it.
  */
  async deleteMemberAccount(auth: AuthDto, userId: string): Promise<FamilyResponseDto> {
    const membership = await this.requireFamilyAdmin(auth);

    // one transaction under the family lock, with the actor, the removal, the server-admin flag and the account's
    // state rechecked on the locked rows: it cannot interleave with Restore or the purge job
    const result = await this.familyRepository.deleteRemovedAccountChecked(membership.familyId, userId, auth.user.id);
    if (result.result === 'not-admin') {
      throw new ForbiddenException('Only a family admin can do this');
    }
    if (result.result === 'not-removed') {
      throw new BadRequestException('Not a removed member of this family');
    }
    if (result.result === 'server-admin') {
      throw new BadRequestException(SERVER_ADMIN_MESSAGE);
    }
    if (result.result === 'pending' || result.result === 'purging') {
      throw new BadRequestException('Deleting this account has already been started');
    }

    const user = await this.userRepository.get(userId, { withDeleted: true });
    if (user) {
      await this.eventRepository.emit('UserTrash', user);
    }

    // like a removal before: a repeatable repair of the family's covers
    try {
      await BaseService.create(FamilyPeopleService, this).repairCovers(membership.familyId);
    } catch (error) {
      this.logger.error(`Family covers could not be repaired after deleting an account: ${error}`);
    }

    return this.mapFamily(membership);
  }

  /** A removed member is not added again: an admin restores them (Family settings, Removed). */
  private async requireNotRemoved(userId: string, label = 'This account') {
    if (await this.familyRepository.isSignInLocked(userId)) {
      throw new BadRequestException(
        `${label} was removed from the family. Restore it in Family settings (Removed) instead of adding it again.`,
      );
    }
  }

  /**
  Tells open pages their session ended (they go back to sign-in) and drops the person's sockets, right away: the
  notice is queued on each socket before it is closed, and a socket closes only after its queue is written. The
  sessions themselves are already deleted; this only reaches pages that are open right now, and a failure here
  never reaches the caller (the removal has happened either way).
  */
  private signOutEverywhere(userId: string, sessionIds: string[]) {
    try {
      for (const sessionId of sessionIds) {
        this.websocketRepository.clientSend('on_session_delete', sessionId, sessionId);
      }
      this.websocketRepository.disconnectUser(userId);
    } catch (error) {
      this.logger.warn(`Could not sign out a removed member's open pages: ${error}`);
    }
  }

  async getHistory(auth: AuthDto, dto: FamilyHistoryQueryDto): Promise<FamilyHistoryResponseDto[]> {
    const membership = await this.requireFamilyAdmin(auth);
    const rows = await this.familyRepository.getHistory(membership.familyId, dto);
    // an edit that changed a photo's motion file records its id before and after; the id of one the reader can't
    // read is left out now, when the history is read, so older entries are covered too
    const motionIds = new Set<string>();
    for (const side of rows.flatMap((row) => [row.before, row.after])) {
      if (typeof side?.livePhotoVideoId === 'string') {
        motionIds.add(side.livePhotoVideoId);
      }
    }
    if (motionIds.size === 0) {
      return rows;
    }
    const unreadable = await this.familyRepository.getUnreadableMotionFiles([...motionIds]);
    const redact = (side: Record<string, unknown> | null) => {
      const id = side?.livePhotoVideoId;
      return typeof id === 'string' && unreadable.has(id) && unreadable.get(id) !== auth.user.id
        ? { ...side, livePhotoVideoId: null }
        : side;
    };
    return rows.map((row) => ({ ...row, before: redact(row.before), after: redact(row.after) }));
  }

  /**
  Adds an existing user to the family: moves them into the family's cluster group (so faces cluster
  across everyone), shares every member's library and albums with them, and theirs with everyone.
  Invite acceptance uses this too.
  */
  async addUserToFamily(membership: FamilyMembership, userId: string, role: FamilyRole, actor: Actor) {
    this.requireEnabled();
    await this.requireNotRemoved(userId);
    if (await this.familyRepository.getMembership(userId)) {
      throw new BadRequestException('User is already in a family');
    }

    const user = await this.userRepository.get(userId, {});
    if (!user) {
      throw new BadRequestException('User not found');
    }

    if (user.clusterGroupId !== membership.clusterGroupId) {
      await this.personRepository.reassignCluster({ userId, newClusterId: membership.clusterGroupId });
      await this.userRepository.update(userId, { clusterGroupId: membership.clusterGroupId });
    }

    // membership and history in one transaction, as the last step that can fail: whatever happens
    // before it can simply be retried, and what follows is repaired by `reconcileSharing`
    const added = await this.familyRepository.addMemberWithHistory(
      { userId, familyId: membership.familyId, role, addedById: actor.userId },
      actor.userId,
    );
    if (!added) {
      throw new BadRequestException('User is already in a family');
    }
    await this.reconcileSharing(membership.familyId);
  }

  /**
  Brings the shared people up to date with the members. Every step is repeatable, a
  failure is logged and does not undo the membership change, and startup runs it again.
  */
  private async reconcileSharing(familyId: string) {
    try {
      // new members' people join the family's, and they get the family's names
      await this.familyRepository.seedFamilyPeople(familyId);
      await this.familyRepository.mirrorFamilyPeople(familyId);
    } catch (error) {
      this.logger.error(`Family people could not be brought up to date (it is retried at startup): ${error}`);
    }
  }

  /** Gives a user who is no longer a member a cluster group of their own, with their people. */
  private async isolateUser(userId: string) {
    const clusterGroup = await this.clusterGroupRepository.create();
    await this.personRepository.reassignCluster({ userId, newClusterId: clusterGroup.id });
    await this.userRepository.update(userId, { clusterGroupId: clusterGroup.id });
  }

  /**
  An account made in Administration > Users joins the family as a Member: every account on a family server
  belongs to the family. Only that path emits `UserSignup` (invites fire `UserCreate` and join through
  `addUserToFamily` themselves). A failure is logged and never fails the account creation. Until the account is in,
  it cannot sign in (`isLoginRefused`: no membership while a family exists), and startup joins it as a Member, so a
  failed join never leaves a usable non-member. (Chosen over deleting the account when the join fails: that needs
  its own compensation to succeed, and the sign-in refusal holds even then and for accounts made any other way.)
  */
  @OnEvent({ name: 'UserSignup' })
  async onUserSignup({ id }: ArgOf<'UserSignup'>) {
    if (!isFamilyEnabled()) {
      return;
    }
    try {
      const family = await this.familyRepository.getAnyFamily();
      if (!family) {
        return;
      }
      await this.addUserToFamily(
        { familyId: family.id, clusterGroupId: family.clusterGroupId, role: FamilyRole.Member },
        id,
        FamilyRole.Member,
        { userId: null },
      );
    } catch (error) {
      this.logger.error(`Could not add the new account ${id} to the family: ${error}`);
    }
  }

  /** Repairs the managed sharing at startup, e.g. after a restore or a partner row removed by hand. */
  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  async onBootstrap() {
    if (!isFamilyEnabled()) {
      return;
    }

    const family = await this.familyRepository.getAnyFamily();
    if (!family) {
      return;
    }

    // accounts that belong to no family (an account made in Administration whose join failed): they cannot sign in
    // until they are in, so join them as Members now. Removed members keep their row and are never touched here.
    for (const account of await this.familyRepository.getUnattachedUsers()) {
      try {
        this.logger.warn(`Adding ${account.email} to the family: the account belonged to no family`);
        await this.addUserToFamily(
          { familyId: family.id, clusterGroupId: family.clusterGroupId, role: FamilyRole.Member },
          account.id,
          FamilyRole.Member,
          { userId: null },
        );
      } catch (error) {
        this.logger.error(`Could not add ${account.email} to the family (retried at the next start): ${error}`);
      }
    }

    await this.reconcileSharing(family.id);

    // anyone left in the family's cluster group without being a member (a removal that stopped halfway)
    for (const outsider of await this.familyRepository.getClusterOutsiders(family.clusterGroupId)) {
      this.logger.warn(`Moving ${outsider.email} out of the family's face-recognition group`);
      await this.isolateUser(outsider.id);
    }
  }

  private requireEnabled() {
    if (!isFamilyEnabled()) {
      throw new BadRequestException('Family features are not enabled on this server');
    }
  }

  private async requireMembership(auth: AuthDto): Promise<FamilyMembership> {
    this.requireEnabled();
    const membership = await this.familyRepository.getMembership(auth.user.id);
    if (!membership) {
      throw new BadRequestException('You are not in a family');
    }
    return membership;
  }

  /** Family admins rename the family and set the website's wordmark. */
  async update(auth: AuthDto, dto: FamilyUpdateDto): Promise<FamilyResponseDto> {
    const membership = await this.requireFamilyAdmin(auth);
    const before = await this.familyRepository.getFamily(membership.familyId);
    const changes: { name?: string; wordmark?: string | null } = {};
    if (dto.name !== undefined) {
      changes.name = dto.name;
    }
    if (dto.wordmark !== undefined) {
      changes.wordmark = dto.wordmark?.trim() || null;
    }
    if (Object.keys(changes).length > 0) {
      await this.familyRepository.updateFamily(membership.familyId, changes);
      await this.familyRepository.addHistory({
        familyId: membership.familyId,
        userId: auth.user.id,
        action: FamilyHistoryAction.FamilyUpdate,
        entityType: 'family',
        entityId: membership.familyId,
        before: { name: before?.name, wordmark: before?.wordmark ?? null },
        after: changes,
      });
    }
    return this.mapFamily(membership);
  }

  /** Public: the website shows the wordmark on the sign-in page, before anyone signs in. */
  async getBranding(): Promise<FamilyBrandingResponseDto> {
    // without the family features the site shows stock Immich branding: an empty wordmark says so
    if (!isFamilyEnabled()) {
      return { wordmark: '', appUrl: null };
    }
    const family = await this.familyRepository.getAnyFamily();
    // the same app link the invite page shows, for pages that have no invite (a sign-in link opened
    // on a computer, or on a phone without the app)
    return { wordmark: family?.wordmark?.trim() || 'sibred', appUrl: process.env.IMMICH_FAMILY_APP_URL || null };
  }

  private async requireFamilyAdmin(auth: AuthDto): Promise<FamilyMembership> {
    const membership = await this.requireMembership(auth);
    if (membership.role !== FamilyRole.Admin) {
      throw new ForbiddenException('Only a family admin can do this');
    }
    return membership;
  }

  private async mapFamily(membership: FamilyMembership): Promise<FamilyResponseDto> {
    const family = await this.familyRepository.getFamily(membership.familyId);
    if (!family) {
      throw new BadRequestException('Family not found');
    }

    const members = await this.familyRepository.getMembers(membership.familyId);
    // only a family admin sees who was removed
    const removed =
      membership.role === FamilyRole.Admin ? await this.familyRepository.getRemovedMembers(membership.familyId) : [];
    return {
      id: family.id,
      name: family.name,
      wordmark: family.wordmark,
      role: membership.role,
      members: members.map((member) => ({
        userId: member.userId,
        name: member.name,
        email: member.email,
        role: member.role,
        isAdmin: member.isAdmin,
        joinedAt: member.createdAt,
      })),
      removedMembers: removed.map((member) => ({
        userId: member.userId,
        name: member.name,
        email: member.email,
        role: member.role,
        removedAt: member.removedAt as Date,
        pendingDeletion: !!member.deletedAt,
        // the purge job has claimed the account: it can no longer be restored or deleted again
        canRestore: member.status !== UserStatus.Removing,
        canDeleteAccount: !member.isAdmin && !member.deletedAt && member.status !== UserStatus.Removing,
      })),
    };
  }
}
