import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuthSharedLink } from 'src/database.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { PersonUserRole } from 'src/dtos/person.dto.js';
import { AlbumUserRole, Permission } from 'src/enum.js';
import { withFamilyAccess, withoutFamilyAlbums } from 'src/family/family-access.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { PersonId } from 'src/repositories/person.repository.js';

export type GrantedRequest = {
  requested: Permission[];
  current: Permission[];
};

export const isGranted = ({ requested, current }: GrantedRequest) => {
  if (current.includes(Permission.All)) {
    return true;
  }

  return new Set(current).isSupersetOf(new Set(requested));
};

export const areSetsEqual = <T>(setA: Set<T>, setB: Set<T>): boolean => {
  return setA.size === setB.size && setA.isSupersetOf(setB);
};

export type AccessRequest = {
  auth: AuthDto;
  permission: Permission;
  ids: Set<string> | string[];
  /**
  Family fork: also grant `AssetUpdate` (or, for `AssetDelete`, trashing) on other members' photos. Off
  unless a caller asks for it, so stacks, tags, asset metadata, jobs, memories and the trash stay
  owner-only; only the metadata edits the family intends (see familyBeforeAssetUpdate), face
  identification and an admin's trashing opt in.
  */
  familyGrant?: boolean;
  /**
  Family fork: a Viewer may still restore their OWN photos from the trash (an admin can trash a Viewer's
  photo, and the nightly job would otherwise delete it for good). Only `AssetDelete` is affected, and
  only the owner check applies, so nothing else is newly allowed.
  */
  viewerMayRestoreOwn?: boolean;
};

export type AccessPersonRequest = {
  auth: AuthDto;
  permission: Permission;
  ids: Set<PersonId> | PersonId[];
};

type SharedLinkAccessRequest = { sharedLink: AuthSharedLink; permission: Permission; ids: Set<string> };
type OtherAccessRequest = { auth: AuthDto; permission: Permission; ids: Set<string>; familyGrant?: boolean };

export const requireUploadAccess = (auth: AuthDto | null): AuthDto => {
  if (!auth || (auth.sharedLink && !auth.sharedLink.allowUpload)) {
    throw new UnauthorizedException();
  }
  return auth;
};

/**
Family fork: Viewers see and download everything and change nothing. These are refused before any stock
owner grant, so a photo a Viewer owns (uploaded before being demoted, or added as a Viewer) is not
writable either. That includes albums: a Viewer who owns or edits one renames, deletes, shares and changes
its photos no more than anyone else; comments and likes (`ActivityCreate`) stay open, and a Viewer may still
leave an album shared with them.
*/
const VIEWER_BLOCKED_PERMISSIONS = new Set<Permission>([
  Permission.AssetUpdate,
  Permission.AssetDelete,
  Permission.AssetUpload,
  Permission.AssetCopy,
  Permission.AssetDerive,
  Permission.AssetEditCreate,
  Permission.AssetEditDelete,
  Permission.AssetFileDelete,
  Permission.FaceDelete,
  Permission.PersonCreate,
  Permission.PersonReassign,
  Permission.PersonDelete,
  Permission.PersonMerge,
  Permission.StackCreate,
  Permission.StackUpdate,
  Permission.StackDelete,
  Permission.TagAsset,
  Permission.AlbumUpdate,
  Permission.AlbumDelete,
  Permission.AlbumShare,
  Permission.AlbumAssetCreate,
  Permission.AlbumAssetDelete,
  Permission.AlbumUserCreate,
  Permission.AlbumUserUpdate,
  Permission.AssetShare,
]);

export const requireFamilyWriter = async (access: AccessRepository, auth: AuthDto) => {
  if (!auth.sharedLink && (await access.family.isViewer(auth.user.id))) {
    throw new ForbiddenException('Viewers can look but not change anything');
  }
};

