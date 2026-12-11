import { AssetVisibility } from 'src/enum.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { FamilyRepository } from 'src/family/family.repository.js';

/**
The uploaders whose photos this user sees in lists (timeline, search, memories, map, statistics): the whole
family, removed members included. Someone in no family sees their own uploads, as on stock Immich. `asset.ownerId`
means "uploaded by", so these ids are what a list filters `asset.ownerId` by.

Locked and trashed photos are not the family's: callers that list them scope to the user alone.
*/
export const getFamilyUploaderIds = async (family: FamilyRepository, userId: string): Promise<string[]> => {
  if (!isFamilyEnabled()) {
    return [userId];
  }
  const ids = await family.getFamilyUploaderIds(userId);
  return ids.length === 0 ? [userId] : [userId, ...ids.filter((id) => id !== userId)];
};

/** Who hears about a new upload: the owner, and with the family on, every other current member (not removed ones). */
export const getUploadRecipients = async (family: FamilyRepository, ownerId: string): Promise<string | string[]> => {
  if (!isFamilyEnabled()) {
    return ownerId;
  }
  const membership = await family.getMembership(ownerId);
  const memberIds = membership ? await family.getMemberIds(membership.familyId) : [];
  const peers = memberIds.filter((id) => id !== ownerId);
  return peers.length === 0 ? ownerId : [ownerId, ...peers];
};

/**
Lists that hold only the caller's own photos: Locked, Hidden (a Live Photo's video half), Archive (the Archive page
is yours alone, owner 2026-12-11) and Trash. Other members' photos in those states stay readable by id, in albums
and in search results, but are never listed here.
*/
export const isPersonalList = (dto: { visibility?: AssetVisibility; isTrashed?: boolean }) =>
  !!dto.isTrashed ||
  (!!dto.visibility &&
    [AssetVisibility.Locked, AssetVisibility.Hidden, AssetVisibility.Archive].includes(dto.visibility));
