import { BadRequestException, Injectable } from '@nestjs/common';
import {
  AddUsersDto,
  AlbumResponseDto,
  AlbumStatisticsResponseDto,
  AlbumsAddAssetsDto,
  AlbumsAddAssetsResponseDto,
  CreateAlbumDto,
  GetAlbumsDto,
  MapAlbumDto,
  UpdateAlbumDto,
  UpdateAlbumUserDto,
  mapAlbum,
} from 'src/dtos/album.dto.js';
import { BulkIdErrorReason, BulkIdResponseDto, BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto, isMetadataHidden } from 'src/dtos/auth.dto.js';
import { MapMarkerResponseDto } from 'src/dtos/map.dto.js';
import { AlbumUserRole, Permission } from 'src/enum.js';
import { requireFamilyAlbumUsers, requireFamilyOnlyAlbum } from 'src/family/family-membership.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { AlbumAssetCount } from 'src/repositories/album.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { requireFamilyWriter } from 'src/utils/access.js';
import { addAssets, removeAssets } from 'src/utils/asset.util.js';
import { asDateTimeString } from 'src/utils/date.js';
import { findOrFail } from 'src/utils/misc.js';
import { getPreferences } from 'src/utils/preferences.js';

const mapAlbumMetadata = (metadata?: AlbumAssetCount) => ({
  startDate: asDateTimeString(metadata?.startDate ?? undefined),
  endDate: asDateTimeString(metadata?.endDate ?? undefined),
  assetCount: metadata?.assetCount ?? 0,
  // lastModifiedAssetTimestamp is only used in mobile app, please remove if not need
  lastModifiedAssetTimestamp: asDateTimeString(metadata?.lastModifiedAssetTimestamp ?? undefined),
});

@Injectable()
export class AlbumService extends BaseService {
  async getStatistics(auth: AuthDto): Promise<AlbumStatisticsResponseDto> {
    const [owned, shared, notShared] = await Promise.all([
      this.albumRepository.getAll(auth.user.id, { isOwned: true }),
      this.albumRepository.getAll(auth.user.id, { isShared: true }),
      this.albumRepository.getAll(auth.user.id, { isOwned: true, isShared: false }),
    ]);

    return {
      owned: owned.length,
      shared: shared.length,
      notShared: notShared.length,
    };
  }

  async getAll({ user: { id: ownerId } }: AuthDto, { assetId, ...rest }: GetAlbumsDto): Promise<AlbumResponseDto[]> {
    await this.albumRepository.updateThumbnails();

    const albums = assetId
      ? await this.albumRepository.getByAssetId(ownerId, assetId)
      : await this.albumRepository.getAll(ownerId, rest);

    if (albums.length === 0) {
      return [];
    }

    // Get asset count for each album. Then map the result to an object:
    // { [albumId]: assetCount }
    const results = await this.albumRepository.getMetadataForIds(albums.map((album) => album.id));
    const albumMetadata: Record<string, AlbumAssetCount> = {};
    for (const metadata of results) {
      albumMetadata[metadata.albumId] = metadata;
    }

    return albums.map((album) => ({
      ...mapAlbum(album),
      sharedLinks: undefined,
      ...mapAlbumMetadata(albumMetadata[album.id]),
    }));
  }