export const requireAccess = async (access: AccessRepository, request: AccessRequest) => {
  const allowedIds = await checkAccess(access, request);
  if (areSetsEqual(new Set(request.ids), allowedIds)) {
    return;
  }
  if (VIEWER_BLOCKED_PERMISSIONS.has(request.permission) && !request.viewerMayRestoreOwn) {
    await requireFamilyWriter(access, request.auth);
  }
  throw new BadRequestException(`Not found or no ${request.permission} access`);
};

const PERSON_READ_ROLES = [PersonUserRole.Read, PersonUserRole.Write, PersonUserRole.Admin];
const PERSON_WRITE_ROLES = [PersonUserRole.Write, PersonUserRole.Admin];
const PERSON_ADMIN_ROLES = [PersonUserRole.Admin];

const asStringSet = (source: Set<PersonId>): Set<string> =>
  new Set(source.values().map((item) => `${item.personGroupId}/$${item.ownerId}`));

export const requirePersonAccess = async (access: AccessRepository, request: AccessPersonRequest) => {
  const allowedIds = await checkPersonAccess(access, request);
  if (!areSetsEqual(asStringSet(new Set(request.ids)), asStringSet(allowedIds))) {
    throw new BadRequestException(`Not found or no ${request.permission} access`);
  }
};

export const checkPersonAccess = async (
  access: AccessRepository,
  { ids, auth, permission }: AccessPersonRequest,
): Promise<Set<PersonId>> => {
  const idSet = Array.isArray(ids) ? new Set(ids) : ids;
  if (idSet.size === 0) {
    return new Set<PersonId>();
  }

  // family fork: Viewers change nothing
  if (VIEWER_BLOCKED_PERMISSIONS.has(permission) && (await access.family.isViewer(auth.user.id))) {
    return new Set<PersonId>();
  }

  switch (permission) {
    case Permission.PersonRead: {
      return access.person.checkAccess(auth.user.id, idSet, PERSON_READ_ROLES);
    }

    case Permission.PersonUpdate: {
      return access.person.checkAccess(auth.user.id, idSet, PERSON_WRITE_ROLES);
    }

    case Permission.PersonDelete:
    case Permission.PersonMerge: {
      return access.person.checkAccess(auth.user.id, idSet, PERSON_ADMIN_ROLES);
    }

    default: {
      return new Set();
    }
  }
};

export const checkAccess = async (
  access: AccessRepository,
  { ids, auth, permission, familyGrant, viewerMayRestoreOwn }: AccessRequest,
): Promise<Set<string>> => {
  const idSet = Array.isArray(ids) ? new Set(ids) : ids;
  if (idSet.size === 0) {
    return new Set<string>();
  }

  // family fork: a Viewer's writes are refused before any stock owner grant
  const ownRestore = viewerMayRestoreOwn && permission === Permission.AssetDelete;
  if (
    !ownRestore &&
    !auth.sharedLink &&
    VIEWER_BLOCKED_PERMISSIONS.has(permission) &&
    (await access.family.isViewer(auth.user.id))
  ) {
    return new Set<string>();
  }

  return auth.sharedLink
    ? checkSharedLinkAccess(access, { sharedLink: auth.sharedLink, permission, ids: idSet })
    : checkOtherAccess(access, { auth, permission, ids: idSet, familyGrant });
};

const checkSharedLinkAccess = async (
  access: AccessRepository,
  request: SharedLinkAccessRequest,
): Promise<Set<string>> => {
  const { sharedLink, permission, ids } = request;
  const sharedLinkId = sharedLink.id;

  switch (permission) {
    case Permission.AssetRead: {
      return await access.asset.checkSharedLinkAccess(sharedLinkId, ids);
    }

    case Permission.AssetView: {
      return await access.asset.checkSharedLinkAccess(sharedLinkId, ids);
    }

    case Permission.AssetDownload: {
      return sharedLink.allowDownload ? await access.asset.checkSharedLinkAccess(sharedLinkId, ids) : new Set();
    }

    case Permission.AssetUpload: {
      return sharedLink.allowUpload ? ids : new Set();
    }

    case Permission.AlbumRead: {
      return await access.album.checkSharedLinkAccess(sharedLinkId, ids);
    }

    case Permission.AlbumDownload: {
      return sharedLink.allowDownload ? await access.album.checkSharedLinkAccess(sharedLinkId, ids) : new Set();
    }

    case Permission.AlbumAssetCreate: {
      return sharedLink.allowUpload ? await access.album.checkSharedLinkAccess(sharedLinkId, ids) : new Set();
    }

    default: {
      return new Set<string>();
    }
  }
};

