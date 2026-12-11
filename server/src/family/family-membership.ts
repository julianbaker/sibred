import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { FamilyMembership, FamilyRepository } from 'src/family/family.repository.js';

export const requireFamilyEnabled = () => {
  if (!isFamilyEnabled()) {
    throw new BadRequestException('Family features are not enabled on this server');
  }
};

/** The caller's family membership; refused when they aren't in a family or their role isn't allowed. */
export const requireFamilyRole = async (
  family: FamilyRepository,
  auth: AuthDto,
  roles: FamilyRole[] = [FamilyRole.Admin, FamilyRole.Member, FamilyRole.Viewer],
): Promise<FamilyMembership> => {
  requireFamilyEnabled();
  const membership = await family.getMembership(auth.user.id);
  if (!membership) {
    throw new BadRequestException('You are not in a family');
  }
  if (!roles.includes(membership.role)) {
    throw new ForbiddenException(
      roles.length === 1 && roles[0] === FamilyRole.Admin
        ? 'Only a family admin can do this'
        : 'Viewers can look but not change anything',
    );
  }
  return membership;
};

/**
Removing a family member locks their sign-in. Every way of signing in or proving who you are (password, passkey,
OAuth, session token, API key) asks this and fails with its usual generic error, so nothing reveals the lock.
*/
export const isSignInLocked = async (family: FamilyRepository, userId: string): Promise<boolean> =>
  isFamilyEnabled() && (await family.isSignInLocked(userId));

/**
Signing in (password, OAuth, passkey) is also refused for an account that belongs to no family while one exists, e.g.
one made in Administration whose join failed: every account on a family server belongs to the family, and startup
joins the stragglers. Same generic failure as a wrong password.
*/
export const isLoginRefused = async (family: FamilyRepository, userId: string): Promise<boolean> =>
  isFamilyEnabled() && (await family.isLoginRefused(userId));

/**
Write boundaries refuse a removed member outright, with the same generic error as a dead session: their sessions
are gone, so only a request that was already in flight when they were removed can get here. Without this the
guards below would read "no membership" as "not in a family" and apply the stock rules to them.
*/
export const requireNotRemoved = async (family: FamilyRepository, userId: string) => {
  if (await isSignInLocked(family, userId)) {
    throw new UnauthorizedException('Invalid user token');
  }
};

export const CONTRIBUTOR_ROLES = [FamilyRole.Admin, FamilyRole.Member];

/**
Stock cluster-group changes (a request to join, accepting one, leaving) must not cross the family's
boundary: members stay in the family's face-recognition group until an admin removes them, and nobody
joins that group except by joining the family. Otherwise a nonmember would share the family's people.
*/
export const requireNoFamilyClusterChange = async (
  family: FamilyRepository,
  userId: string,
  joinClusterGroupId?: string,
) => {
  if (!isFamilyEnabled()) {
    return;
  }
  // a removed member keeps their row (and their place in the family's group): leaving or being pulled out would
  // break the boundary just as it would for a current member
  if ((await family.getMembership(userId)) || (await family.isSignInLocked(userId))) {
    throw new BadRequestException(
      "Family members stay in the family's face-recognition group; a family admin can remove someone from the family",
    );
  }
  if (joinClusterGroupId && (await family.getFamilyByClusterGroup(joinClusterGroupId))) {
    throw new BadRequestException('That group belongs to the family; people join the family by invitation');
  }
};

/** The Locked Folder isn't part of the family product: refuse locking a photo for anyone in a family. */
export const requireNotLocked = async (
  family: FamilyRepository,
  auth: AuthDto,
  visibility: AssetVisibility | undefined,
) => {
  if (visibility !== AssetVisibility.Locked || !isFamilyEnabled()) {
    return;
  }
  await requireNotRemoved(family, auth.user.id);
  if (await family.getMembership(auth.user.id)) {
    throw new BadRequestException("Locked Folder isn't available in a family");
  }
};

/**
Admin-level actions on a cluster group (resetting face recognition clears assignments for everyone in it).
The stock check is plain membership; for a group a family manages, only a family admin passes.
Groups no family manages keep the stock rule.
*/
export const requireFamilyAdminForClusterGroup = async (
  family: FamilyRepository,
  auth: AuthDto,
  clusterGroupId: string,
) => {
  if (!isFamilyEnabled() || !(await family.getFamilyByClusterGroup(clusterGroupId))) {
    return;
  }
  const membership = await family.getMembership(auth.user.id);
  if (membership?.clusterGroupId !== clusterGroupId || membership.role !== FamilyRole.Admin) {
    throw new ForbiddenException('Only a family admin can do this');
  }
};

/**
In a family, an album is shared only by publishing it to the whole family (owner 2026-12-09: private by default,
then published to everyone), never person by person, and never with an outside account (it would see the
family's photos). Checked when an album is created with users or shared; albums of people outside a family
keep the stock rule.
*/
export const requireFamilyAlbumUsers = async (family: FamilyRepository, ownerId: string, userIds: string[]) => {
  if (!isFamilyEnabled() || userIds.length === 0) {
    return;
  }
  await requireNotRemoved(family, ownerId);
  if (await family.getMembership(ownerId)) {
    throw new BadRequestException('Albums in a family are shared by setting their visibility to Family');
  }
  const outsiders = await family.getUsersOutsideFamilyOf(ownerId, userIds);
  if (outsiders.length > 0) {
    throw new BadRequestException('Albums in a family can only be shared with family members');
  }
};

/** A family member's photos go only into albums whose users are all in their family. */
export const requireFamilyOnlyAlbum = async (family: FamilyRepository, userId: string, albumId: string) => {
  if (!isFamilyEnabled()) {
    return;
  }
  await requireNotRemoved(family, userId);
  const membership = await family.getMembership(userId);
  if (membership && (await family.albumHasUsersOutsideFamily(albumId, membership.familyId))) {
    throw new BadRequestException(
      "This album is shared with someone outside the family, so family photos can't go in it",
    );
  }
};
