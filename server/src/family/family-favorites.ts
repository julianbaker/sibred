import { BadRequestException } from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { AccessRepository } from 'src/repositories/access.repository.js';

type Deps = { access: AccessRepository; family: FamilyRepository };

/**
Favorites in a family are personal (owner 2026-12-01): every member, viewers included, has their own on any
photo the family shares, and nobody else sees them. They live in `family_asset_favorite`, not on the photo.

Called before a photo update that carries `isFavorite`. Returns true when the favorite has been saved here,
so the caller drops `isFavorite` from the update (and skips the update altogether if nothing else is left:
a viewer may favorite but may not edit). Someone in no family yet can favorite their own photos the same way.
Returns false only when the family features are off; stock Immich then keeps the favorite on the photo.
*/
export const familySetFavorite = async (
  { access, family }: Deps,
  auth: AuthDto,
  ids: string[],
  isFavorite: boolean | undefined,
): Promise<boolean> => {
  if (!isFamilyEnabled() || isFavorite === undefined) {
    return false;
  }
  if (ids.length === 0) {
    return true;
  }

  // their own photos (wherever they are), and the photos their family shares
  const membership = await family.getMembership(auth.user.id);
  const [owned, shared] = await Promise.all([
    access.asset.checkOwnerAccess(auth.user.id, new Set(ids), auth.session?.hasElevatedPermission),
    membership ? family.getFamilyAssetIds(membership.familyId, ids) : new Set<string>(),
  ]);
  if (ids.some((id) => !owned.has(id) && !shared.has(id))) {
    throw new BadRequestException('Not found or no asset.update access');
  }

  await family.setFavorites(auth.user.id, ids, isFavorite);
  return true;
};

/** Which of these photos the signed-in user has marked as favorites; null when stock Immich's flag applies. */
export const familyFavoriteIds = async (
  { family }: Pick<Deps, 'family'>,
  auth: AuthDto | undefined,
  ids: string[],
): Promise<Set<string> | null> => {
  if (!isFamilyEnabled() || !auth?.user) {
    return null;
  }
  return family.getFavoriteAssetIds(auth.user.id, ids);
};

type FavoriteCarrier = { id: string; isFavorite: boolean };

const isAssetResponse = (value: Record<string, unknown>): value is FavoriteCarrier & Record<string, unknown> =>
  typeof value.id === 'string' &&
  typeof value.isFavorite === 'boolean' &&
  typeof value.ownerId === 'string' &&
  'originalFileName' in value;

/** Every photo in a response body, wherever it sits (a photo, a list, an album's or a memory's photos...). */
export const collectAssetResponses = (body: unknown, found: FavoriteCarrier[] = [], depth = 0): FavoriteCarrier[] => {
  if (depth > 8 || body === null || typeof body !== 'object') {
    return found;
  }
  if (Array.isArray(body)) {
    // lists of ids, dates and numbers (a timeline bucket's columns) hold no photos
    if (body.length > 0 && (body[0] === null || typeof body[0] !== 'object')) {
      return found;
    }
    for (const item of body) {
      collectAssetResponses(item, found, depth + 1);
    }
    return found;
  }
  if (Object.getPrototypeOf(body) !== Object.prototype) {
    // a file, a stream, a date: not a JSON object
    return found;
  }
  const record = body as Record<string, unknown>;
  if (isAssetResponse(record)) {
    found.push(record);
  }
  for (const value of Object.values(record)) {
    if (value !== null && typeof value === 'object') {
      collectAssetResponses(value, found, depth + 1);
    }
  }
  return found;
};

/**
Sets `isFavorite` on every photo in a response to the signed-in user's own favorite. Photo responses are
built in many places (a photo, search results, albums, memories, stacks...), each from the photo's stock
flag; doing it once on the way out covers them all, and any added later.
*/
export const familyApplyFavorites = async (
  deps: Pick<Deps, 'family'>,
  auth: AuthDto | undefined,
  body: unknown,
): Promise<void> => {
  if (!isFamilyEnabled() || !auth?.user || auth.sharedLink) {
    return;
  }
  const assets = collectAssetResponses(body);
  if (assets.length === 0) {
    return;
  }
  const favorites = await familyFavoriteIds(deps, auth, [...new Set(assets.map(({ id }) => id))]);
  if (!favorites) {
    return;
  }
  for (const asset of assets) {
    asset.isFavorite = favorites.has(asset.id);
  }
};

/**
A still names its motion file (`livePhotoVideoId`) only while readers can read that file. Photo responses are built
in many places (search, stacks, memories, explore, random, a photo's details), so this runs once on the way out like
the favorites: a trashed or Locked motion file's id becomes null, except for the motion file's own uploader.
*/
export const familyMaskMotionIds = async (
  deps: Pick<Deps, 'family'>,
  auth: AuthDto | undefined,
  body: unknown,
): Promise<void> => {
  if (!isFamilyEnabled() || !auth?.user) {
    return;
  }
  const assets = collectAssetResponses(body) as (FavoriteCarrier & { livePhotoVideoId?: string | null })[];
  const motionIds = [
    ...new Set(assets.map(({ livePhotoVideoId }) => livePhotoVideoId).filter((id): id is string => !!id)),
  ];
  if (motionIds.length === 0) {
    return;
  }
  const unreadable = await deps.family.getUnreadableMotionFiles(motionIds);
  for (const asset of assets) {
    const motionId = asset.livePhotoVideoId;
    if (motionId && unreadable.has(motionId) && unreadable.get(motionId) !== auth.user.id) {
      asset.livePhotoVideoId = null;
    }
  }
};

/**
A photo's stack summary names the stack's primary photo. When readers can't read that primary (trashed, Hidden or
Locked), the summary would hand out its id, so it is left off; the uploader of the primary keeps it.
*/
export const familyMaskStackSummaries = async (
  deps: Pick<Deps, 'family'>,
  auth: AuthDto | undefined,
  body: unknown,
): Promise<void> => {
  if (!isFamilyEnabled() || !auth?.user) {
    return;
  }
  const assets = collectAssetResponses(body) as (FavoriteCarrier & {
    stack?: { primaryAssetId?: string } | null;
  })[];
  const primaryIds = [...new Set(assets.map(({ stack }) => stack?.primaryAssetId).filter((id): id is string => !!id))];
  if (primaryIds.length === 0) {
    return;
  }
  const unreadable = await deps.family.getUnreadableStackPrimaries(primaryIds);
  for (const asset of assets) {
    const primaryId = asset.stack?.primaryAssetId;
    if (primaryId && unreadable.has(primaryId) && unreadable.get(primaryId) !== auth.user.id) {
      asset.stack = null;
    }
  }
};
