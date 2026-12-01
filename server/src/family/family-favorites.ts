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
a viewer may favorite but may not edit). Returns false when the family features are off or the user is in no
family; stock Immich then keeps the favorite on the photo, for its owner only.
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
  const membership = await family.getMembership(auth.user.id);
  if (!membership) {
    return false;
  }
  if (ids.length === 0) {
    return true;
  }

  // their own photos (wherever they are), and the photos the family shares
  const [owned, shared] = await Promise.all([
    access.asset.checkOwnerAccess(auth.user.id, new Set(ids), auth.session?.hasElevatedPermission),
    family.getFamilyAssetIds(membership.familyId, ids),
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
  const membership = await family.getMembership(auth.user.id);
  if (!membership) {
    return null;
  }
  return family.getFavoriteAssetIds(auth.user.id, ids);
};