const checkOtherAccess = async (access: AccessRepository, request: OtherAccessRequest): Promise<Set<string>> => {
  const { auth, permission, ids, familyGrant } = request;

  switch (permission) {
    // uses album id
    case Permission.ActivityCreate: {
      // family fork: every current member comments on and likes a published album (activity switched on)
      // owner 2026-11-25 and 2026-12-04: Viewers comment and like like anyone; a removed member writes nothing
      if (await access.family.isRemoved(auth.user.id)) {
        return new Set<string>();
      }
      return withFamilyAccess(await access.activity.checkCreateAccess(auth.user.id, ids), ids, (rest) =>
        access.family.checkPublishedAlbumAccess(auth.user.id, rest, { activityEnabled: true }),
      );
    }

    // uses activity id
    case Permission.ActivityDelete: {
      const isOwner = await access.activity.checkOwnerAccess(auth.user.id, ids);
      // a Viewer deletes only their own comments, a removed member none
      if (await access.family.isRemoved(auth.user.id)) {
        return new Set<string>();
      }
      if (await access.family.isViewer(auth.user.id)) {
        return isOwner;
      }
      const isAlbumOwner = await access.activity.checkAlbumOwnerAccess(auth.user.id, ids.difference(isOwner));
      return isOwner.union(isAlbumOwner);
    }

    case Permission.AssetRead: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
      const isAlbum = await access.family.restrictAlbumGrant(
        auth.user.id,
        await access.asset.checkAlbumAccess(auth.user.id, ids.difference(isOwner)),
      );
      // family fork: every live, non-Locked photo uploaded by anyone in the family (a removed member too) is
      // readable by every current member; `ownerId` only means "uploaded by"
      return withFamilyAccess(isOwner.union(isAlbum), ids, (rest) =>
        access.family.checkAssetReadAccess(auth.user.id, rest),
      );
    }

    case Permission.AssetShare: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, false);
      const isAlbum = await access.family.restrictAlbumGrant(
        auth.user.id,
        await access.asset.checkAlbumAccess(auth.user.id, ids.difference(isOwner)),
      );
      // family fork: admins and members may add any family photo to an album they may edit (public links are off,
      // see familyRefuseSharedLinks); Viewers change nothing
      return withFamilyAccess(isOwner.union(isAlbum), ids, (rest) =>
        access.family.checkAssetShareAccess(auth.user.id, rest),
      );
    }

    case Permission.AssetFileDownload: {
      // family fork: the files of a photo (original, sidecar, thumbnails) are readable like the photo
      return withFamilyAccess(
        await access.assetFile.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission),
        ids,
        (rest) => access.family.checkAssetFileReadAccess(auth.user.id, rest),
      );
    }

    case Permission.AssetView: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
      const isAlbum = await access.family.restrictAlbumGrant(
        auth.user.id,
        await access.asset.checkAlbumAccess(auth.user.id, ids.difference(isOwner)),
      );
      // family fork: every live, non-Locked photo uploaded by anyone in the family (a removed member too) is
      // readable by every current member; `ownerId` only means "uploaded by"
      return withFamilyAccess(isOwner.union(isAlbum), ids, (rest) =>
        access.family.checkAssetReadAccess(auth.user.id, rest),
      );
    }

    case Permission.AssetDownload: {
      const isOwner = await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
      const isAlbum = await access.family.restrictAlbumGrant(
        auth.user.id,
        await access.asset.checkAlbumAccess(auth.user.id, ids.difference(isOwner)),
      );
      // family fork: every live, non-Locked photo uploaded by anyone in the family (a removed member too) is
      // readable by every current member; `ownerId` only means "uploaded by"
      return withFamilyAccess(isOwner.union(isAlbum), ids, (rest) =>
        access.family.checkAssetReadAccess(auth.user.id, rest),
      );
    }

    case Permission.AssetUpdate: {
      const owned = await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
      return familyGrant
        ? withFamilyAccess(owned, ids, (rest) => access.family.checkAssetEditAccess(auth.user.id, rest))
        : owned;
    }

    case Permission.AssetDelete: {
      // family fork: an admin may trash another member's photo (into the owner's trash), only where the
      // caller sets `familyGrant`; restoring from the trash, duplicates and the rest stay owner-only
      const owned = await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
      return familyGrant
        ? withFamilyAccess(owned, ids, (rest) => access.family.checkAssetTrashAccess(auth.user.id, rest))
        : owned;
    }

    case Permission.AssetCopy: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
    }

    case Permission.AssetEditGet: {
      // family fork: the edits of a photo are part of seeing it, so every member may read them
      return withFamilyAccess(
        await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission),
        ids,
        (rest) => access.family.checkAssetReadAccess(auth.user.id, rest),
      );
    }

    // family fork: crop and rotate replace or erase the owner's edits; they stay with the owner
    case Permission.AssetEditCreate:
    case Permission.AssetEditDelete: {
      return await access.asset.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
    }

    case Permission.AssetFileRead: {
      // family fork: the files of a photo (original, sidecar, thumbnails) are readable like the photo
      return withFamilyAccess(
        await access.assetFile.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission),
        ids,
        (rest) => access.family.checkAssetFileReadAccess(auth.user.id, rest),
      );
    }

    case Permission.AssetFileDelete: {
      return await access.assetFile.checkOwnerAccess(auth.user.id, ids, auth.session?.hasElevatedPermission);
    }

    case Permission.AlbumRead: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids);
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Viewer,
      );
      // family fork: a published album is readable by every current member, with no row per member
      return withFamilyAccess(isOwner.union(isShared), ids, (rest) =>
        access.family.checkPublishedAlbumAccess(auth.user.id, rest),
      );
    }

    case Permission.AlbumAssetCreate: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids);
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
      );
      // family fork: edit rights exist only on published albums
      return isOwner.union(await withoutFamilyAlbums(isShared, (rest) => access.family.getPrivateFamilyAlbumIds(rest)));
    }

    case Permission.AlbumUpdate: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids);
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
      );
      // family fork: in a family only the owner renames, shares and changes an album; editors add and remove photos
      return isOwner.union(await withoutFamilyAlbums(isShared, (rest) => access.family.getFamilyAlbumIds(rest)));
    }

    case Permission.AlbumDelete: {
      return await access.album.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.AlbumShare: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids);
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
      );
      // family fork: in a family only the owner renames, shares and changes an album; editors add and remove photos
      return isOwner.union(await withoutFamilyAlbums(isShared, (rest) => access.family.getFamilyAlbumIds(rest)));
    }

    case Permission.AlbumDownload: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids);
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Viewer,
      );
      // family fork: as AlbumRead
      return withFamilyAccess(isOwner.union(isShared), ids, (rest) =>
        access.family.checkPublishedAlbumAccess(auth.user.id, rest),
      );
    }

    case Permission.AlbumAssetDelete: {
      const isOwner = await access.album.checkOwnerAccess(auth.user.id, ids);
      const isShared = await access.album.checkSharedAlbumAccess(
        auth.user.id,
        ids.difference(isOwner),
        AlbumUserRole.Editor,
      );
      // family fork: edit rights exist only on published albums
      return isOwner.union(await withoutFamilyAlbums(isShared, (rest) => access.family.getPrivateFamilyAlbumIds(rest)));
    }

    case Permission.AssetUpload: {
      return ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set<string>();
    }

    case Permission.ArchiveRead: {
      return ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set();
    }

    case Permission.DuplicateRead:
    case Permission.DuplicateDelete: {
      return access.duplicate.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.AuthDeviceDelete: {
      return await access.authDevice.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.FaceDelete: {
      return withFamilyAccess(await access.person.checkFaceOwnerAccess(auth.user.id, ids), ids, (rest) =>
        access.family.checkFaceEditAccess(auth.user.id, rest),
      );
    }

    case Permission.NotificationRead:
    case Permission.NotificationUpdate:
    case Permission.NotificationDelete: {
      return access.notification.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.TagAsset:
    case Permission.TagRead:
    case Permission.TagUpdate:
    case Permission.TagDelete: {
      return await access.tag.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.TimelineRead: {
      const isOwner = ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set<string>();
      // family fork: the timeline of any uploader in your family
      return withFamilyAccess(isOwner, ids, (rest) => access.family.checkTimelineReadAccess(auth.user.id, rest));
    }

    case Permission.TimelineDownload: {
      return ids.has(auth.user.id) ? new Set([auth.user.id]) : new Set();
    }

    case Permission.MemoryRead: {
      return access.memory.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.MemoryUpdate: {
      return access.memory.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.MemoryDelete: {
      return access.memory.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.PersonCreate: {
      return withFamilyAccess(await access.person.checkFaceOwnerAccess(auth.user.id, ids), ids, (rest) =>
        access.family.checkFaceEditAccess(auth.user.id, rest),
      );
    }

    case Permission.PersonReassign: {
      return withFamilyAccess(await access.person.checkFaceOwnerAccess(auth.user.id, ids), ids, (rest) =>
        access.family.checkFaceEditAccess(auth.user.id, rest),
      );
    }

    case Permission.ClusterGroupAdmin: {
      return access.clusterGroup.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.ClusterGroupRead: {
      const isMember = await access.clusterGroup.checkOwnerAccess(auth.user.id, ids);
      const isInvited = await access.clusterGroup.checkInviteAccess(auth.user.id, ids.difference(isMember));
      return isMember.union(isInvited);
    }

    case Permission.ClusterGroupLeave:
    case Permission.ClusterGroupRequestCreate: {
      return access.clusterGroup.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.ClusterGroupRequestDelete: {
      const isOwner = await access.clusterGroupRequest.checkOwnerAccess(auth.user.id, ids);
      const isGroupMember = await access.clusterGroupRequest.checkGroupAccess(auth.user.id, ids);
      return isOwner.union(isGroupMember);
    }

    case Permission.ClusterGroupRequestRead: {
      return access.clusterGroupRequest.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.PasskeyRead:
    case Permission.PasskeyUpdate:
    case Permission.PasskeyDelete: {
      return access.passkey.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.SessionRead:
    case Permission.SessionUpdate:
    case Permission.SessionDelete:
    case Permission.SessionLock: {
      return access.session.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.StackRead: {
      // family fork: a member reads a stack whose primary photo they can read
      const owned = await access.stack.checkOwnerAccess(auth.user.id, ids);
      return withFamilyAccess(owned, ids, (rest) => access.family.checkStackReadAccess(auth.user.id, rest));
    }

    case Permission.StackUpdate: {
      return access.stack.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.StackDelete: {
      return access.stack.checkOwnerAccess(auth.user.id, ids);
    }

    case Permission.WorkflowRead:
    case Permission.WorkflowUpdate:
    case Permission.WorkflowDelete:
    case Permission.WorkflowLogs: {
      return access.workflow.checkOwnerAccess(auth.user.id, ids);
    }

    default: {
      return new Set<string>();
    }
  }
};

export const requireElevatedPermission = (auth: AuthDto) => {
  if (!auth.session?.hasElevatedPermission) {
    throw new UnauthorizedException('Elevated permission is required');
  }
};