  async get(auth: AuthDto, id: string): Promise<AlbumResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [id] });
    await this.albumRepository.updateThumbnails();
    const album = await this.findOrFail(id, auth.user.id);

    const hasSharedUsers = (album.albumUsers && album.albumUsers.length > 1) || !!album.isPublished;
    const hasSharedLink = album.sharedLinks && album.sharedLinks.length > 0;
    const isShared = hasSharedUsers || hasSharedLink;

    return {
      ...(await this.mapWithMetadata(album, auth)),
      contributorCounts:
        isShared && !auth.sharedLink ? await this.albumRepository.getContributorCounts(album.id, auth.user.id) : undefined,
    };
  }

  async getMapMarkers(auth: AuthDto, id: string): Promise<MapMarkerResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AlbumRead, ids: [id] });

    if (isMetadataHidden(auth)) {
      return [];
    }

    return this.mapRepository.getAlbumMapMarkers(id, isFamilyEnabled() ? auth.user.id : undefined);
  }

  async create(auth: AuthDto, dto: CreateAlbumDto): Promise<AlbumResponseDto> {
    await requireFamilyWriter(this.accessRepository, auth);
    const albumUsers = (dto.albumUsers || []).filter(({ userId }) => userId !== auth.user.id);

    for (const { userId } of albumUsers) {
      const exists = await this.userRepository.get(userId, {});
      if (!exists) {
        this.logger.debug('Album creation failed: user not found');
        throw new BadRequestException('Invalid user');
      }
    }

    // family fork: no account outside the family on a family member's album
    await requireFamilyAlbumUsers(
      this.familyRepository,
      auth.user.id,
      albumUsers.map(({ userId }) => userId),
    );

    const allowedAssetIdsSet = await this.checkAccess({
      auth,
      permission: Permission.AssetShare,
      ids: dto.assetIds || [],
    });
    const assetIds = [...allowedAssetIdsSet].map((id) => id);

    const userMetadata = await this.userRepository.getMetadata(auth.user.id);

    // family fork: viewers are viewers in albums too
    const familyAlbumUsers = await this.capFamilyViewers(auth.user.id, albumUsers);

    const album = await this.albumRepository.create(
      {
        albumName: dto.albumName,
        description: dto.description,
        albumThumbnailAssetId: await this.albumRepository.firstValidCover(assetIds),
        order: getPreferences(userMetadata).albums.defaultAssetOrder,
      },
      assetIds,
      [{ userId: auth.user.id, role: AlbumUserRole.Owner }, ...familyAlbumUsers],
      auth.user.id,
    );

    for (const { userId } of albumUsers) {
      await this.eventRepository.emit('AlbumInvite', { id: album.id, userId, senderName: auth.user.name });
    }

    // family fork: a new album is private; the owner publishes it to the family later. Who added each photo is kept
    await this.recordFamilyAlbumAssets(album.id, assetIds, auth.user.id);

    return this.mapWithMetadata(album);
  }

  async update(auth: AuthDto, id: string, dto: UpdateAlbumDto): Promise<AlbumResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AlbumUpdate, ids: [id] });

    const album = await this.findOrFail(id, auth.user.id);

    // family fork: every reader of the album sees the cover, so it must be a live Timeline or Archive photo
    if (dto.albumThumbnailAssetId && !(await this.albumRepository.isValidCover(id, dto.albumThumbnailAssetId))) {
      throw new BadRequestException('Invalid album thumbnail');
    }
    const updatedAlbum = await this.albumRepository.update(
      album.id,
      {
        id: album.id,
        albumName: dto.albumName,
        description: dto.description,
        albumThumbnailAssetId: dto.albumThumbnailAssetId,
        isActivityEnabled: dto.isActivityEnabled,
        order: dto.order,
      },
      auth.user.id,
    );

    return this.mapWithMetadata(updatedAlbum);
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AlbumDelete, ids: [id] });
    await this.albumRepository.delete(id);
  }

  async addAssets(auth: AuthDto, id: string, dto: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    const album = await this.findOrFail(id, auth.user.id);
    await this.requireAccess({ auth, permission: Permission.AlbumAssetCreate, ids: [id] });
    await requireFamilyOnlyAlbum(this.familyRepository, auth.user.id, id);

    const results = await addAssets(
      auth,
      { access: this.accessRepository, bulk: this.albumRepository },
      { parentId: id, assetIds: dto.ids, permission: Permission.AssetShare },
    );

    const { id: firstNewAssetId } = results.find(({ success }) => success) || {};
    if (firstNewAssetId) {
      // family fork: who added each photo
      await this.recordFamilyAlbumAssets(
        id,
        results.filter(({ success }) => success).map(({ id }) => id),
        auth.user.id,
      );

      await this.albumRepository.update(
        id,
        {
          id,
          updatedAt: new Date(),
          // family fork: a cover is a live Timeline or Archive photo, else none
          albumThumbnailAssetId:
            album.albumThumbnailAssetId ??
            (await this.albumRepository.firstValidCover(results.filter(({ success }) => success).map(({ id }) => id))),
        },
        auth.user.id,
      );

      const { userIds, recipientIds } = await this.getUpdateAudience(auth, album);
      await this.eventRepository.emit('AlbumUpdate', { id, userIds, recipientIds });
    }

    return results;
  }

  /**
  Who hears about a change to an album. A private album's owner and editors; an album published to the family,
  every current member (a removed member is not one). Never the person who made the change.
  */
  private async getUpdateAudience(
    auth: AuthDto,
    album: { isPublished?: boolean; albumUsers: { user: { id: string } }[] },
  ): Promise<{ userIds: string[]; recipientIds: string[] }> {
    const userIds = new Set(album.albumUsers.map(({ user }) => user.id));
    if (isFamilyEnabled() && album.isPublished) {
      const membership = await this.familyRepository.getMembership(auth.user.id);
      if (membership) {
        for (const memberId of await this.familyRepository.getMemberIds(membership.familyId)) {
          userIds.add(memberId);
        }
      }
    }
    const all = [...userIds];
    return { userIds: all, recipientIds: all.filter((userId) => userId !== auth.user.id) };
  }

  async addAssetsToAlbums(auth: AuthDto, dto: AlbumsAddAssetsDto): Promise<AlbumsAddAssetsResponseDto> {
    const results: AlbumsAddAssetsResponseDto = {
      success: false,
      error: BulkIdErrorReason.DUPLICATE,
    };

    const allowedAlbumIds = await this.checkAccess({
      auth,
      permission: Permission.AlbumAssetCreate,
      ids: dto.albumIds,
    });
    if (allowedAlbumIds.size === 0) {
      results.error = BulkIdErrorReason.NO_PERMISSION;
      return results;
    }

    for (const albumId of allowedAlbumIds) {
      await requireFamilyOnlyAlbum(this.familyRepository, auth.user.id, albumId);
    }

    const allowedAssetIds = await this.checkAccess({ auth, permission: Permission.AssetShare, ids: dto.assetIds });
    if (allowedAssetIds.size === 0) {
      results.error = BulkIdErrorReason.NO_PERMISSION;
      return results;
    }

    const albumAssetValues: { albumId: string; assetId: string }[] = [];
    const events: { id: string; userIds: string[]; recipientIds: string[] }[] = [];
    for (const albumId of allowedAlbumIds) {
      const existingAssetIds = await this.albumRepository.getAssetIds(albumId, [...allowedAssetIds]);
      const notPresentAssetIds = [...allowedAssetIds.difference(existingAssetIds)];
      if (notPresentAssetIds.length === 0) {
        continue;
      }
      const album = await this.findOrFail(albumId, auth.user.id);
      results.error = undefined;
      results.success = true;

      for (const assetId of notPresentAssetIds) {
        albumAssetValues.push({ albumId, assetId });
      }
      await this.albumRepository.update(
        albumId,
        {
          id: albumId,
          updatedAt: new Date(),
          albumThumbnailAssetId:
            album.albumThumbnailAssetId ?? (await this.albumRepository.firstValidCover(notPresentAssetIds)),
        },
        auth.user.id,
      );
      const { userIds, recipientIds } = await this.getUpdateAudience(auth, album);
      events.push({ id: albumId, userIds, recipientIds });
    }

    await this.albumRepository.addAssetIdsToAlbums(albumAssetValues);
    // family fork: who added each photo
    for (const albumId of new Set(albumAssetValues.map((value) => value.albumId))) {
      await this.recordFamilyAlbumAssets(
        albumId,
        albumAssetValues.filter((value) => value.albumId === albumId).map((value) => value.assetId),
        auth.user.id,
      );
    }
    for (const event of events) {
      await this.eventRepository.emit('AlbumUpdate', event);
    }

    return results;
  }

  async removeAssets(auth: AuthDto, id: string, dto: BulkIdsDto): Promise<BulkIdResponseDto[]> {
    await this.requireAccess({ auth, permission: Permission.AlbumAssetDelete, ids: [id] });

    const album = await this.findOrFail(id, auth.user.id);
    const results = await removeAssets(
      auth,
      { access: this.accessRepository, bulk: this.albumRepository },
      {
        parentId: id,
        assetIds: dto.ids,
        canAlwaysRemove: Permission.AlbumDelete,
        // family fork: an editor removes only the photos they added
        restrict: (assetIds) => this.familyRemovableAssets(auth, id, assetIds),
      },
    );

    const removedIds = results.filter(({ success }) => success).map(({ id }) => id);
    if (removedIds.length > 0) {
      if (album.albumThumbnailAssetId && removedIds.includes(album.albumThumbnailAssetId)) {
        await this.albumRepository.updateThumbnails();
      }

      // family fork: the live update reaches everyone who can see the album (a published one: every member)
      const { userIds } = await this.getUpdateAudience(auth, album);
      await this.eventRepository.emit('AlbumUpdate', { id, userIds, recipientIds: [] });
    }

    return results;
  }

  async addUsers(auth: AuthDto, id: string, { albumUsers }: AddUsersDto): Promise<AlbumResponseDto> {
    await this.requireAccess({ auth, permission: Permission.AlbumShare, ids: [id] });

    const album = await this.findOrFail(id, auth.user.id);

    // family fork: checked for everyone first, so a refused request adds nobody
    await requireFamilyAlbumUsers(
      this.familyRepository,
      album.albumUsers.find(({ role }) => role === AlbumUserRole.Owner)?.user.id ?? auth.user.id,
      albumUsers.map(({ userId }) => userId),
    );

    for (const { userId, role } of albumUsers) {
      if (role === AlbumUserRole.Owner) {
        throw new BadRequestException('Cannot add another owner');
      }

      const exists = album.albumUsers.some(({ user: { id } }) => id === userId);
      if (exists) {
        continue;
      }

      const user = await this.userRepository.get(userId, {});
      if (!user) {
        this.logger.debug('Adding user to album failed: user not found');
        throw new BadRequestException('Invalid user');
      }

      const owner = album.albumUsers.find(({ role }) => role === AlbumUserRole.Owner);
      const [capped] = await this.capFamilyViewers(owner?.user.id ?? auth.user.id, [{ userId, role }]);
      await this.albumUserRepository.create({ userId, albumId: id, role: capped.role });
      await this.eventRepository.emit('AlbumInvite', { id, userId, senderName: auth.user.name });
    }

    return this.mapWithMetadata(await this.findOrFail(id, auth.user.id));
  }

  async removeUser(auth: AuthDto, id: string, userId: string | 'me'): Promise<void> {
    if (userId === 'me') {
      userId = auth.user.id;
    }

    const album = await this.findOrFail(id, auth.user.id);

    const exists = album.albumUsers.find(({ user: { id } }) => id === userId);
    if (!exists) {
      throw new BadRequestException('Album not shared with user');
    }

    if (
      exists.role === AlbumUserRole.Owner &&
      album.albumUsers.filter(({ role }) => role === AlbumUserRole.Owner).length === 1
    ) {
      throw new BadRequestException('Cannot remove the last album owner');
    }

    // non-admin can remove themselves
    if (auth.user.id !== userId) {
      await this.requireAccess({ auth, permission: Permission.AlbumShare, ids: [id] });
    }

    await this.albumUserRepository.delete({ albumId: id, userId });
  }

  async updateUser(auth: AuthDto, id: string, userId: string, dto: UpdateAlbumUserDto): Promise<void> {
    await this.requireAccess({ auth, permission: Permission.AlbumShare, ids: [id] });

    const album = await this.findOrFail(id, userId);
    const owner = album.albumUsers[0];

    if (owner.user.id === userId) {
      throw new BadRequestException('User is owner');
    }

    // family fork: viewers are viewers in albums too
    const [{ role }] = await this.capFamilyViewers(owner.user.id, [{ userId, role: dto.role }]);
    await this.albumUserRepository.update({ albumId: id, userId }, { role });
  }

  /**
  Family fork: remembers who added photos to an album (kept only while the family features are on). Recorded
  after the insert; when two people add the same photo at the same moment the first to record it is its adder,
  which is true of both of them.
  */
  private async recordFamilyAlbumAssets(albumId: string, assetIds: string[], userId: string) {
    if (isFamilyEnabled()) {
      await this.familyRepository.recordAlbumAssets(albumId, assetIds, userId);
    }
  }

  /**
  Family fork: of the photos someone other than the owner asks to remove from a family member's album, only the
  ones they added (photos from before this was recorded have no adder, so only the owner removes those).
  */
  private async familyRemovableAssets(auth: AuthDto, albumId: string, assetIds: Set<string>): Promise<Set<string>> {
    if (!isFamilyEnabled()) {
      return assetIds;
    }
    const state = await this.familyRepository.getAlbumFamilyState(albumId);
    if (!state?.familyId) {
      return assetIds;
    }
    return assetIds.intersection(
      await this.familyRepository.getAlbumAssetsAddedBy(albumId, auth.user.id, [...assetIds]),
    );
  }

  /** Family fork: a family Viewer is never an editor of a family member's album. */
  private async capFamilyViewers<T extends { userId: string; role?: AlbumUserRole }>(
    ownerId: string,
    albumUsers: T[],
  ): Promise<T[]> {
    if (!isFamilyEnabled() || albumUsers.length === 0) {
      return albumUsers;
    }
    const viewers = await this.familyRepository.getViewersInOwnerFamily(
      ownerId,
      albumUsers.map(({ userId }) => userId),
    );
    return albumUsers.map((item) => (viewers.has(item.userId) ? { ...item, role: AlbumUserRole.Viewer } : item));
  }

  private findOrFail(id: string, authUserId: string) {
    return findOrFail(() => this.albumRepository.getById(id, authUserId), 'Album');
  }

  private async mapWithMetadata(album: MapAlbumDto, auth?: AuthDto): Promise<AlbumResponseDto> {
    const [metadata] = await this.albumRepository.getMetadataForIds([album.id]);
    return { ...mapAlbum(album, { auth }), ...mapAlbumMetadata(metadata) };
  }
}
