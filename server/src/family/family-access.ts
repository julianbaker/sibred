import { ExpressionBuilder, Kysely, sql } from 'kysely';
import { ChunkedSet, DummyValue, GenerateSql } from 'src/decorators.js';
import { AlbumUserRole, AssetVisibility } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { DB } from 'src/schema/index.js';

const EDIT_ROLES = [FamilyRole.Admin, FamilyRole.Member];
const TRASH_OTHERS_ROLES = [FamilyRole.Admin];
const ALL_ROLES = [FamilyRole.Admin, FamilyRole.Member, FamilyRole.Viewer];

/**
Removed members: their photos stay shared, so a photo's uploader (`owner`) counts as a member whether or not they
were removed; the person asking (`me`) must be a current member.

The one definition of a photo the family shares: in the owner's timeline or archive, and not trashed.
Locked and hidden photos are the owner's alone, whoever asks for them by id. Reads, downloads, edits,
comments, faces and cached face crops all use this.
*/
export const FAMILY_VISIBILITIES = [AssetVisibility.Timeline, AssetVisibility.Archive];

/**
What a member may read: FAMILY_VISIBILITIES, plus the Hidden video half of a Live Photo, but only while a live
still image in Timeline or Archive points at it (whoever sees the still sees the video). The video half of a
Locked still stays Locked's: Hidden alone grants nothing. Locked is never readable by anyone but the uploader.
*/
export const readableVisibility = (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.or([
    eb('asset.visibility', 'in', FAMILY_VISIBILITIES),
    eb.and([
      eb('asset.visibility', '=', AssetVisibility.Hidden),
      eb.exists(
        eb
          .selectFrom('asset as still')
          .select(sql.lit(1).as('one'))
          .whereRef('still.livePhotoVideoId', '=', 'asset.id')
          .where('still.deletedAt', 'is', null)
          .where('still.visibility', 'in', FAMILY_VISIBILITIES),
      ),
    ]),
  ]);

/**
For queries over an album's photos (map pins, download manifests): the photo is yours, or uploaded by someone
outside every family (stock sharing), or one the family rule lets you read. An album a member added a photo to
keeps granting stock access, so this drops what the family rule withholds: Locked photos, and a Hidden video
half with no readable still. Pass it only while the family is enabled.
*/
export const familyReadablePhoto = (viewerId: string) => (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.or([
    eb('asset.ownerId', '=', viewerId),
    eb.not(
      eb.exists(
        eb
          .selectFrom('family_member as uploader')
          .select(sql.lit(1).as('one'))
          .whereRef('uploader.userId', '=', 'asset.ownerId'),
      ),
    ),
    readableVisibility(eb),
  ]);

/**
Family fork: an album shares the photos in it with its members, but not what the family rule withholds: another
member's trashed photo, a Locked one, or a Hidden video half with no readable still. Only for queries that have
`asset` in scope.
*/
export const albumReadable = (userId: string) => (eb: ExpressionBuilder<DB, 'asset'>) =>
  eb.and([
    eb.or([eb('asset.deletedAt', 'is', null), eb('asset.ownerId', '=', userId)]),
    familyReadablePhoto(userId)(eb),
  ]);

/**
Access checks that let family members act on each other's photos. `asset.ownerId` means "uploaded by": it no
longer decides who can SEE a photo. Every current member reads every live, non-Locked photo uploaded by anyone in
the family (the uploader may be a removed member); writes go by role. Stock checks still grant the uploader.
*/
export class FamilyAccess {
  constructor(private db: Kysely<DB>) {}

  /** True when the user is a Viewer in a family: viewers see and download everything and change nothing. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async isViewer(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('family_member')
      .select('family_member.userId')
      .where('family_member.userId', '=', userId)
      .where('family_member.role', '=', FamilyRole.Viewer)
      .where('family_member.removedAt', 'is', null)
      .executeTakeFirst();
    return !!row;
  }

  /** A removed member: sign-in is locked, and nothing is written (comments, likes, deletes) in their name. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async isRemoved(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('family_member')
      .select('family_member.userId')
      .where('family_member.userId', '=', userId)
      .where('family_member.removedAt', 'is not', null)
      .executeTakeFirst();
    return !!row;
  }

  /**
  Reading, viewing and downloading the family's photos, including a Live Photo's video half: every current member,
  whatever their role.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  checkAssetReadAccess(userId: string, assetIds: Set<string>): Promise<Set<string>> {
    return this.checkAssetAccess(userId, assetIds, ALL_ROLES, true);
  }

  /**
  An album grants stock read access to the photos in it. For a photo uploaded by a family member that grant is
  held to the family rule too: a Locked photo, or a Hidden video half whose still is gone or no longer readable,
  is not readable through an album. Photos uploaded by anyone outside every family keep the stock grant.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  async restrictAlbumGrant(userId: string, granted: Set<string>): Promise<Set<string>> {
    if (granted.size === 0) {
      return granted;
    }

    const rows = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.id', 'in', [...granted])
      // the requested photo itself must be live: a trashed motion file stays hidden though its still is not
      .where('asset.deletedAt', 'is', null)
      .where(familyReadablePhoto(userId))
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  /**
  Adding the family's photos to an album the member may edit: every current member, Viewers too, since the album's
  own rules decide who may edit it (a Viewer only their own unpublished albums, owner 2026-12-20).
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  checkAssetShareAccess(userId: string, assetIds: Set<string>): Promise<Set<string>> {
    return this.checkAssetAccess(userId, assetIds, ALL_ROLES);
  }

  /**
  Reading and downloading the files of a photo (original, sidecar, thumbnails): the same as reading the photo
  itself, by asset file id.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  async checkAssetFileReadAccess(userId: string, fileIds: Set<string>): Promise<Set<string>> {
    if (fileIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('asset_file')
      .innerJoin('asset', 'asset.id', 'asset_file.assetId')
      .innerJoin('family_member as owner', 'owner.userId', 'asset.ownerId')
      .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
      .select('asset_file.id')
      .where('asset_file.id', 'in', [...fileIds])
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .where('asset.deletedAt', 'is', null)
      .where(readableVisibility)
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  /**
  Reading a stack: the stack's primary photo is one the member may read. (Its Locked and trashed photos are
  dropped by the stack service, which lists only what the caller can see.)
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  async checkStackReadAccess(userId: string, stackIds: Set<string>): Promise<Set<string>> {
    if (stackIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('stack')
      .innerJoin('asset', 'asset.id', 'stack.primaryAssetId')
      .innerJoin('family_member as owner', 'owner.userId', 'asset.ownerId')
      .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
      .select('stack.id')
      .where('stack.id', 'in', [...stackIds])
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', FAMILY_VISIBILITIES)
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  /**
  Reading the timeline of these users: yourself, and every uploader in your family (removed members included, their
  photos stay). The caller must be a current member.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  async checkTimelineReadAccess(userId: string, uploaderIds: Set<string>): Promise<Set<string>> {
    if (uploaderIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('family_member as owner')
      .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
      .select('owner.userId')
      .where('owner.userId', 'in', [...uploaderIds])
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .execute();
    return new Set(rows.map(({ userId }) => userId));
  }

  /** Metadata edits (dates, places, captions) on other members' photos: admins and members. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  checkAssetEditAccess(userId: string, assetIds: Set<string>): Promise<Set<string>> {
    return this.checkAssetAccess(userId, assetIds, EDIT_ROLES);
  }

  /**
  Trashing other members' photos (into their owner's trash): admins only. Members trash only their own
  (stock owner check). Restoring and emptying the trash are never granted.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  checkAssetTrashAccess(userId: string, assetIds: Set<string>): Promise<Set<string>> {
    return this.checkAssetAccess(userId, assetIds, TRASH_OTHERS_ROLES);
  }

  /** Identifying people: creating, reassigning and deleting faces on other members' photos. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  async checkFaceEditAccess(userId: string, assetFaceIds: Set<string>): Promise<Set<string>> {
    if (assetFaceIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('asset_face')
      .innerJoin('asset', (join) => join.onRef('asset.id', '=', 'asset_face.assetId').on('asset.deletedAt', 'is', null))
      .innerJoin('family_member as owner', 'owner.userId', 'asset.ownerId')
      .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
      .select('asset_face.id')
      .where('asset_face.id', 'in', [...assetFaceIds])
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .where('me.role', 'in', EDIT_ROLES)
      .where('asset.visibility', 'in', FAMILY_VISIBILITIES)
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  /**
  Of these albums, the published ones (see `family_album`) whose owner is in the caller's family, for a current
  member. They read it without any `album_user` row; editing is still the album's own rows (the owner and the
  editors the owner chose).
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 1 })
  async checkPublishedAlbumAccess(
    userId: string,
    albumIds: Set<string>,
    options: { activityEnabled?: boolean } = {},
  ): Promise<Set<string>> {
    if (albumIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('album')
      .innerJoin('family_album', 'family_album.albumId', 'album.id')
      .innerJoin('album_user as owner_row', (join) =>
        join.onRef('owner_row.albumId', '=', 'album.id').on('owner_row.role', '=', sql.lit(AlbumUserRole.Owner)),
      )
      .innerJoin('family_member as owner', 'owner.userId', 'owner_row.userId')
      .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
      .select('album.id')
      .where('album.id', 'in', [...albumIds])
      .where('album.deletedAt', 'is', null)
      .where('family_album.publishedAt', 'is not', null)
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .$if(!!options.activityEnabled, (qb) => qb.where('album.isActivityEnabled', '=', true))
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  /**
  Of these albums, the ones a family member owns, whose editing rights are the family's rules (only the owner
  renames, shares or deletes; see `without`). Albums of people outside a family keep the stock rules.
  */
  @GenerateSql({ params: [DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 0 })
  async getFamilyAlbumIds(albumIds: Set<string>): Promise<Set<string>> {
    if (albumIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('album_user')
      .innerJoin('family_member', 'family_member.userId', 'album_user.userId')
      .select('album_user.albumId')
      .where('album_user.albumId', 'in', [...albumIds])
      .where('album_user.role', '=', sql.lit(AlbumUserRole.Owner))
      .execute();
    return new Set(rows.map(({ albumId }) => albumId));
  }

  /** Of these albums, the ones a family member owns that are not published: nobody but the owner edits those. */
  @GenerateSql({ params: [DummyValue.UUID_SET] })
  @ChunkedSet({ paramIndex: 0 })
  async getPrivateFamilyAlbumIds(albumIds: Set<string>): Promise<Set<string>> {
    if (albumIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('album_user')
      .innerJoin('family_member', 'family_member.userId', 'album_user.userId')
      .leftJoin('family_album', 'family_album.albumId', 'album_user.albumId')
      .select('album_user.albumId')
      .where('album_user.albumId', 'in', [...albumIds])
      .where('album_user.role', '=', sql.lit(AlbumUserRole.Owner))
      .where('family_album.publishedAt', 'is', null)
      .execute();
    return new Set(rows.map(({ albumId }) => albumId));
  }

  private async checkAssetAccess(
    userId: string,
    assetIds: Set<string>,
    roles: FamilyRole[],
    includeMotionParts = false,
  ): Promise<Set<string>> {
    if (assetIds.size === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('asset')
      .innerJoin('family_member as owner', 'owner.userId', 'asset.ownerId')
      .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
      .select('asset.id')
      .where('asset.id', 'in', [...assetIds])
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .where('me.role', 'in', roles)
      .where('asset.deletedAt', 'is', null)
      .where((eb) => (includeMotionParts ? readableVisibility(eb) : eb('asset.visibility', 'in', FAMILY_VISIBILITIES)))
      .execute();
    return new Set(rows.map(({ id }) => id));
  }
}

/** Adds the family grant to a stock grant, only for the ids the stock check didn't already allow. */
export const withFamilyAccess = async (
  granted: Set<string>,
  requested: Set<string>,
  familyCheck: (rest: Set<string>) => Promise<Set<string>>,
): Promise<Set<string>> => {
  const rest = requested.difference(granted);
  return rest.size === 0 ? granted : granted.union(await familyCheck(rest));
};

/** Takes the ids in `drop` out of a stock grant (the family rules narrow a stock grant, never widen it). */
export const withoutFamilyAlbums = async (
  granted: Set<string>,
  drop: (granted: Set<string>) => Promise<Set<string>>,
): Promise<Set<string>> => (granted.size === 0 ? granted : granted.difference(await drop(granted)));

/**
Tags are the family's (owner 2026-12): the ones a removed member or a closed account (closing marks the member
removed) made stay with the family, so every current member can list and use them. A current member's own tags are
theirs as before; nothing else becomes shared.
*/
export const tagOwnedByFormerMember = (eb: ExpressionBuilder<DB, 'tag'>, userId: string) =>
  eb(
    'tag.userId',
    'in',
    eb
      .selectFrom('family_member as gone')
      .innerJoin('family_member as me', 'me.familyId', 'gone.familyId')
      .select('gone.userId')
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .where('gone.removedAt', 'is not', null),
  );
