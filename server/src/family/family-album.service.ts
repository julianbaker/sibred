import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AlbumUserRole, Permission } from 'src/enum.js';
import { FamilyAlbumEditorsDto, FamilyAlbumResponseDto, FamilyAlbumSummaryDto } from 'src/family/family-album.dto.js';
import { CONTRIBUTOR_ROLES, requireFamilyRole } from 'src/family/family-membership.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { BaseService } from 'src/services/base.service.js';

/**
family fork: albums are private until their owner publishes them to the family (owner 2026-12-09). Only the
owner publishes, makes an album private and picks who edits; editors add photos, remove the ones they
added and comment (the album rules are in utils/access.ts and AlbumService.removeAssets).
*/
@Injectable()
export class FamilyAlbumService extends BaseService {
  /** Every album you are on, with whether it is published and whether you can add to it. */
  async getAll(auth: AuthDto): Promise<FamilyAlbumSummaryDto[]> {
    await requireFamilyRole(this.familyRepository, auth);
    const rows = await this.familyRepository.getAlbumFamilyStates(auth.user.id);
    // a Viewer adds only to their own unpublished albums (owner 2026-12-20), the same rule as AlbumAssetCreate
    const viewer = await this.accessRepository.family.isViewer(auth.user.id);
    return rows.map((row) => {
      const published = !!row.publishedAt;
      const isOwner = row.role === AlbumUserRole.Owner;
      return {
        albumId: row.albumId,
        ownerId: row.ownerId,
        isOwner,
        published,
        publishedAt: row.publishedAt ?? null,
        canAdd: viewer ? isOwner && !published : isOwner || (published && row.role === AlbumUserRole.Editor),
      };
    });
  }

  async get(auth: AuthDto, albumId: string): Promise<FamilyAlbumResponseDto> {
    await requireFamilyRole(this.familyRepository, auth);
    await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [albumId] });
    return this.map(auth, albumId);
  }

  async publish(auth: AuthDto, albumId: string, dto: FamilyAlbumEditorsDto): Promise<FamilyAlbumResponseDto> {
    const { familyId } = await this.requireOwner(auth, albumId, CONTRIBUTOR_ROLES);
    const editorIds = await this.validEditors(auth, familyId, dto.userIds);
    await this.familyRepository.publishAlbum(familyId, albumId, auth.user.id, editorIds);
    return this.map(auth, albumId);
  }

  async makePrivate(auth: AuthDto, albumId: string): Promise<FamilyAlbumResponseDto> {
    const { familyId } = await this.requireOwner(auth, albumId, CONTRIBUTOR_ROLES);
    await this.familyRepository.unpublishAlbum(familyId, albumId);
    return this.map(auth, albumId);
  }

  async setEditors(auth: AuthDto, albumId: string, dto: FamilyAlbumEditorsDto): Promise<FamilyAlbumResponseDto> {
    const { familyId } = await this.requireOwner(auth, albumId, CONTRIBUTOR_ROLES);
    const editorIds = await this.validEditors(auth, familyId, dto.userIds);
    if (!(await this.familyRepository.setAlbumEditors(familyId, albumId, editorIds))) {
      throw new BadRequestException('Only a Family album has editors');
    }
    return this.map(auth, albumId);
  }

  /** Adds editors to a published album, leaving the others as they are. */
  async addEditors(auth: AuthDto, albumId: string, dto: FamilyAlbumEditorsDto): Promise<FamilyAlbumResponseDto> {
    const { familyId } = await this.requireOwner(auth, albumId, CONTRIBUTOR_ROLES);
    const added = await this.validEditors(auth, familyId, dto.userIds);
    if (
      !(await this.familyRepository.setAlbumEditors(familyId, albumId, (current) => [
        ...new Set([...current, ...added]),
      ]))
    ) {
      throw new BadRequestException('Only a Family album has editors');
    }
    return this.map(auth, albumId);
  }

  /** Takes one editor off a published album (they stay a viewer), leaving the others as they are. */
  async removeEditor(auth: AuthDto, albumId: string, userId: string): Promise<FamilyAlbumResponseDto> {
    const { familyId } = await this.requireOwner(auth, albumId, CONTRIBUTOR_ROLES);
    // a removed member's grant is kept for Restore and not listed; this is how the owner takes it away
    const removed = await this.familyRepository.getRemovedUserIds([userId]);
    const changed = removed.has(userId)
      ? await this.familyRepository.revokeRemovedEditor(familyId, albumId, userId)
      : await this.familyRepository.setAlbumEditors(familyId, albumId, (current) =>
          current.filter((id) => id !== userId),
        );
    if (!changed) {
      throw new BadRequestException('Only a Family album has editors');
    }
    return this.map(auth, albumId);
  }

  /** You can open the album, you own it, and you are a member who may change things. */
  private async requireOwner(auth: AuthDto, albumId: string, roles: FamilyRole[]) {
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, roles);
    // an admin of the server gets nothing here: not found unless the album is theirs or shared with them
    await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [albumId] });
    const state = await this.familyRepository.getAlbumFamilyState(albumId);
    if (!state) {
      throw new BadRequestException('Album not found');
    }
    if (state.ownerId !== auth.user.id) {
      throw new ForbiddenException('Only the owner of an album can publish it, make it private or choose who edits');
    }
    return { familyId };
  }

  private async validEditors(auth: AuthDto, familyId: string, userIds: string[]): Promise<string[]> {
    const ids = [...new Set(userIds)];
    if (ids.includes(auth.user.id)) {
      throw new BadRequestException('You own the album; list only the others who can edit');
    }
    const roles = await this.familyRepository.getMemberRoles(familyId, ids);
    for (const id of ids) {
      const role = roles.get(id);
      if (!role) {
        throw new BadRequestException('Editors must be members of your family');
      }
      if (role === FamilyRole.Viewer) {
        throw new BadRequestException("Viewers can look but can't edit");
      }
    }
    return ids;
  }

  private async map(auth: AuthDto, albumId: string): Promise<FamilyAlbumResponseDto> {
    const state = await this.familyRepository.getAlbumFamilyState(albumId);
    if (!state) {
      throw new BadRequestException('Album not found');
    }
    const isOwner = state.ownerId === auth.user.id;
    const published = !!state.publishedAt;
    const addable = await this.checkAccess({ auth, permission: Permission.AlbumAssetCreate, ids: [albumId] });
    const canAdd = addable.has(albumId);
    // photos you added that their uploader has since trashed or locked are no longer yours to see, so not listed
    const added =
      !isOwner && canAdd ? [...(await this.familyRepository.getAlbumAssetsAddedBy(albumId, auth.user.id))] : [];
    const readable = await this.checkAccess({ auth, permission: Permission.AssetRead, ids: added });
    const removableAssetIds = added.filter((id) => readable.has(id));
    return {
      albumId,
      ownerId: state.ownerId,
      isOwner,
      published,
      publishedAt: state.publishedAt,
      publishedBy: state.publishedBy,
      editorIds: published ? state.editorIds : [],
      canAdd,
      // the owner removes any photo, a Viewer only while the album is theirs alone (the same rule as AlbumAssetDelete)
      canRemoveAny: isOwner && (!published || !(await this.accessRepository.family.isViewer(auth.user.id))),
      removableAssetIds,
    };
  }
}
