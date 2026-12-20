import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, Updateable, sql } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import {
  AlbumUserRole,
  AssetFileType,
  AssetStatus,
  AssetType,
  AssetVisibility,
  SourceType,
  UserAvatarColor,
  UserStatus,
} from 'src/enum.js';
import { FAMILY_VISIBILITIES, readableVisibility } from 'src/family/family-access.js';
import { FEED_ITEM_ASSET_CAP } from 'src/family/family-feed.dto.js';
import { FamilyHistoryAction, FamilyInviteRequestStatus, FamilyRole } from 'src/family/family.enum.js';
import { lockFamilyGraph } from 'src/family/graph-lock.js';
import { FamilyCommentTable } from 'src/family/schema/family-comment.table.js';
import { FamilyHistoryTable } from 'src/family/schema/family-history.table.js';
import { FamilyInviteRequestTable } from 'src/family/schema/family-invite-request.table.js';
import { FamilyInviteTable } from 'src/family/schema/family-invite.table.js';
import { FamilyPersonTable } from 'src/family/schema/family-person.table.js';
import { FamilyRelationTable } from 'src/family/schema/family-relation.table.js';
import { isPetGroup, shareableFace } from 'src/family/shareable-face.js';
import { DB } from 'src/schema/index.js';
import { anyUuid, motionFileReadable } from 'src/utils/database.js';

/** Albums published to the whole family (private ones have no row, or one without a publish time). */
const publishedAlbum = (eb: ExpressionBuilder<DB, 'album'>) =>
  eb.exists(
    eb
      .selectFrom('family_album')
      .select(sql.lit(1).as('one'))
      .whereRef('family_album.albumId', '=', 'album.id')
      .where('family_album.publishedAt', 'is not', null),
  );

const unpublishedAlbum = (eb: ExpressionBuilder<DB, 'album'>) => eb.not(publishedAlbum(eb));

/** Albums somebody else edits: when the owner's account closes the longest-standing editor keeps them. */
const albumWithEditors = (eb: ExpressionBuilder<DB, 'album'>) =>
  eb.exists(
    eb
      .selectFrom('album_user')
      .select(sql.lit(1).as('one'))
      .whereRef('album_user.albumId', '=', 'album.id')
      .where('album_user.role', '=', AlbumUserRole.Editor),
  );

/** The domain of the placeholder address a closed account keeps (a valid, undeliverable address: the real one is freed). */
const CLOSED_ACCOUNT_EMAIL_DOMAIN = 'closed.invalid';

/** What a closed account is called wherever the family shows who uploaded something. */
export const FORMER_MEMBER_NAME = 'Former member';

export type FamilyMembership = { familyId: string; clusterGroupId: string; role: FamilyRole };

export type FamilyReport = {
  familyId: string;
  familyName: string;
  members: number;
  assets: number;
  people: number;
  namedPeople: number;
  peopleWithBirthDate: number;
  faces: number;
  facesWithPerson: number;
};

/** Where the feed resumes: the last item's time (microsecond-precision UTC text, from the database) and id. */
export type FeedCursor = { at: string; id: string };

export type FeedPhotoGroupRow = {
  id: string;
  userId: string;
  userName: string;
  assetIds: string[];
  /** Per photo of `assetIds`: a video's length in milliseconds, or null for a photo. */
  durations: Array<number | null>;
  count: number;
  videoCount: number;
  startedAt: Date;
  createdAt: Date;
  cursorAt: string;
};

export type FeedAlbumRow = {
  /** The album's id. */
  id: string;
  userId: string;
  userName: string;
  albumName: string;
  /** A photo of the album to show as its cover. */
  coverAssetId: string;
  /** How many photos and videos of the album the family can see. */
  count: number;
  /** When the album was published. */
  createdAt: Date;
  cursorAt: string;
};

export type FeedCommentRow = {
  id: string;
  userId: string | null;
  userName: string | null;
  assetId: string;
  text: string;
  createdAt: Date;
  startedAt: Date;
  commentCount: number;
  commenters: Array<{ userId: string | null; userName: string | null }>;
  cursorAt: string;
};

const FEED_TIMESTAMP = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`);

@Injectable()
export class FamilyRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  /**
  Deletes for good the given photos of the caller's trash, as `TrashRepository.empty` does for all of it: only rows
  the caller owns that are still trashed, so a photo recovered meanwhile (or never trashed) is left alone.
  */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  async emptyTrashAssets(userId: string, ids: string[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    const { numUpdatedRows } = await this.db
      .updateTable('asset')
      .where('ownerId', '=', userId)
      .where('status', '=', AssetStatus.Trashed)
      .where('id', '=', anyUuid(ids))
      .set({ status: AssetStatus.Deleted })
      .executeTakeFirst();
    return Number(numUpdatedRows);
  }

  /**
  Every (city, state, country) of the photos and videos on the Library's timeline (not archived, locked or trashed)
  of these owners. Cities of one name in different places stay apart.
  */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  getLibraryPlaces(userIds: string[]) {
    return this.db
      .selectFrom('asset_exif')
      .innerJoin('asset', 'asset.id', 'asset_exif.assetId')
      .select(['asset_exif.city as city', 'asset_exif.state as state', 'asset_exif.country as country'])
      .distinct()
      .where('asset.ownerId', '=', anyUuid(userIds))
      .where('asset.visibility', '=', AssetVisibility.Timeline)
      .where('asset.deletedAt', 'is', null)
      .where('asset_exif.city', 'is not', null)
      .where('asset_exif.city', '!=', '')
      .orderBy('city')
      .orderBy('country')
      .orderBy('state')
      .$narrowType<{ city: string }>()
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getMembership(userId: string): Promise<FamilyMembership | undefined> {
    return this.db
      .selectFrom('family_member')
      .innerJoin('family', 'family.id', 'family_member.familyId')
      .select(['family_member.familyId', 'family.clusterGroupId', 'family_member.role'])
      .where('family_member.userId', '=', userId)
      .where('family_member.removedAt', 'is', null)
      .executeTakeFirst();
  }

  /** The family a photo's uploader belongs to, including an uploader who was removed (their photos stay the family's). */
  @GenerateSql({ params: [DummyValue.UUID] })
  async getUploaderFamilyId(userId: string): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('family_member')
      .select('family_member.familyId')
      .where('family_member.userId', '=', userId)
      .executeTakeFirst();
    return row?.familyId;
  }

  /** Whether the photo is one the family shares: live, in the Timeline or Archive, and uploaded by a family member. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async isSharedPhoto(assetId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('asset')
      .innerJoin('family_member', 'family_member.userId', 'asset.ownerId')
      .select('asset.id')
      .where('asset.id', '=', assetId)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
      .executeTakeFirst();
    return !!row;
  }

  /**
  Everyone whose uploads belong to this user's family (the user, the other current members, and removed members:
  their photos stay in the family). Empty when the user is not a current member. This is the one list the family's
  timeline, search, memories, map and statistics are scoped by (`asset.ownerId` means "uploaded by").
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async getFamilyUploaderIds(userId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom('family_member as me')
      .innerJoin('family_member as uploader', 'uploader.familyId', 'me.familyId')
      .select('uploader.userId')
      .where('me.userId', '=', userId)
      .where('me.removedAt', 'is', null)
      .execute();
    return rows.map(({ userId }) => userId);
  }

  /**
  The photos another member of the user's family already holds for these file checksums (SHA-1 of the file), oldest
  first. This is what makes one file uploaded by two members one family photo: the second upload is answered as a
  duplicate of the photo returned here. Only photos the family can read count: live (a photo in another member's
  trash is theirs alone, so it is not a duplicate), never Locked, and a Hidden video half only while a readable
  still points at it. The uploader may be a removed member or a closed account. The user's own photos are not
  looked at here (stock Immich's own-duplicate check, trash included, stays in the asset repository). Someone
  who is in no family has no one else's photos to match.
  */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.BUFFER]] })
  getFamilyUploadDuplicates(userId: string, checksums: Buffer[], db: Kysely<DB> = this.db) {
    if (checksums.length === 0) {
      return Promise.resolve([]);
    }
    return db
      .selectFrom('asset')
      .select(['asset.id', 'asset.checksum', 'asset.ownerId'])
      .where('asset.checksum', 'in', checksums)
      .where('asset.libraryId', 'is', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.ownerId', '!=', userId)
      .where(readableVisibility)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('family_member as uploader')
            .innerJoin('family_member as me', 'me.familyId', 'uploader.familyId')
            .select(sql.lit(1).as('one'))
            .whereRef('uploader.userId', '=', 'asset.ownerId')
            .where('me.userId', '=', userId)
            .where('me.removedAt', 'is', null),
        ),
      )
      .orderBy('asset.createdAt', 'asc')
      .orderBy('asset.id', 'asc')
      .execute();
  }

  /**
  Stores an upload (the `insert` callback runs inside this transaction) only if it is still allowed and still new at
  the moment of the insert, with the rows locked just for as long as that takes (not across file I/O):
  - the uploader is still a current member who may add photos (a removal, an account closure or a demotion to Viewer
    that committed after the earlier checks is seen: the family row is held in share mode, so removals wait);
  - nobody stored the same file meanwhile: a lock per family and checksum makes two members' overlapping uploads
    of one file take turns, so the second finds the first (the uploader's own copy still comes first);
  - the storage quota holds, and the size is charged here (the user row is locked), so parallel uploads of
    different files cannot each pass the same remaining allowance. The charge is taken back if the upload fails
    later, and the photo's own deletion gives it back as before.
  Someone who is in no family has no family rules but keeps the duplicate and quota rules.
  */
  async insertUploadChecked<T>(
    userId: string,
    checksum: Buffer,
    size: number,
    insert: (trx: Kysely<DB>) => Promise<T>,
  ): Promise<
    { result: 'created'; value: T } | { result: 'duplicate'; id: string } | { result: 'removed' | 'viewer' | 'quota' }
  > {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('family_member')
        .select('familyId')
        .where('userId', '=', userId)
        .executeTakeFirst();
      if (row) {
        await trx.selectFrom('family').select('id').where('id', '=', row.familyId).forShare().executeTakeFirst();
        const member = await trx
          .selectFrom('family_member')
          .select(['role', 'removedAt'])
          .where('userId', '=', userId)
          .executeTakeFirst();
        if (!member || member.removedAt) {
          return { result: 'removed' as const };
        }
        if (member.role === FamilyRole.Viewer) {
          return { result: 'viewer' as const };
        }
      }

      const key = `${row?.familyId ?? userId}:${checksum.toString('hex')}`;
      await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(trx);

      const account = await trx
        .selectFrom('user')
        .select(['deletedAt', 'quotaSizeInBytes', 'quotaUsageInBytes'])
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!account || account.deletedAt) {
        return { result: 'removed' as const };
      }

      const own = await trx
        .selectFrom('asset')
        .select('id')
        .where('ownerId', '=', userId)
        .where('checksum', '=', checksum)
        .where('libraryId', 'is', null)
        .limit(1)
        .executeTakeFirst();
      if (own) {
        return { result: 'duplicate' as const, id: own.id };
      }
      const [other] = await this.getFamilyUploadDuplicates(userId, [checksum], trx);
      if (other) {
        return { result: 'duplicate' as const, id: other.id };
      }

      if (account.quotaSizeInBytes !== null && account.quotaSizeInBytes < Number(account.quotaUsageInBytes) + size) {
        return { result: 'quota' as const };
      }

      const value = await insert(trx);
      await trx
        .updateTable('user')
        .set({ quotaUsageInBytes: sql`"quotaUsageInBytes" + ${size}`, updatedAt: new Date() })
        .where('id', '=', userId)
        .execute();
      return { result: 'created' as const, value };
    });
  }

  /**
  True when the asset is the video half of another family member's Live Photo that the user can read: a live, Hidden
  video of a member of the user's family that a readable still points at. A still the user uploads may point at it
  as its own motion part (the same Live Photo reached the family twice) without changing the other member's video.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async isFamilyMotionVideo(userId: string, videoId: string, db: Kysely<DB> = this.db): Promise<boolean> {
    const row = await db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.id', '=', videoId)
      .where('asset.type', '=', AssetType.Video)
      .where('asset.visibility', '=', AssetVisibility.Hidden)
      .where('asset.libraryId', 'is', null)
      .where('asset.deletedAt', 'is', null)
      .where('asset.ownerId', '!=', userId)
      .where(readableVisibility)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('family_member as uploader')
            .innerJoin('family_member as me', 'me.familyId', 'uploader.familyId')
            .select(sql.lit(1).as('one'))
            .whereRef('uploader.userId', '=', 'asset.ownerId')
            .where('me.userId', '=', userId)
            .where('me.removedAt', 'is', null),
        ),
      )
      .executeTakeFirst();
    return !!row;
  }

  /**
  True when a family admin removed this user: their sign-in is locked (password, passkey, session token, API key).
  False for everyone else, including people who were never in a family.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async isSignInLocked(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('family_member')
      .select('family_member.userId')
      .where('family_member.userId', '=', userId)
      .where('family_member.removedAt', 'is not', null)
      .executeTakeFirst();
    return !!row;
  }

  /**
  True when this user may not sign in with a password, OAuth or a passkey: they were removed from the family (their
  sign-in is locked), or a family exists and they belong to no family at all (an account whose join failed halfway
  must not be usable until startup repairs it). Without a family nobody is refused, so a server that has not set
  its family up yet works as stock Immich. Sessions and API keys that already exist are not touched by the second
  case; only the removal locks those (`isSignInLocked`).
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async isLoginRefused(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('user')
      .select('user.id')
      .where('user.id', '=', userId)
      .where((eb) =>
        eb.or([
          eb.exists(
            eb
              .selectFrom('family_member')
              .select(sql.lit(1).as('one'))
              .whereRef('family_member.userId', '=', 'user.id')
              .where('family_member.removedAt', 'is not', null),
          ),
          eb.and([
            eb.exists(eb.selectFrom('family').select(sql.lit(1).as('one'))),
            eb.not(
              eb.exists(
                eb
                  .selectFrom('family_member')
                  .select(sql.lit(1).as('one'))
                  .whereRef('family_member.userId', '=', 'user.id'),
              ),
            ),
          ]),
        ]),
      )
      .executeTakeFirst();
    return !!row;
  }

  /** Accounts that belong to no family (not even as a removed member), oldest first: what startup repairs. */
  @GenerateSql()
  getUnattachedUsers() {
    return this.db
      .selectFrom('user')
      .select(['user.id', 'user.email'])
      .where('user.deletedAt', 'is', null)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('family_member').whereRef('family_member.userId', '=', 'user.id'))))
      .orderBy('user.createdAt', 'asc')
      .execute();
  }

  /** Which of these users were removed from the family (their sign-in is locked). */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  async getRemovedUserIds(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .selectFrom('family_member')
      .select('userId')
      .where('userId', '=', anyUuid(userIds))
      .where('removedAt', 'is not', null)
      .execute();
    return new Set(rows.map(({ userId }) => userId));
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getFamily(id: string) {
    return this.db.selectFrom('family').selectAll().where('id', '=', id).executeTakeFirst();
  }

  /** Which of these person groups are family people (kept even with no photos). */
  async getFamilyPersonGroupIds(personGroupIds: string[]): Promise<Set<string>> {
    if (personGroupIds.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .selectFrom('family_person')
      .select('personGroupId')
      .where('personGroupId', '=', anyUuid(personGroupIds))
      .execute();
    return new Set(rows.map((row) => row.personGroupId));
  }

  updateFamily(id: string, values: { name?: string; wordmark?: string | null }) {
    return this.db.updateTable('family').set(values).where('id', '=', id).execute();
  }

  @GenerateSql()
  getAnyFamily() {
    return this.db.selectFrom('family').selectAll().orderBy('createdAt', 'asc').executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getMembers(familyId: string) {
    return this.db
      .selectFrom('family_member')
      .innerJoin('user', (join) => join.onRef('user.id', '=', 'family_member.userId').on('user.deletedAt', 'is', null))
      .select([
        'family_member.userId',
        'family_member.role',
        'family_member.createdAt',
        'family_member.addedById',
        'user.name',
        'user.email',
        'user.isAdmin',
      ])
      .where('family_member.familyId', '=', familyId)
      .where('family_member.removedAt', 'is', null)
      .orderBy('family_member.createdAt', 'asc')
      .execute();
  }

  /**
  People a family admin removed (sign-in locked, photos still in the family), newest removal first, with whether an
  account deletion is pending (Immich's delayed deletion: the user is soft-deleted until the server's delay passes).
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getRemovedMembers(familyId: string) {
    return (
      this.db
        .selectFrom('family_member')
        .innerJoin('user', 'user.id', 'family_member.userId')
        .select([
          'family_member.userId',
          'family_member.role',
          'family_member.removedAt',
          'user.name',
          'user.email',
          'user.deletedAt',
          'user.isAdmin',
          'user.status',
        ])
        .where('family_member.familyId', '=', familyId)
        .where('family_member.removedAt', 'is not', null)
        // a closed account is gone for good: it is no longer listed to restore or delete
        .where('user.status', '!=', UserStatus.Closed)
        .orderBy('family_member.removedAt', 'desc')
        .execute()
    );
  }

  /**
  The ids of the family's current members. Removed members are left out unless `includeRemoved` is set: that is
  for "whose photos does the family hold" (their photos stay), never for "who is in the family now".
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getMemberIds(familyId: string, { includeRemoved = false }: { includeRemoved?: boolean } = {}): Promise<string[]> {
    return this.db
      .selectFrom('family_member')
      .select('userId')
      .where('familyId', '=', familyId)
      .$if(!includeRemoved, (qb) => qb.where('removedAt', 'is', null))
      .execute()
      .then((rows) => rows.map(({ userId }) => userId));
  }

  createFamily(clusterGroupId: string, name?: string) {
    return this.db
      .insertInto('family')
      .values({ clusterGroupId, ...(name && { name }) })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  addMember(member: { userId: string; familyId: string; role: FamilyRole; addedById: string | null }) {
    return this.db.insertInto('family_member').values(member).returningAll().executeTakeFirstOrThrow();
  }

  private async lockFamily(trx: Kysely<DB>, familyId: string) {
    await trx.selectFrom('family').select('id').where('id', '=', familyId).forUpdate().executeTakeFirst();
  }

  /** The user's current (not removed) membership of the family, read inside a transaction that holds the family lock. */
  private getActiveMember(trx: Kysely<DB>, familyId: string, userId: string) {
    return trx
      .selectFrom('family_member')
      .select('role')
      .where('familyId', '=', familyId)
      .where('userId', '=', userId)
      .where('removedAt', 'is', null)
      .executeTakeFirst();
  }

  /**
  One admin role (P174): a family Admin is the server admin and nobody else is. Written in the same transaction as
  every role change, so Administration's powers end the moment someone stops being an Admin.
  */
  private async setServerAdmin(trx: Kysely<DB>, userId: string, role: FamilyRole) {
    await trx
      .updateTable('user')
      .set({ isAdmin: role === FamilyRole.Admin })
      .where('id', '=', userId)
      .execute();
  }

  /** Creates the family, its first admin and the history entry in one transaction: all or nothing. */
  async createFamilyWithAdmin(clusterGroupId: string, name: string | undefined, userId: string) {
    return this.db.transaction().execute(async (trx) => {
      const family = await trx
        .insertInto('family')
        .values({ clusterGroupId, ...(name && { name }) })
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('family_member')
        .values({ userId, familyId: family.id, role: FamilyRole.Admin, addedById: userId })
        .execute();
      await this.setServerAdmin(trx, userId, FamilyRole.Admin);
      // everyone recognized before the family existed is the family's now
      await trx
        .insertInto('family_person')
        .columns(['personGroupId', 'familyId'])
        .expression((eb) =>
          eb
            .selectFrom('person_group')
            .select(['person_group.id', sql.val(family.id).as('familyId')])
            .where(({ not, exists, selectFrom }) =>
              not(
                exists(
                  selectFrom('family_person')
                    .select('family_person.personGroupId')
                    .whereRef('family_person.personGroupId', '=', 'person_group.id'),
                ),
              ),
            ),
        )
        .execute();
      await trx
        .insertInto('family_history')
        .values({
          familyId: family.id,
          userId,
          action: FamilyHistoryAction.FamilyCreate,
          entityType: 'family',
          entityId: family.id,
          before: null,
          after: { name: family.name },
        })
        .execute();
      return family;
    });
  }

  /** Adds a member and records it in one transaction. False when the user already is in a family. */
  async addMemberWithHistory(
    member: { userId: string; familyId: string; role: FamilyRole; addedById: string | null },
    actorId: string | null,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, member.familyId);
      const existing = await trx
        .selectFrom('family_member')
        .select('userId')
        .where('userId', '=', member.userId)
        .executeTakeFirst();
      if (existing) {
        return false;
      }
      await trx.insertInto('family_member').values(member).execute();
      await this.setServerAdmin(trx, member.userId, member.role);
      await trx
        .insertInto('family_history')
        .values({
          familyId: member.familyId,
          userId: actorId,
          action: FamilyHistoryAction.MemberAdd,
          entityType: 'user',
          entityId: member.userId,
          before: null,
          after: { role: member.role },
        })
        .execute();
      return true;
    });
  }

  /**
  Changes a member's role and records it, with the family row locked so two admins cannot each demote
  themselves after both saw two admins.
  */
  async changeMemberRole(
    familyId: string,
    userId: string,
    role: FamilyRole,
    actorId: string,
  ): Promise<
    { result: 'changed'; previous: FamilyRole } | { result: 'unchanged' | 'not-a-member' | 'last-admin' | 'not-admin' }
  > {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      // the acting admin is checked again here, under the lock: they may have been demoted or removed since the
      // service looked, and then change nothing
      const liveAdmins = await this.liveAdminIds(trx, familyId);
      if (!liveAdmins.includes(actorId)) {
        return { result: 'not-admin' as const };
      }
      const members = await trx
        .selectFrom('family_member')
        .select(['userId', 'role'])
        .where('familyId', '=', familyId)
        .where('removedAt', 'is', null)
        .execute();
      const member = members.find((item) => item.userId === userId);
      if (!member) {
        return { result: 'not-a-member' as const };
      }
      if (member.role === role) {
        return { result: 'unchanged' as const };
      }
      if (member.role === FamilyRole.Admin && (await this.isOnlyLiveAdmin(trx, familyId, userId))) {
        return { result: 'last-admin' as const };
      }
      await trx.updateTable('family_member').set({ role }).where('userId', '=', userId).execute();
      await this.setServerAdmin(trx, userId, role);
      if (role === FamilyRole.Viewer) {
        // owner 2026-12-20: a published album they own goes to another of its editors, else to an admin; their
        // private albums stay theirs. It is done before their editor rows go, so it reads the album's editors as they were
        await this.handOverPublishedAlbums(trx, familyId, userId, actorId === userId ? undefined : actorId, liveAdmins);
        // a Viewer only looks (every published album is readable through the family rule): editing the family's
        // albums ends with the role change, not at a later reconcile
        await sql`
          delete from "album_user" au
          using "album_user" owner_row
          join "family_member" m on m."userId" = owner_row."userId" and m."familyId" = ${familyId}
          where owner_row."albumId" = au."albumId" and owner_row."role" = ${AlbumUserRole.Owner}
            and au."userId" = ${userId} and au."role" = ${AlbumUserRole.Editor}
        `.execute(trx);
      }
      await trx
        .insertInto('family_history')
        .values({
          familyId,
          userId: actorId,
          action: FamilyHistoryAction.MemberRoleUpdate,
          entityType: 'user',
          entityId: userId,
          before: { role: member.role },
          after: { role },
        })
        .execute();
      return { result: 'changed' as const, previous: member.role as FamilyRole };
    });
  }

  /**
  Ends what a member started for the family: invites they made stop working (and the link an admin made for a
  request of theirs), requests they made are declined. Inside a transaction.
  */
  private async endInvitesOf(trx: Kysely<DB>, familyId: string, userId: string, actorId: string | null) {
    // invites they made stop working; requests they made are declined (an approved link of theirs is revoked too)
    const revokedInvites = await trx
      .updateTable('family_invite')
      .set({ revokedAt: new Date() })
      .where('familyId', '=', familyId)
      .where('revokedAt', 'is', null)
      .where((eb) =>
        eb.or([
          eb('createdById', '=', userId),
          // the link an admin made for a request of theirs is theirs to give out: it goes with them
          eb(
            'id',
            'in',
            eb
              .selectFrom('family_invite_request')
              .select('inviteId as id')
              .where('requestedById', '=', userId)
              .where('status', '=', FamilyInviteRequestStatus.Approved)
              .where('inviteId', 'is not', null),
          ),
        ]),
      )
      .returning('id')
      .execute();
    if (revokedInvites.length > 0) {
      await trx
        .updateTable('family_invite_request')
        .set({ inviteToken: null })
        .where('inviteId', '=', anyUuid(revokedInvites.map(({ id }) => id)))
        .execute();
    }
    const declinedRequests = await trx
      .updateTable('family_invite_request')
      .set({ status: FamilyInviteRequestStatus.Declined, decidedById: actorId, decidedAt: new Date() })
      .where('familyId', '=', familyId)
      .where('requestedById', '=', userId)
      .where('status', '=', FamilyInviteRequestStatus.Pending)
      .returning('id')
      .execute();

    return { revokedInvites, declinedRequests };
  }

  private inviteEndHistory(
    familyId: string,
    actorId: string | null,
    revokedInvites: Array<{ id: string }>,
    declinedRequests: Array<{ id: string }>,
  ) {
    return [
      ...revokedInvites.map(({ id }) => ({
        familyId,
        userId: actorId,
        action: FamilyHistoryAction.InviteRevoke,
        entityType: 'invite',
        entityId: id,
        before: null,
        after: { reason: 'creator or requester removed' },
      })),
      ...declinedRequests.map(({ id }) => ({
        familyId,
        userId: actorId,
        action: FamilyHistoryAction.InviteRequestDecline,
        entityType: 'invite-request',
        entityId: id,
        before: { status: FamilyInviteRequestStatus.Pending },
        after: { status: FamilyInviteRequestStatus.Declined, reason: 'requester removed' },
      })),
    ];
  }

  /**
  Removes a member in one transaction, with the family row locked (an Admin cannot go: make them a Member first). Removing locks the person's sign-in; it undoes none of the family's sharing, because their
  photos stay in the family: the row stays with the role they had (for Restore) and is marked removed, their
  sessions and API keys go, invites they made are revoked, requests they made are declined, and it is recorded.
  Returns the ids of the sessions that were revoked, so open pages can be told.
  */
  async removeMemberChecked(
    familyId: string,
    userId: string,
    actorId: string,
  ): Promise<
    | { result: 'removed'; role: FamilyRole; sessionIds: string[] }
    | { result: 'not-a-member' }
    | { result: 'admin' }
    | { result: 'not-admin' }
  > {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      // the acting admin is checked again here, under the lock (see changeMemberRole)
      const liveAdmins = await this.liveAdminIds(trx, familyId);
      if (!liveAdmins.includes(actorId)) {
        return { result: 'not-admin' as const };
      }
      const members = await trx
        .selectFrom('family_member')
        .select(['userId', 'role'])
        .where('familyId', '=', familyId)
        .where('removedAt', 'is', null)
        .execute();
      const member = members.find((item) => item.userId === userId);
      if (!member) {
        return { result: 'not-a-member' as const };
      }
      // an Admin is the server admin (P174) and is never removed: make them a Member first. Read under the family
      // lock, which every role change takes, so a promotion in flight cannot slip past
      if (member.role === FamilyRole.Admin) {
        return { result: 'admin' as const };
      }

      await trx
        .updateTable('family_member')
        .set({ removedAt: new Date(), removedById: actorId })
        .where('userId', '=', userId)
        .execute();

      // sign-in is locked at every check; sessions and API keys also go now, so nothing stays signed in
      const sessions = await trx.deleteFrom('session').where('userId', '=', userId).returning('id').execute();
      await trx.deleteFrom('api_key').where('userId', '=', userId).execute();

      const { revokedInvites, declinedRequests } = await this.endInvitesOf(trx, familyId, userId, actorId);

      await trx
        .insertInto('family_history')
        .values([
          {
            familyId,
            userId: actorId,
            action: FamilyHistoryAction.MemberRemove,
            entityType: 'user',
            entityId: userId,
            before: { role: member.role },
            after: null,
          },
          ...this.inviteEndHistory(familyId, actorId, revokedInvites, declinedRequests),
        ])
        .execute();
      return { result: 'removed' as const, role: member.role as FamilyRole, sessionIds: sessions.map(({ id }) => id) };
    });
  }

  /**
  Brings a removed member back, with the role they had, and records it. Their sign-in works again with the same
  password. Invites they made stay revoked and requests stay declined.

  One transaction under the family lock, with the acting admin and the removal rechecked and the user row locked:
  a pending account deletion is cancelled here (account and albums), and an account the purge job has already
  claimed (status Removing) is refused, so a restore never half-succeeds against a delete in flight.
  */
  async restoreMemberChecked(
    familyId: string,
    userId: string,
    actorId: string,
  ): Promise<
    | { result: 'restored'; role: FamilyRole; accountRestored: boolean }
    | { result: 'not-removed' }
    | { result: 'not-admin' }
    | { result: 'purging' }
    | { result: 'closed' }
  > {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      const actor = await this.getActiveMember(trx, familyId, actorId);
      if (actor?.role !== FamilyRole.Admin) {
        return { result: 'not-admin' as const };
      }
      const account = await trx
        .selectFrom('user')
        .select(['status', 'deletedAt'])
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      const member = await trx
        .selectFrom('family_member')
        .select('role')
        .where('familyId', '=', familyId)
        .where('userId', '=', userId)
        .where('removedAt', 'is not', null)
        .executeTakeFirst();
      if (!account || !member) {
        return { result: 'not-removed' as const };
      }
      if (account.status === UserStatus.Closed) {
        return { result: 'closed' as const };
      }
      if (account.status === UserStatus.Removing) {
        return { result: 'purging' as const };
      }

      const accountRestored = !!account.deletedAt;
      if (accountRestored) {
        await trx.updateTable('album').set({ deletedAt: null }).where(this.isAlbumOwnedBy(userId)).execute();
        await trx
          .updateTable('user')
          .set({ status: UserStatus.Active, deletedAt: null })
          .where('id', '=', userId)
          .execute();
      }

      await trx
        .updateTable('family_member')
        .set({ removedAt: null, removedById: null })
        .where('userId', '=', userId)
        .execute();
      await this.setServerAdmin(trx, userId, member.role as FamilyRole);
      // anything that raced the removal (a session made as it happened) must not come back with them
      await trx.deleteFrom('session').where('userId', '=', userId).execute();
      await trx.deleteFrom('api_key').where('userId', '=', userId).execute();
      await trx
        .insertInto('family_history')
        .values({
          familyId,
          userId: actorId,
          action: FamilyHistoryAction.MemberRestore,
          entityType: 'user',
          entityId: userId,
          before: null,
          after: { role: member.role },
        })
        .execute();
      return { result: 'restored' as const, role: member.role as FamilyRole, accountRestored };
    });
  }

  /**
  Starts Immich's delayed deletion of a removed member's account in one transaction under the family lock (the
  same one Restore takes): the acting admin and the removal are rechecked and the user row is locked, so a
  concurrent Restore, promotion to server admin or purge claim cannot interleave. The account is soft-deleted
  (status Deleted) and its albums hidden, as Administration does; the purge job removes it after the server's delay.
  */
  async deleteRemovedAccountChecked(
    familyId: string,
    userId: string,
    actorId: string,
  ): Promise<
    | { result: 'started'; role: FamilyRole }
    | { result: 'not-removed' }
    | { result: 'not-admin' }
    | { result: 'server-admin' }
    | { result: 'pending' }
    | { result: 'purging' }
    | { result: 'closed' }
  > {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      const actor = await this.getActiveMember(trx, familyId, actorId);
      if (actor?.role !== FamilyRole.Admin) {
        return { result: 'not-admin' as const };
      }
      const account = await trx
        .selectFrom('user')
        .select(['isAdmin', 'status', 'deletedAt'])
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      const member = await trx
        .selectFrom('family_member')
        .select('role')
        .where('familyId', '=', familyId)
        .where('userId', '=', userId)
        .where('removedAt', 'is not', null)
        .executeTakeFirst();
      if (!account || !member) {
        return { result: 'not-removed' as const };
      }
      if (account.isAdmin) {
        return { result: 'server-admin' as const };
      }
      if (account.status === UserStatus.Closed) {
        return { result: 'closed' as const };
      }
      if (account.status === UserStatus.Removing) {
        return { result: 'purging' as const };
      }
      if (account.deletedAt) {
        return { result: 'pending' as const };
      }

      await trx
        .updateTable('user')
        .set({ status: UserStatus.Deleted, deletedAt: new Date() })
        .where('id', '=', userId)
        .execute();
      // published albums stay readable by the family while the deletion waits: they are kept for good at the end
      await this.softDeleteUnpublishedAlbums(userId, trx);
      await trx
        .insertInto('family_history')
        .values({
          familyId,
          userId: actorId,
          action: FamilyHistoryAction.MemberDeleteAccount,
          entityType: 'user',
          entityId: userId,
          before: { role: member.role },
          after: null,
        })
        .execute();
      return { result: 'started' as const, role: member.role as FamilyRole };
    });
  }

  /**
  Hides the albums of a user whose account is being deleted, as Administration does, except the ones published to
  the family and the private ones somebody else edits: those stay readable the whole time and are kept for good
  when the account is closed (see closeAccount). Used by
  Delete Account and by Administration's user delete.
  */
  async softDeleteUnpublishedAlbums(userId: string, db: Kysely<DB> = this.db): Promise<void> {
    await db
      .updateTable('album')
      .set({ deletedAt: new Date() })
      .where(this.isAlbumOwnedBy(userId))
      .where(unpublishedAlbum)
      .where((eb) => eb.not(albumWithEditors(eb)))
      .execute();
  }

  /**
  The family's admins who can still act: current members whose account is not being deleted (an account whose
  deletion Administration or Delete Account started, or that is closed, no longer counts as an admin).
  */
  private async liveAdminIds(db: Kysely<DB>, familyId: string): Promise<string[]> {
    const admins = await db
      .selectFrom('family_member')
      .innerJoin('user', 'user.id', 'family_member.userId')
      .select('family_member.userId')
      .where('family_member.familyId', '=', familyId)
      .where('family_member.role', '=', FamilyRole.Admin)
      .where('family_member.removedAt', 'is', null)
      .where('user.deletedAt', 'is', null)
      .execute();
    return admins.map(({ userId }) => userId);
  }

  /** The user is the family's only admin who can still act (an admin whose deletion is pending does not count). */
  private async isOnlyLiveAdmin(db: Kysely<DB>, familyId: string, userId: string) {
    const admins = await this.liveAdminIds(db, familyId);
    return admins.length === 1 && admins[0] === userId;
  }

  /**
  Administration's user delete, in one transaction under the family lock so two deletes (or a delete and a removal)
  cannot each leave the other admin standing: refuses the last admin who can still act, hides the albums nobody
  keeps, starts the deletion (soft-deleted, or claimed for the purge job when forced) and records who started it,
  so the published albums go to that admin when the account closes. Someone in no family has no family rules.
  */
  async startAdministrationDelete(
    userId: string,
    actorId: string,
    force: boolean,
  ): Promise<'started' | 'last-admin' | 'already-closed'> {
    return this.db.transaction().execute(async (trx) => {
      // only the family's id is read before the lock; the role and the removal are read again under it, so a change
      // that committed while this waited is seen
      const familyRow = await trx
        .selectFrom('family_member')
        .select('familyId')
        .where('userId', '=', userId)
        .executeTakeFirst();
      if (familyRow) {
        await this.lockFamily(trx, familyRow.familyId);
      }
      const member = familyRow
        ? await trx
            .selectFrom('family_member')
            .select(['familyId', 'role', 'removedAt'])
            .where('userId', '=', userId)
            .executeTakeFirst()
        : undefined;
      const account = await trx
        .selectFrom('user')
        .select(['status', 'deletedAt'])
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (account?.status === UserStatus.Closed) {
        return 'already-closed' as const;
      }
      if (member) {
        // whoever is not a live admin (a member, a removed admin, one already pending deletion) is never "the last"
        const admins = await this.liveAdminIds(trx, member.familyId);
        if (admins.length === 1 && admins[0] === userId) {
          return 'last-admin' as const;
        }
      }

      await this.softDeleteUnpublishedAlbums(userId, trx);
      await trx
        .updateTable('user')
        .set({ status: force ? UserStatus.Removing : UserStatus.Deleted, deletedAt: new Date() })
        .where('id', '=', userId)
        .execute();
      if (member) {
        await trx
          .insertInto('family_history')
          .values({
            familyId: member.familyId,
            userId: actorId,
            action: FamilyHistoryAction.MemberDeleteAccount,
            entityType: 'user',
            entityId: userId,
            before: { role: member.role },
            after: null,
          })
          .execute();
      }
      return 'started' as const;
    });
  }

  /**
  Closes a family member's account for good, once the server's delay after Delete Account (or Administration's
  delete) has passed: the photos they uploaded, their files and the faces in them stay with the family exactly as
  before, and nothing of the person stays that could sign in or says who they were.

  In one transaction, under the family lock and a lock on the user row, and safe to run again:
  - the member is marked removed (if they were not yet) and the invites and requests they made end;
  - their sessions, API keys, passkeys, preferences, bookmarks and person stars, memories, tags, shared links,
    workflows and notifications are deleted; likes and comments stay as the family's history; their tags stay
    where they are (tags are the family's, and the schema still keys them to the account that made them);
  - a private album somebody edits goes to its longest-standing editor (they keep it, its photos, likes and
    comments); private albums nobody edits are deleted; Locked photos (only from before the family existed) are
    deleted by the cleanup that follows the closing (see below), with their files;
  - albums published to the family stay published and move to the family admin
    who started the deletion (else the oldest current admin; with no other admin they stay with the closed
    account, which keeps them alive), and their place on other people's albums is dropped;
  - the account row stays, because `asset.ownerId` ("uploaded by") points at it: it gets status Closed, no
    password, no sign-in of any kind, the name "Former member", and a placeholder email that frees the real address
    for a new account.
  The cleanup (Locked photos with their files, the profile picture's folder) is not part of this transaction but is
  kept findable from the data (`getClosedAccountsPendingCleanup`) and retried until it is done.
  Returns null for someone in no family (stock deletion applies), else who to sign out and who got the albums.
  */
  async closeAccount(userId: string): Promise<null | {
    familyId: string;
    sessionIds: string[];
    successorId: string | null;
  }> {
    return this.db.transaction().execute(async (trx) => {
      const member = await trx
        .selectFrom('family_member')
        .select(['familyId', 'role', 'removedAt'])
        .where('userId', '=', userId)
        .executeTakeFirst();
      if (!member) {
        return null;
      }
      const { familyId } = member;
      await this.lockFamily(trx, familyId);
      const account = await trx
        .selectFrom('user')
        .select(['status', 'deletedAt'])
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!account) {
        return null;
      }
      if (account.status === UserStatus.Closed) {
        return { familyId, sessionIds: [], successorId: null };
      }

      // who the published albums go to: the admin who started the deletion if they still are one, else the oldest
      const starter = await trx
        .selectFrom('family_history')
        .innerJoin('family_member', 'family_member.userId', 'family_history.userId')
        .innerJoin('user', 'user.id', 'family_history.userId')
        .select('family_history.userId')
        .where('user.deletedAt', 'is', null)
        .where('family_history.familyId', '=', familyId)
        .where('family_history.entityId', '=', userId)
        .where('family_history.action', '=', FamilyHistoryAction.MemberDeleteAccount)
        .where('family_member.role', '=', FamilyRole.Admin)
        .where('family_member.removedAt', 'is', null)
        .where('family_member.userId', '!=', userId)
        .orderBy('family_history.createdAt', 'desc')
        .executeTakeFirst();
      const oldest = starter
        ? undefined
        : await trx
            .selectFrom('family_member')
            .innerJoin('user', (join) =>
              join.onRef('user.id', '=', 'family_member.userId').on('user.deletedAt', 'is', null),
            )
            .select('family_member.userId')
            .where('family_member.familyId', '=', familyId)
            .where('family_member.role', '=', FamilyRole.Admin)
            .where('family_member.removedAt', 'is', null)
            .where('family_member.userId', '!=', userId)
            .orderBy('family_member.createdAt', 'asc')
            .executeTakeFirst();
      const successorId = starter?.userId ?? oldest?.userId ?? null;

      // out of the family's current members; what they started for it ends
      if (!member.removedAt) {
        await trx
          .updateTable('family_member')
          .set({ removedAt: new Date(), removedById: null })
          .where('userId', '=', userId)
          .execute();
      }
      const ended = member.removedAt
        ? { revokedInvites: [], declinedRequests: [] }
        : await this.endInvitesOf(trx, familyId, userId, null);

      // their sign-in, and everything personal
      const sessions = await trx.deleteFrom('session').where('userId', '=', userId).returning('id').execute();
      await trx.deleteFrom('api_key').where('userId', '=', userId).execute();
      await trx.deleteFrom('passkey').where('userId', '=', userId).execute();
      await trx.deleteFrom('auth_challenge').where('userId', '=', userId).execute();
      await trx.deleteFrom('user_metadata').where('userId', '=', userId).execute();
      await trx.deleteFrom('family_asset_favorite').where('userId', '=', userId).execute();
      await trx.deleteFrom('family_app_login_code').where('userId', '=', userId).execute();
      await trx.deleteFrom('memory').where('ownerId', '=', userId).execute();
      await trx.deleteFrom('shared_link').where('userId', '=', userId).execute();
      await trx.deleteFrom('workflow').where('ownerId', '=', userId).execute();
      await trx.deleteFrom('notification').where('userId', '=', userId).execute();
      await trx
        .deleteFrom('partner')
        .where((eb) => eb.or([eb('sharedById', '=', userId), eb('sharedWithId', '=', userId)]))
        .execute();

      // albums: a private album somebody edits goes to its longest-standing editor, who keeps it with its photos,
      // likes and comments; private albums nobody edits are deleted; published ones stay (and move to the successor)
      const privateAlbums = await trx
        .selectFrom('album')
        .select('album.id')
        .where(this.isAlbumOwnedBy(userId))
        .where(unpublishedAlbum)
        .execute();
      const deleteIds: string[] = [];
      const keptIds: string[] = [];
      for (const { id: albumId } of privateAlbums) {
        const editor = await trx
          .selectFrom('album_user')
          .innerJoin('family_member', 'family_member.userId', 'album_user.userId')
          .innerJoin('user', 'user.id', 'album_user.userId')
          .select('album_user.userId')
          .where('album_user.albumId', '=', albumId)
          .where('album_user.role', '=', AlbumUserRole.Editor)
          .where('family_member.familyId', '=', familyId)
          .where('family_member.removedAt', 'is', null)
          .where('user.deletedAt', 'is', null)
          .orderBy('album_user.createdAt', 'asc')
          .orderBy('album_user.userId', 'asc')
          .executeTakeFirst();
        if (!editor) {
          deleteIds.push(albumId);
          continue;
        }
        await trx.deleteFrom('album_user').where('albumId', '=', albumId).where('userId', '=', editor.userId).execute();
        await trx
          .updateTable('album_user')
          .set({ userId: editor.userId })
          .where('albumId', '=', albumId)
          .where('userId', '=', userId)
          .where('role', '=', AlbumUserRole.Owner)
          .execute();
        await trx.updateTable('album').set({ deletedAt: null }).where('id', '=', albumId).execute();
        keptIds.push(albumId);
      }
      if (deleteIds.length > 0) {
        await trx.deleteFrom('album').where('id', '=', anyUuid(deleteIds)).execute();
      }
      const published = await trx
        .selectFrom('album')
        .select('album.id')
        .where(this.isAlbumOwnedBy(userId))
        .where(publishedAlbum)
        .execute();
      const publishedIds = published.map(({ id }) => id);
      if (publishedIds.length > 0) {
        if (successorId) {
          // the successor may already be on the album as a viewer or editor: the owner row replaces that
          await trx
            .deleteFrom('album_user')
            .where('albumId', '=', anyUuid(publishedIds))
            .where('userId', '=', successorId)
            .execute();
          await trx
            .updateTable('album_user')
            .set({ userId: successorId })
            .where('albumId', '=', anyUuid(publishedIds))
            .where('userId', '=', userId)
            .where('role', '=', AlbumUserRole.Owner)
            .execute();
        }
        // an earlier delete may have hidden them; a published album is never hidden or deleted with the account
        await trx.updateTable('album').set({ deletedAt: null }).where('id', '=', anyUuid(publishedIds)).execute();
        keptIds.push(...publishedIds);
      }
      // a kept album's cover stays a live Timeline or Archive photo: when it is not (or there is none), the first
      // such photo of the album takes over, else the album has no cover
      if (keptIds.length > 0) {
        await sql`
          update "album" set "albumThumbnailAssetId" = (
            select a."id" from "album_asset" aa
            inner join "asset" a on a."id" = aa."assetId"
            where aa."albumId" = "album"."id" and a."deletedAt" is null and a."visibility" in ('timeline', 'archive')
            order by aa."createdAt" asc, a."id" asc limit 1
          )
          where "album"."id" = any(${keptIds}::uuid[])
            and not exists (
              select 1 from "album_asset" aa
              inner join "asset" a on a."id" = aa."assetId"
              where aa."albumId" = "album"."id" and aa."assetId" = "album"."albumThumbnailAssetId"
                and a."deletedAt" is null and a."visibility" in ('timeline', 'archive')
            )
        `.execute(trx);
      }
      // their place on other people's albums (an album the closed account itself keeps stays as it is)
      await trx
        .deleteFrom('album_user')
        .where('userId', '=', userId)
        .where('role', '!=', AlbumUserRole.Owner)
        .execute();

      // the account stays only as the name on what they uploaded
      await trx
        .updateTable('user')
        .set({
          status: UserStatus.Closed,
          deletedAt: account.deletedAt ?? new Date(),
          name: FORMER_MEMBER_NAME,
          email: `closed-${userId}@${CLOSED_ACCOUNT_EMAIL_DOMAIN}`,
          password: null,
          pinCode: null,
          oauthId: null,
          isAdmin: false,
          shouldChangePassword: false,
          avatarColor: UserAvatarColor.Primary,
          // the picture's folder is removed (and the path cleared) by the cleanup that follows, which is retried until
          // done: closing is not finished while this or a Locked photo is left
          profileChangedAt: new Date(),
        })
        .where('id', '=', userId)
        .execute();

      await trx
        .insertInto('family_history')
        .values([
          {
            familyId,
            userId: successorId,
            action: FamilyHistoryAction.MemberAccountClose,
            entityType: 'user',
            entityId: userId,
            before: { role: member.role },
            after: { albumsMovedTo: successorId },
          },
          ...this.inviteEndHistory(familyId, null, ended.revokedInvites, ended.declinedRequests),
        ])
        .execute();

      return { familyId, sessionIds: sessions.map(({ id }) => id), successorId };
    });
  }

  /** True once the server's family exists (it is created at setup, before anyone is added). */
  async hasFamily(): Promise<boolean> {
    const row = await this.db.selectFrom('family').select('id').limit(1).executeTakeFirst();
    return !!row;
  }

  /** Gives a claimed (Removing) account back to the waiting state, so the next nightly check can try it again. */
  async unclaimDeletion(userId: string): Promise<void> {
    await this.db
      .updateTable('user')
      .set({ status: UserStatus.Deleted })
      .where('id', '=', userId)
      .where('status', '=', UserStatus.Removing)
      .execute();
  }

  /**
  An account that is being deleted and belongs to no family, but has uploads (its family join was cut short, and the
  startup repair skips accounts whose deletion is pending): it joins the family as a removed member, so it is
  closed through the normal closure path and its uploads stay. Its sign-in stays refused (it is removed and its
  account is deleted). False when it is already in a family.
  */
  async addRemovedMember(familyId: string, clusterGroupId: string, userId: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      const existing = await trx
        .selectFrom('family_member')
        .select('userId')
        .where('userId', '=', userId)
        .executeTakeFirst();
      if (existing) {
        return false;
      }
      await trx.updateTable('user').set({ clusterGroupId }).where('id', '=', userId).execute();
      await trx
        .insertInto('family_member')
        .values({ userId, familyId, role: FamilyRole.Member, addedById: null, removedAt: new Date() })
        .execute();
      await trx
        .insertInto('family_history')
        .values({
          familyId,
          userId: null,
          action: FamilyHistoryAction.MemberAdd,
          entityType: 'user',
          entityId: userId,
          before: null,
          after: { role: FamilyRole.Member, removed: true },
        })
        .execute();
      return true;
    });
  }

  /** True when the user owns photos or videos they uploaded (not library files). */
  async hasUploads(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.ownerId', '=', userId)
      .where('asset.libraryId', 'is', null)
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }

  /** Closed accounts whose cleanup was cut short: a profile picture path still set, or Locked photos left. */
  @GenerateSql()
  async getClosedAccountsPendingCleanup(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('user')
      .select('user.id')
      .where('user.status', '=', UserStatus.Closed)
      .where((eb) =>
        eb.or([
          eb('user.profileImagePath', '!=', ''),
          eb.exists(
            eb
              .selectFrom('asset')
              .select(sql.lit(1).as('one'))
              .whereRef('asset.ownerId', '=', 'user.id')
              .where('asset.libraryId', 'is', null)
              .where('asset.visibility', '=', AssetVisibility.Locked),
          ),
        ]),
      )
      .execute();
    return rows.map(({ id }) => id);
  }

  /** The closed account's profile picture is gone from disk: nothing is left to clean for it. */
  async markClosedProfileCleaned(userId: string): Promise<void> {
    await this.db
      .updateTable('user')
      .set({ profileImagePath: '' })
      .where('id', '=', userId)
      .where('status', '=', UserStatus.Closed)
      .execute();
  }

  async getLockedAssetIdsOf(userId: string): Promise<string[]> {
    return this.getLockedAssetIds(this.db, userId);
  }

  private async getLockedAssetIds(db: Kysely<DB>, userId: string): Promise<string[]> {
    const rows = await db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.ownerId', '=', userId)
      .where('asset.libraryId', 'is', null)
      .where('asset.visibility', '=', AssetVisibility.Locked)
      .execute();
    return rows.map(({ id }) => id);
  }

  /** Albums the user owns (the album's Owner row is theirs). */
  /**
  The published albums someone owns, when they become a Viewer (owner 2026-12-20): each goes to its longest-standing
  editor who is a current, writing member of the family (the same order account closing uses), else to the admin
  making the change, else to the longest-standing other admin. The new owner's own editor row gives way to the owner
  row; the Viewer keeps no row on it and reads it like anyone in the family. Photos, likes, comments and who added
  each photo stay as they are. Private albums are not touched.
  */
  private async handOverPublishedAlbums(
    trx: Kysely<DB>,
    familyId: string,
    userId: string,
    actingAdminId: string | undefined,
    liveAdminIds: string[],
  ) {
    const published = await trx
      .selectFrom('album')
      .select('album.id')
      .where(this.isAlbumOwnedBy(userId))
      .where(publishedAlbum)
      .execute();
    if (published.length === 0) {
      return;
    }
    let fallbackId = actingAdminId;
    const otherAdminIds = liveAdminIds.filter((id) => id !== userId);
    if (!fallbackId && otherAdminIds.length > 0) {
      const oldest = await trx
        .selectFrom('family_member')
        .select('userId')
        .where('familyId', '=', familyId)
        .where('userId', 'in', otherAdminIds)
        .orderBy('createdAt', 'asc')
        .orderBy('userId', 'asc')
        .executeTakeFirst();
      fallbackId = oldest?.userId;
    }
    for (const { id: albumId } of published) {
      const editor = await trx
        .selectFrom('album_user')
        .innerJoin('family_member', 'family_member.userId', 'album_user.userId')
        .innerJoin('user', 'user.id', 'album_user.userId')
        .select('album_user.userId')
        .where('album_user.albumId', '=', albumId)
        .where('album_user.role', '=', AlbumUserRole.Editor)
        .where('album_user.userId', '!=', userId)
        .where('family_member.familyId', '=', familyId)
        .where('family_member.removedAt', 'is', null)
        .where('family_member.role', '!=', FamilyRole.Viewer)
        .where('user.deletedAt', 'is', null)
        .orderBy('album_user.createdAt', 'asc')
        .orderBy('album_user.userId', 'asc')
        .executeTakeFirst();
      const successorId = editor?.userId ?? fallbackId;
      if (!successorId) {
        // no other admin exists only when the last admin is demoted, which changeMemberRole refuses
        continue;
      }
      await trx.deleteFrom('album_user').where('albumId', '=', albumId).where('userId', '=', successorId).execute();
      await trx
        .updateTable('album_user')
        .set({ userId: successorId })
        .where('albumId', '=', albumId)
        .where('userId', '=', userId)
        .where('role', '=', AlbumUserRole.Owner)
        .execute();
    }
  }

  private isAlbumOwnedBy(userId: string) {
    return (eb: ExpressionBuilder<DB, 'album'>) =>
      eb.exists(
        eb
          .selectFrom('album_user')
          .whereRef('album_user.albumId', '=', 'album.id')
          .where('album_user.role', '=', AlbumUserRole.Owner)
          .where('album_user.userId', '=', userId),
      );
  }

  /** True when both users are members of the same family (the pair is part of the managed mesh). */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async isSameFamily(userA: string, userB: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('family_member as a')
      .innerJoin('family_member as b', 'b.familyId', 'a.familyId')
      .select('a.familyId')
      .where('a.userId', '=', userA)
      .where('a.removedAt', 'is', null)
      .where('b.userId', '=', userB)
      .where('b.removedAt', 'is', null)
      .executeTakeFirst();
    return !!row;
  }

  // albums: private until published

  /**
  An album's family state: its owner, whether it is published and by whom, and the members who edit it. `ownerId`
  is null for an album that does not exist (or is deleted). `familyId` is the owner's family (null: not in one, so
  the album is not the family's and stock rules apply).
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async getAlbumFamilyState(albumId: string): Promise<
    | {
        ownerId: string;
        familyId: string | null;
        publishedAt: Date | null;
        publishedBy: string | null;
        editorIds: string[];
      }
    | undefined
  > {
    const row = await this.db
      .selectFrom('album')
      .innerJoin('album_user as owner_row', (join) =>
        join.onRef('owner_row.albumId', '=', 'album.id').on('owner_row.role', '=', sql.lit(AlbumUserRole.Owner)),
      )
      .leftJoin('family_member as owner', 'owner.userId', 'owner_row.userId')
      .leftJoin('family_album', 'family_album.albumId', 'album.id')
      .select([
        'owner_row.userId as ownerId',
        'owner.familyId',
        'family_album.publishedAt',
        'family_album.publishedBy',
        (eb) =>
          eb
            .selectFrom('album_user as editor')
            .select(sql<string[]>`coalesce(array_agg(editor."userId"), '{}')`.as('ids'))
            .whereRef('editor.albumId', '=', 'album.id')
            .where('editor.role', '=', sql.lit(AlbumUserRole.Editor))
            // a removed member's grant is kept for Restore but is not listed: nobody edits as them meanwhile
            .where((eb) =>
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('family_member as removed')
                    .select(sql.lit(1).as('one'))
                    .whereRef('removed.userId', '=', 'editor.userId')
                    .where('removed.removedAt', 'is not', null),
                ),
              ),
            )
            .as('editorIds'),
      ])
      .where('album.id', '=', albumId)
      .where('album.deletedAt', 'is', null)
      .executeTakeFirst();
    if (!row) {
      return;
    }
    return {
      ownerId: row.ownerId,
      familyId: row.familyId ?? null,
      publishedAt: row.publishedAt ?? null,
      publishedBy: row.publishedBy ?? null,
      editorIds: row.editorIds ?? [],
    };
  }

  /**
  The family state of every album the user can open (their own, the ones they edit, and every album published to
  their family), for an albums list: whether it is published, who owns it, and their own row on it (`role` is null
  for a published album they only read).
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getAlbumFamilyStates(userId: string) {
    return this.db
      .selectFrom('album')
      .innerJoin('album_user as owner_row', (join) =>
        join.onRef('owner_row.albumId', '=', 'album.id').on('owner_row.role', '=', sql.lit(AlbumUserRole.Owner)),
      )
      .leftJoin('album_user as mine', (join) =>
        join.onRef('mine.albumId', '=', 'album.id').on('mine.userId', '=', userId),
      )
      .leftJoin('family_album', 'family_album.albumId', 'album.id')
      .select([
        'album.id as albumId',
        'mine.role as role',
        'owner_row.userId as ownerId',
        'family_album.publishedAt',
        'family_album.publishedBy',
      ])
      .where('album.deletedAt', 'is', null)
      .where((eb) =>
        eb.or([
          eb('mine.userId', 'is not', null),
          eb.and([
            eb('family_album.publishedAt', 'is not', null),
            eb.exists(
              eb
                .selectFrom('family_member as owner')
                .innerJoin('family_member as me', 'me.familyId', 'owner.familyId')
                .select(sql.lit(1).as('one'))
                .whereRef('owner.userId', '=', 'owner_row.userId')
                .where('me.userId', '=', userId)
                .where('me.removedAt', 'is', null),
            ),
          ]),
        ]),
      )
      .execute();
  }

  /** Which of these members are in the family, with their roles. */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  async getMemberRoles(familyId: string, userIds: string[]): Promise<Map<string, FamilyRole>> {
    if (userIds.length === 0) {
      return new Map();
    }
    const rows = await this.db
      .selectFrom('family_member')
      .select(['userId', 'role'])
      .where('familyId', '=', familyId)
      .where('removedAt', 'is', null)
      .where('userId', '=', anyUuid(userIds))
      .execute();
    return new Map(rows.map(({ userId, role }) => [userId, role as FamilyRole]));
  }

  /**
  Publishes an album to the family: every current member can read it (the family rule, no row per member), and the
  chosen editors get an Editor row. In one transaction under the family lock. Publishing again keeps the album's
  earlier time and publisher, and sets the editors as given.
  */
  async publishAlbum(familyId: string, albumId: string, publishedBy: string, editorIds: string[]): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      await trx
        .insertInto('family_album')
        .values({ albumId, publishedAt: new Date(), publishedBy })
        .onConflict((oc) =>
          oc.column('albumId').doUpdateSet((eb) => ({
            publishedAt: eb.fn.coalesce('family_album.publishedAt', eb.ref('excluded.publishedAt')),
            publishedBy: eb.fn.coalesce('family_album.publishedBy', eb.ref('excluded.publishedBy')),
          })),
        )
        .execute();
      await this.writeAlbumEditors(trx, familyId, albumId, editorIds);
    });
  }

  /**
  Sets a published album's editors. `editors` is the new list, or a change worked out from the current editors
  under the family lock, so adding or removing one person never overwrites another change made meanwhile.
  */
  async setAlbumEditors(
    familyId: string,
    albumId: string,
    editors: string[] | ((current: string[]) => string[]),
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      const row = await trx
        .selectFrom('family_album')
        .select('publishedAt')
        .where('albumId', '=', albumId)
        .executeTakeFirst();
      if (!row?.publishedAt) {
        return false;
      }
      let editorIds = editors as string[];
      if (typeof editors === 'function') {
        const current = await trx
          .selectFrom('album_user')
          .select('userId')
          .where('albumId', '=', albumId)
          .where('role', '=', AlbumUserRole.Editor)
          .execute();
        editorIds = editors(current.map(({ userId }) => userId));
      }
      await this.writeAlbumEditors(trx, familyId, albumId, editorIds);
      return true;
    });
  }

  /**
  Takes the retained Editor grant of a removed member off a published album (their row is deleted, as for every
  editor taken off). The removed member is not listed as an editor, but their grant is kept for Restore until
  the owner revokes it here. Returns false when the album is not published; nothing changes for anyone else.
  */
  async revokeRemovedEditor(familyId: string, albumId: string, userId: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      const row = await trx
        .selectFrom('family_album')
        .select('publishedAt')
        .where('albumId', '=', albumId)
        .executeTakeFirst();
      if (!row?.publishedAt) {
        return false;
      }
      await trx
        .deleteFrom('album_user')
        .where('albumId', '=', albumId)
        .where('userId', '=', userId)
        .where('role', '=', AlbumUserRole.Editor)
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom('family_member')
              .select(sql.lit(1).as('one'))
              .where('family_member.familyId', '=', familyId)
              .where('family_member.userId', '=', userId)
              .where('family_member.removedAt', 'is not', null),
          ),
        )
        .execute();
      return true;
    });
  }

  /**
  Makes `editorIds` the album's editors: admins and members who are current members get (or keep) an Editor row,
  every other current member's row is deleted (they still read the album through the family rule). The owner's row
  and the rows of removed members (kept for Restore) are never touched.
  */
  private async writeAlbumEditors(trx: Kysely<DB>, familyId: string, albumId: string, editorIds: string[]) {
    await sql`
      with added as (
        insert into "album_user" ("albumId", "userId", "role")
        select ${albumId}::uuid, m."userId", ${AlbumUserRole.Editor}::album_user_role_enum
        from "family_member" m
        where m."familyId" = ${familyId} and m."removedAt" is null and m."role" != ${FamilyRole.Viewer}
          and m."userId" = any(${editorIds}::uuid[])
          and not exists (
            select 1 from "album_user" o
            where o."albumId" = ${albumId} and o."userId" = m."userId" and o."role" = ${AlbumUserRole.Owner}
          )
        on conflict ("albumId", "userId") do update set "role" = excluded."role"
        where "album_user"."role" != ${AlbumUserRole.Owner}
      )
      delete from "album_user" au
      using "family_member" m
      where au."albumId" = ${albumId} and au."role" != ${AlbumUserRole.Owner}
        and m."userId" = au."userId" and m."familyId" = ${familyId} and m."removedAt" is null
        and not (au."userId" = any(${editorIds}::uuid[]) and m."role" != ${FamilyRole.Viewer})
    `.execute(trx);
  }

  /**
  Makes an album private again (owner 2026-12-09: "only you will be able to see this album"): everyone but the
  owner leaves it, including anyone it was shared with before it was published or by an old server, and it is no
  longer published, so it leaves the feed. Photos others added stay.
  */
  async unpublishAlbum(familyId: string, albumId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      await trx
        .updateTable('family_album')
        .set({ publishedAt: null, publishedBy: null })
        .where('albumId', '=', albumId)
        .execute();
      await trx
        .deleteFrom('album_user')
        .where('albumId', '=', albumId)
        .where('role', '!=', AlbumUserRole.Owner)
        .execute();
    });
  }

  /** Records who added photos to an album (an add by someone else of a photo already there changes nothing). */
  async recordAlbumAssets(albumId: string, assetIds: string[], addedBy: string): Promise<void> {
    if (assetIds.length === 0) {
      return;
    }
    await sql`
      insert into "family_album_asset" ("albumId", "assetId", "addedBy")
      select ${albumId}::uuid, a."id", ${addedBy}::uuid
      from unnest(${assetIds}::uuid[]) as a("id")
      where exists (select 1 from "album_asset" aa where aa."albumId" = ${albumId} and aa."assetId" = a."id")
      on conflict ("albumId", "assetId") do nothing
    `.execute(this.db);
  }

  /** The photos of an album that this user added (and that are still in it). */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, [DummyValue.UUID]] })
  async getAlbumAssetsAddedBy(albumId: string, userId: string, assetIds?: string[]): Promise<Set<string>> {
    if (assetIds && assetIds.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .selectFrom('family_album_asset')
      .select('assetId')
      .where('albumId', '=', albumId)
      .where('addedBy', '=', userId)
      .$if(!!assetIds, (qb) => qb.where('assetId', '=', anyUuid(assetIds!)))
      .execute();
    return new Set(rows.map(({ assetId }) => assetId));
  }

  /**
  The users among `userIds` who are not in the family `ownerId` belongs to. Empty when the owner is in no
  family (stock albums can be shared with any account).
  */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  async getUsersOutsideFamilyOf(ownerId: string, userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) {
      return [];
    }

    const owner = await this.getMembership(ownerId);
    if (!owner) {
      return [];
    }
    const members = await this.db
      .selectFrom('family_member')
      .select('userId')
      .where('familyId', '=', owner.familyId)
      .where('removedAt', 'is', null)
      .where('userId', '=', anyUuid(userIds))
      .execute();
    const inside = new Set(members.map(({ userId }) => userId));
    return userIds.filter((id) => !inside.has(id));
  }

  /** True when the album is shared with (or owned by) an account outside the family. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async albumHasUsersOutsideFamily(albumId: string, familyId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('album_user')
      .select('album_user.userId')
      .where('album_user.albumId', '=', albumId)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('family_member')
              .select(sql`1`.as('one'))
              .whereRef('family_member.userId', '=', 'album_user.userId')
              .where('family_member.familyId', '=', familyId),
          ),
        ),
      )
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }

  /** The users among `userIds` who are Viewers in the same family as `ownerId` (their album roles are capped). */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  async getViewersInOwnerFamily(ownerId: string, userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('family_member as owner')
      .innerJoin('family_member as member', 'member.familyId', 'owner.familyId')
      .select('member.userId')
      .where('owner.userId', '=', ownerId)
      .where('member.role', '=', FamilyRole.Viewer)
      .where('member.removedAt', 'is', null)
      .where('member.userId', '=', anyUuid(userIds))
      .execute();
    return new Set(rows.map(({ userId }) => userId));
  }

  /**
  Motion files that readers can't read (see `motionFileReadable`: trashed, Locked, or a Hidden video with no readable
  still), with their uploader: their ids stay with the uploader.
  */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  async getUnreadableMotionFiles(assetIds: string[]): Promise<Map<string, string>> {
    if (assetIds.length === 0) {
      return new Map();
    }

    const rows = await this.db
      .selectFrom('asset')
      .select(['asset.id', 'asset.ownerId'])
      .where('asset.id', '=', anyUuid(assetIds))
      .where(sql<boolean>`not ${motionFileReadable('asset')}`)
      .execute();
    return new Map(rows.map(({ id, ownerId }) => [id, ownerId]));
  }

  /** Stack primaries readers can't read (trashed, Hidden or Locked), with their uploader. */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  async getUnreadableStackPrimaries(assetIds: string[]): Promise<Map<string, string>> {
    if (assetIds.length === 0) {
      return new Map();
    }

    const rows = await this.db
      .selectFrom('asset')
      .select(['asset.id', 'asset.ownerId'])
      .where('asset.id', '=', anyUuid(assetIds))
      .where((eb) =>
        eb.or([
          eb('asset.deletedAt', 'is not', null),
          eb('asset.visibility', 'in', [AssetVisibility.Locked, AssetVisibility.Hidden]),
        ]),
      )
      .execute();
    return new Map(rows.map(({ id, ownerId }) => [id, ownerId]));
  }

  /** Personal favorites: which of these photos this user has marked. */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  async getFavoriteAssetIds(userId: string, assetIds: string[]): Promise<Set<string>> {
    if (assetIds.length === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('family_asset_favorite')
      .select('assetId')
      .where('userId', '=', userId)
      .where('assetId', '=', anyUuid(assetIds))
      .execute();
    return new Set(rows.map(({ assetId }) => assetId));
  }

  /**
  Marks or unmarks photos as this user's favorites. Marking twice is harmless. A photo whose favorite really
  changed is touched, so sync (which sends each person their own favorite) sends it again: a favorite lives
  in its own table and would otherwise leave the photo's change record where it was.
  */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID], true] })
  async setFavorites(userId: string, assetIds: string[], isFavorite: boolean, db: Kysely<DB> = this.db): Promise<void> {
    if (assetIds.length === 0) {
      return;
    }

    const changed = isFavorite
      ? await db
          .insertInto('family_asset_favorite')
          .values(assetIds.map((assetId) => ({ userId, assetId })))
          .onConflict((oc) => oc.doNothing())
          .returning('assetId')
          .execute()
      : await db
          .deleteFrom('family_asset_favorite')
          .where('userId', '=', userId)
          .where('assetId', '=', anyUuid(assetIds))
          .returning('assetId')
          .execute();

    if (changed.length > 0) {
      // the asset's update trigger moves updatedAt and updateId; the values themselves are not changed
      await db
        .updateTable('asset')
        .set({ updatedAt: sql`now()` })
        .where('id', '=', anyUuid(changed.map(({ assetId }) => assetId)))
        .execute();
    }
  }

  /**
  Photos owned by a member of `familyId` that the family shares: in the timeline or archive, not trashed.
  A member's Locked and hidden photos are theirs alone, whoever asks for them by id.
  */
  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.UUID]] })
  async getFamilyAssetIds(familyId: string, assetIds: string[]): Promise<Set<string>> {
    if (assetIds.length === 0) {
      return new Set();
    }

    const rows = await this.db
      .selectFrom('asset')
      .innerJoin('family_member', 'family_member.userId', 'asset.ownerId')
      .select('asset.id')
      .where('family_member.familyId', '=', familyId)
      .where('asset.id', '=', anyUuid(assetIds))
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)])
      .execute();
    return new Set(rows.map(({ id }) => id));
  }

  async addHistory(entry: Insertable<FamilyHistoryTable>): Promise<void> {
    await this.db.insertInto('family_history').values(entry).execute();
  }

  async addHistoryMany(entries: Insertable<FamilyHistoryTable>[]): Promise<void> {
    if (entries.length > 0) {
      await this.db.insertInto('family_history').values(entries).execute();
    }
  }

  /** The editable fields of these photos as they are now, for the history's "before" values. */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  getAssetSnapshots(assetIds: string[]) {
    return this.db
      .selectFrom('asset')
      .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
      .select([
        'asset.id',
        'asset.isFavorite',
        'asset.visibility',
        'asset.duplicateId',
        'asset.livePhotoVideoId',
        'asset_exif.description',
        'asset_exif.dateTimeOriginal',
        'asset_exif.timeZone',
        'asset_exif.latitude',
        'asset_exif.longitude',
        'asset_exif.rating',
      ])
      .where('asset.id', '=', anyUuid(assetIds))
      .execute();
  }

  /**
  The family-wide feed. Entries about a photo the family no longer shares (trashed, Locked, hidden, or its
  owner left) are left out: they carry its description, date and place. So are entries that only name one: a
  deleted comment keeps its text and photo id, a new cover keeps its photo id.
  */
  @GenerateSql({ params: [DummyValue.UUID, { take: 50, skip: 0 }] })
  getHistory(familyId: string, { take, skip }: { take: number; skip: number }) {
    // the photo an entry is about or names: the entity itself, a comment's photo, a cover's photo
    const photo = sql<string | null>`coalesce(
      case when "family_history"."entityType" = 'asset' then "family_history"."entityId" end,
      ("family_history"."before"->>'assetId')::uuid,
      ("family_history"."after"->>'cover')::uuid
    )`;
    return this.db
      .selectFrom('family_history')
      .selectAll()
      .where('familyId', '=', familyId)
      .where((eb) =>
        eb.or([
          eb(photo, 'is', null),
          eb.exists(
            eb
              .selectFrom('asset')
              .innerJoin('family_member', 'family_member.userId', 'asset.ownerId')
              .select(sql`1`.as('one'))
              .where(sql`"asset"."id"`, '=', photo)
              .where('family_member.familyId', '=', familyId)
              .where('asset.deletedAt', 'is', null)
              .where('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)]),
          ),
        ]),
      )
      .orderBy('createdAt', 'desc')
      .limit(take)
      .offset(skip)
      .execute();
  }

  /** The owner of a photo the family shares (none when it isn't one: trashed, Locked, hidden, or owned outside the family). */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getSharedAssetOwner(familyId: string, assetId: string) {
    return this.db
      .selectFrom('asset')
      .innerJoin('family_member', 'family_member.userId', 'asset.ownerId')
      .select('asset.ownerId')
      .where('family_member.familyId', '=', familyId)
      .where('asset.id', '=', assetId)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)])
      .executeTakeFirst();
  }

  /** The recorded edits (and reverts) of one photo, newest first, with the name of who made them. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getAssetHistory(familyId: string, assetId: string) {
    return this.db
      .selectFrom('family_history')
      .leftJoin('user', 'user.id', 'family_history.userId')
      .select([
        'family_history.id',
        'family_history.userId',
        'family_history.action',
        'family_history.before',
        'family_history.after',
        'family_history.createdAt',
        'user.name as userName',
      ])
      .where('family_history.familyId', '=', familyId)
      .where('family_history.entityType', '=', 'asset')
      .where('family_history.entityId', '=', assetId)
      .where('family_history.action', 'in', [FamilyHistoryAction.AssetUpdate, FamilyHistoryAction.AssetRevert])
      .orderBy('family_history.createdAt', 'desc')
      .orderBy('family_history.id', 'desc')
      .execute();
  }

  /** One recorded edit of a photo (to change back). */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.UUID] })
  getAssetHistoryEntry(familyId: string, assetId: string, id: string) {
    return this.db
      .selectFrom('family_history')
      .select(['id', 'action', 'before', 'after'])
      .where('familyId', '=', familyId)
      .where('entityType', '=', 'asset')
      .where('entityId', '=', assetId)
      .where('id', '=', id)
      .where('action', 'in', [FamilyHistoryAction.AssetUpdate, FamilyHistoryAction.AssetRevert])
      .executeTakeFirst();
  }

  // invites

  /**
  Creates an invite and records it in one transaction under the family lock, which removals also take: an admin
  who was removed (or demoted) a moment ago cannot leave an invite behind. Returns nothing then.
  */
  async createInviteChecked(invite: Insertable<FamilyInviteTable>, history: Record<string, unknown>) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, invite.familyId);
      const actor = invite.createdById
        ? await this.getActiveMember(trx, invite.familyId, invite.createdById)
        : undefined;
      if (actor?.role !== FamilyRole.Admin) {
        return;
      }
      const created = await trx.insertInto('family_invite').values(invite).returningAll().executeTakeFirstOrThrow();
      await trx
        .insertInto('family_history')
        .values({
          familyId: invite.familyId,
          userId: invite.createdById,
          action: FamilyHistoryAction.InviteCreate,
          entityType: 'invite',
          entityId: created.id,
          before: null,
          after: { ...history, expiresAt: created.expiresAt },
        })
        .execute();
      return created;
    });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getInvites(familyId: string) {
    return this.db
      .selectFrom('family_invite')
      .leftJoin('family_person', 'family_person.personGroupId', 'family_invite.personId')
      .selectAll('family_invite')
      .select('family_person.name as personName')
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('family_invite_use')
            .innerJoin('user', 'user.id', 'family_invite_use.userId')
            .select(['user.id as userId', 'user.name', 'family_invite_use.usedAt'])
            .whereRef('family_invite_use.inviteId', '=', 'family_invite.id')
            .orderBy('family_invite_use.usedAt', 'asc'),
        ).as('usedBy'),
      )
      .where('family_invite.familyId', '=', familyId)
      .orderBy('family_invite.createdAt', 'desc')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.BUFFER] })
  getInviteByTokenHash(tokenHash: Buffer) {
    return this.db
      .selectFrom('family_invite')
      .innerJoin('family', 'family.id', 'family_invite.familyId')
      .leftJoin('family_person', 'family_person.personGroupId', 'family_invite.personId')
      .selectAll('family_invite')
      .select(['family.name as familyName', 'family.clusterGroupId', 'family_person.name as personName'])
      .where('family_invite.tokenHash', '=', tokenHash)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  revokeInvite(id: string, familyId: string) {
    return this.db
      .updateTable('family_invite')
      .set({ revokedAt: new Date() })
      .where('id', '=', id)
      .where('familyId', '=', familyId)
      .where('revokedAt', 'is', null)
      .returningAll()
      .executeTakeFirst();
  }

  /** Takes one use of a still-valid invite, atomically. Returns nothing if the link can't be used. */
  @GenerateSql({ params: [DummyValue.UUID] })
  consumeInvite(id: string) {
    return this.db
      .updateTable('family_invite')
      .set((eb) => ({ uses: eb('uses', '+', 1) }))
      .where('id', '=', id)
      .where('revokedAt', 'is', null)
      .where('expiresAt', '>', new Date())
      .where((eb) => eb.or([eb('maxUses', 'is', null), eb('uses', '<', eb.ref('maxUses'))]))
      .returningAll()
      .executeTakeFirst();
  }

  /** Gives back a use taken by `consumeInvite` when the sign-up it was taken for failed. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async releaseInvite(id: string): Promise<void> {
    await this.db
      .updateTable('family_invite')
      .set((eb) => ({ uses: eb.fn('greatest', [eb('uses', '-', 1), eb.val(0)]) }))
      .where('id', '=', id)
      .execute();
  }

  /** Drops the copy of an invite link kept on its approved requests. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async clearRequestTokens(inviteId: string): Promise<void> {
    await this.db
      .updateTable('family_invite_request')
      .set({ inviteToken: null })
      .where('inviteId', '=', inviteId)
      .execute();
  }

  /** Records who joined through an invite; once a link is used up, its copy on a request is cleared. */
  async addInviteUse(inviteId: string, userId: string): Promise<void> {
    await this.db.insertInto('family_invite_use').values({ inviteId, userId }).execute();
    await this.db
      .updateTable('family_invite_request')
      .set({ inviteToken: null })
      .where('inviteId', '=', inviteId)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('family_invite')
            .select('family_invite.id')
            .whereRef('family_invite.id', '=', 'family_invite_request.inviteId')
            .where('family_invite.maxUses', 'is not', null)
            .whereRef('family_invite.uses', '>=', 'family_invite.maxUses'),
        ),
      )
      .execute();
  }

  // invite requests

  /**
  Creates an invite request and records it, under the family lock removals take: a member removed a moment ago
  (or turned into a Viewer) cannot leave a pending request behind. Returns nothing then.
  */
  async createInviteRequestChecked(request: Insertable<FamilyInviteRequestTable>) {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, request.familyId);
      const requester = await this.getActiveMember(trx, request.familyId, request.requestedById);
      if (!requester || requester.role === FamilyRole.Viewer) {
        return;
      }
      const created = await trx
        .insertInto('family_invite_request')
        .values(request)
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('family_history')
        .values({
          familyId: request.familyId,
          userId: request.requestedById,
          action: FamilyHistoryAction.InviteRequestCreate,
          entityType: 'invite-request',
          entityId: created.id,
          before: null,
          after: { name: created.name, personId: created.personId },
        })
        .execute();
      return created;
    });
  }

  @GenerateSql({ params: [DummyValue.UUID, { requestedById: DummyValue.UUID }] })
  getInviteRequests(familyId: string, options: { requestedById?: string } = {}) {
    return this.db
      .selectFrom('family_invite_request')
      .innerJoin('user', 'user.id', 'family_invite_request.requestedById')
      .leftJoin('family_person', 'family_person.personGroupId', 'family_invite_request.personId')
      .selectAll('family_invite_request')
      .select(['user.name as requestedByName', 'family_person.name as personName'])
      .where('family_invite_request.familyId', '=', familyId)
      .$if(!!options.requestedById, (qb) =>
        qb.where('family_invite_request.requestedById', '=', options.requestedById!),
      )
      .orderBy('family_invite_request.createdAt', 'desc')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getInviteRequest(id: string, familyId: string) {
    return this.db
      .selectFrom('family_invite_request')
      .selectAll()
      .where('id', '=', id)
      .where('familyId', '=', familyId)
      .executeTakeFirst();
  }

  /** Decides a pending request; returns nothing if it was already decided. */
  decideInviteRequest(
    id: string,
    decision: { status: FamilyInviteRequestStatus; decidedById: string; inviteId?: string; inviteToken?: string },
  ) {
    return this.db
      .updateTable('family_invite_request')
      .set({
        status: decision.status,
        decidedById: decision.decidedById,
        decidedAt: new Date(),
        inviteId: decision.inviteId ?? null,
        inviteToken: decision.inviteToken ?? null,
      })
      .where('id', '=', id)
      .where('status', '=', FamilyInviteRequestStatus.Pending)
      .returningAll()
      .executeTakeFirst();
  }

  /**
  Approves a pending request and creates its invite in one transaction, with the request locked: two
  admins approving at once cannot both leave an invite behind, the loser gets nothing and no invite.
  Returns nothing when the request is no longer pending.
  */
  async approveInviteRequest(
    id: string,
    familyId: string,
    invite: Insertable<FamilyInviteTable>,
    token: string,
    decidedById: string,
  ) {
    return this.db.transaction().execute(async (trx) => {
      // the family lock removals take: a removal of the approving admin or the requester finishes first, and
      // then there is nothing pending to approve (or no admin to approve it)
      await this.lockFamily(trx, familyId);
      const approver = await this.getActiveMember(trx, familyId, decidedById);
      if (approver?.role !== FamilyRole.Admin) {
        return;
      }
      const pending = await trx
        .selectFrom('family_invite_request')
        .innerJoin('family_member', (join) =>
          join
            .onRef('family_member.userId', '=', 'family_invite_request.requestedById')
            .onRef('family_member.familyId', '=', 'family_invite_request.familyId'),
        )
        .select('family_invite_request.id')
        .where('family_invite_request.id', '=', id)
        .where('family_invite_request.familyId', '=', familyId)
        .where('family_invite_request.status', '=', FamilyInviteRequestStatus.Pending)
        .where('family_member.removedAt', 'is', null)
        .forUpdate('family_invite_request')
        .executeTakeFirst();
      if (!pending) {
        return;
      }
      const created = await trx.insertInto('family_invite').values(invite).returningAll().executeTakeFirstOrThrow();
      const request = await trx
        .updateTable('family_invite_request')
        .set({
          status: FamilyInviteRequestStatus.Approved,
          decidedById,
          decidedAt: new Date(),
          inviteId: created.id,
          inviteToken: token,
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('family_history')
        .values([
          {
            familyId,
            userId: decidedById,
            action: FamilyHistoryAction.InviteCreate,
            entityType: 'invite',
            entityId: created.id,
            before: null,
            after: {
              role: created.role,
              maxUses: created.maxUses,
              expiresAt: created.expiresAt,
              label: created.label,
              personId: created.personId,
            },
          },
          {
            familyId,
            userId: decidedById,
            action: FamilyHistoryAction.InviteRequestApprove,
            entityType: 'invite-request',
            entityId: id,
            before: { status: FamilyInviteRequestStatus.Pending },
            after: { status: FamilyInviteRequestStatus.Approved, inviteId: created.id },
          },
        ])
        .execute();
      return { invite: created, request };
    });
  }

  // people

  @GenerateSql({ params: [DummyValue.UUID] })
  getFamilyPeople(familyId: string, db: Kysely<DB> = this.db) {
    return (
      db
        .selectFrom('family_person')
        .selectAll('family_person')
        .select((eb) =>
          eb
            .selectFrom('asset_face')
            // only faces on photos the family can see, as the person's photos and covers are: not trashed, not
            // Locked or hidden, and owned by a member (a trashed photo used to keep counting)
            .innerJoin('asset', 'asset.id', 'asset_face.assetId')
            .innerJoin('family_member', (join) =>
              join
                .onRef('family_member.userId', '=', 'asset.ownerId')
                .onRef('family_member.familyId', '=', 'family_person.familyId'),
            )
            .select((eb) => eb.fn.countAll<number>().as('count'))
            .whereRef('asset_face.personGroupId', '=', 'family_person.personGroupId')
            .where('asset_face.deletedAt', 'is', null)
            .where('asset_face.isVisible', '=', true)
            .where('asset.deletedAt', 'is', null)
            .where('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)])
            .as('faceCount'),
        )
        // a pet when its faces were all found by pet recognition: one stray pet box assigned to a person
        // by hand doesn't turn them into a pet
        .select((eb) =>
          eb
            .and([
              eb.exists(
                eb
                  .selectFrom('asset_face')
                  .whereRef('asset_face.personGroupId', '=', 'family_person.personGroupId')
                  .where('asset_face.sourceType', '=', sql.lit(SourceType.Pet))
                  .where('asset_face.deletedAt', 'is', null),
              ),
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('asset_face')
                    .whereRef('asset_face.personGroupId', '=', 'family_person.personGroupId')
                    .where('asset_face.sourceType', '!=', sql.lit(SourceType.Pet))
                    .where('asset_face.deletedAt', 'is', null),
                ),
              ),
            ])
            .as('hasPetFaces'),
        )
        .where('family_person.familyId', '=', familyId)
        .orderBy('family_person.name', 'asc')
        .execute()
    );
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getFamilyPerson(familyId: string, personGroupId: string) {
    return this.db
      .selectFrom('family_person')
      .selectAll()
      .where('familyId', '=', familyId)
      .where('personGroupId', '=', personGroupId)
      .executeTakeFirst();
  }

  /**
  Links an account to a family person, but only while nobody is linked to them, so a link made in the
  meantime is never overwritten. Returns nothing when the person is gone or already linked.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.UUID] })
  linkUnlinkedFamilyPerson(familyId: string, personGroupId: string, userId: string) {
    return this.db
      .updateTable('family_person')
      .set({ linkedUserId: userId, updatedById: userId })
      .where('familyId', '=', familyId)
      .where('personGroupId', '=', personGroupId)
      .where('linkedUserId', 'is', null)
      .returningAll()
      .executeTakeFirst();
  }

  updateFamilyPerson(personGroupId: string, values: Updateable<FamilyPersonTable>) {
    return this.db
      .updateTable('family_person')
      .set(values)
      .where('personGroupId', '=', personGroupId)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** A person with no photos yet (an ancestor): a person group of their own in the family's cluster group. */
  async createFamilyPerson(
    family: { id: string; clusterGroupId: string },
    values: Omit<Insertable<FamilyPersonTable>, 'personGroupId' | 'familyId'>,
  ) {
    return this.db.transaction().execute(async (trx) => {
      const group = await trx
        .insertInto('person_group')
        .values({ clusterGroupId: family.clusterGroupId })
        .returning('id')
        .executeTakeFirstOrThrow();
      return trx
        .insertInto('family_person')
        .values({ ...values, personGroupId: group.id, familyId: family.id })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
  }

  /** Inserts the new person (when there is one) and the relations; `NEW` in a relation stands for the new person's id. */
  private async insertRelationsIn(
    trx: Kysely<DB>,
    family: { id: string; clusterGroupId: string },
    newPerson: Omit<Insertable<FamilyPersonTable>, 'personGroupId' | 'familyId'> | null,
    relations: Omit<Insertable<FamilyRelationTable>, 'familyId'>[],
    undirected: (type: string) => boolean,
  ) {
    let newId: string | null = null;
    if (newPerson) {
      const group = await trx
        .insertInto('person_group')
        .values({ clusterGroupId: family.clusterGroupId })
        .returning('id')
        .executeTakeFirstOrThrow();
      newId = group.id;
      await trx
        .insertInto('family_person')
        .values({ ...newPerson, personGroupId: newId, familyId: family.id })
        .execute();
    }
    const resolve = (id: string) => (id === 'NEW' ? newId! : id);
    const created =
      relations.length === 0
        ? []
        : await trx
            .insertInto('family_relation')
            .values(
              relations.map((relation) => {
                let a = resolve(relation.personGroupId);
                let b = resolve(relation.relatedPersonGroupId);
                if (undirected(relation.type) && a > b) {
                  [a, b] = [b, a];
                }
                return { ...relation, familyId: family.id, personGroupId: a, relatedPersonGroupId: b };
              }),
            )
            .returningAll()
            .execute();
    return { newId, relations: created };
  }

  /**
  Merges people into a target, all or nothing, in one transaction under the family's graph lock: asks `build` for
  the combined details and the relations to add (it sees the family's people and relations as they are under the
  lock, plus the ids being merged; it throws to refuse), then moves the sources' faces and stars to the target,
  lets the target take the details and relations (and a cover when it has none), frees the sources' "this is me"
  links and deletes the sources with their person groups (their old relations go with them). Returns the sources
  that were merged and the picture files that are no longer wanted.
  */
  async mergeFamilyPeople(
    familyId: string,
    targetId: string,
    sourceIds: string[],
    build: (
      people: Awaited<ReturnType<FamilyRepository['getFamilyPeople']>>,
      relations: Awaited<ReturnType<FamilyRepository['getRelations']>>,
      mergedIds: string[],
    ) => { values: Updateable<FamilyPersonTable>; relations: Omit<Insertable<FamilyRelationTable>, 'familyId'>[] },
    /** The history entry for the merge, written in the same transaction (called once the merge has been planned). */
    history?: () => Insertable<FamilyHistoryTable>,
  ): Promise<{ mergedIds: string[]; files: string[] }> {
    if (sourceIds.length === 0) {
      return { mergedIds: [], files: [] };
    }
    return this.db.transaction().execute(async (trx) => {
      await lockFamilyGraph(trx, familyId);
      // every row the merge touches is locked, in id order (as a cover repair and a delete lock theirs), before any
      // path is read: a picture job that replaces a path meanwhile either finished (we read the new one) or waits
      const locked = await trx
        .selectFrom('family_person')
        .select(['personGroupId', 'faceAssetId', 'thumbnailPath'])
        .where('familyId', '=', familyId)
        .where('personGroupId', '=', anyUuid([targetId, ...sourceIds]))
        .orderBy('personGroupId')
        .forUpdate()
        .execute();
      // the sources' faces first, in id order: moving a face locks the face and then needs its new person's
      // person_group row, so a merge that held the person_group rows and then waited on a face would deadlock with it
      const sourceGroups = locked.map((row) => row.personGroupId).filter((id) => id !== targetId);
      if (sourceGroups.length > 0) {
        await trx
          .selectFrom('asset_face')
          .select('asset_face.id')
          .where('asset_face.personGroupId', '=', anyUuid(sourceGroups))
          .orderBy('asset_face.id')
          .forUpdate()
          .execute();
      }
      // then their person_group rows, in id order (the order a cleanup uses): a star or a face being assigned takes a
      // share lock on the person_group row, so once these are ours nothing new lands on a person being merged
      if (locked.length > 0) {
        await trx
          .selectFrom('person_group')
          .select('person_group.id')
          .where('person_group.id', '=', anyUuid(locked.map((row) => row.personGroupId)))
          .orderBy('person_group.id')
          .forUpdate()
          .execute();
      }
      // in the order the caller asked for
      const sources = [...new Set(sourceIds)]
        .filter((id) => id !== targetId)
        .map((id) => locked.find((row) => row.personGroupId === id))
        .filter((row): row is NonNullable<typeof row> => !!row);
      const mergedIds = sources.map((source) => source.personGroupId);
      if (mergedIds.length === 0) {
        return { mergedIds: [], files: [] };
      }
      const target = locked.find((row) => row.personGroupId === targetId);
      if (!target) {
        throw new Error('The person to keep was not found');
      }
      const [people, relations] = await Promise.all([
        this.getFamilyPeople(familyId, trx),
        this.getRelations(familyId, trx),
      ]);
      const built = build(people, relations, mergedIds);

      // "this is me" is unique: free it on the sources before the target takes it
      await trx
        .updateTable('family_person')
        .set({ linkedUserId: null })
        .where('familyId', '=', familyId)
        .where('personGroupId', '=', anyUuid(mergedIds))
        .execute();
      // the target keeps its own cover; with none it takes the first source's, picture file and all
      const adopted = target.faceAssetId ? undefined : sources.find((source) => !!source.faceAssetId);
      const values: Updateable<FamilyPersonTable> = {
        ...built.values,
        ...(adopted && { faceAssetId: adopted.faceAssetId, thumbnailPath: adopted.thumbnailPath }),
      };
      if (Object.keys(values).length > 0) {
        await trx
          .updateTable('family_person')
          .set(values)
          .where('familyId', '=', familyId)
          .where('personGroupId', '=', targetId)
          .execute();
      }
      if (built.relations.length > 0) {
        await trx
          .insertInto('family_relation')
          .values(built.relations.map((relation) => ({ ...relation, familyId })))
          .onConflict((oc) => oc.columns(['personGroupId', 'relatedPersonGroupId', 'type']).doNothing())
          .execute();
      }
      await trx
        .updateTable('asset_face')
        .set({ personGroupId: targetId })
        .where('personGroupId', '=', anyUuid(mergedIds))
        .execute();
      // an invite link that was for a merged person is now for the person they became
      await trx
        .updateTable('family_invite')
        .set({ personId: targetId })
        .where('personId', '=', anyUuid(mergedIds))
        .execute();
      await trx
        .updateTable('family_invite_request')
        .set({ personId: targetId })
        .where('personId', '=', anyUuid(mergedIds))
        .execute();
      await trx
        .deleteFrom('family_person')
        .where('familyId', '=', familyId)
        .where('personGroupId', '=', anyUuid(mergedIds))
        .execute();
      await trx.deleteFrom('person_group').where('id', '=', anyUuid(mergedIds)).execute();
      if (history) {
        await trx.insertInto('family_history').values(history()).execute();
      }
      const files = sources
        .filter((source) => source.thumbnailPath && source !== adopted)
        .map((source) => source.thumbnailPath);
      return { mergedIds, files };
    });
  }

  /** The upgrade's fold report rows not yet written to the server log; marks them written. */
  async takeUnloggedFoldReport() {
    return this.db
      .updateTable('family_person_fold_report')
      .set({ loggedAt: new Date() })
      .where('loggedAt', 'is', null)
      .returning(['action', 'keptPersonGroupId', 'otherPersonGroupId', 'name', 'birthDate', 'facesMoved', 'detail'])
      .execute();
  }

  // relations

  @GenerateSql({ params: [DummyValue.UUID] })
  getRelations(familyId: string, db: Kysely<DB> = this.db) {
    return db.selectFrom('family_relation').selectAll().where('familyId', '=', familyId).execute();
  }

  /**
  Writes relations (and the new person they belong to, if any) in one transaction, after `plan` has
  checked them against the family's people and relations as read under the graph lock. `plan` throws to
  refuse; it returns what to write.
  */
  async addRelationsLocked(
    family: { id: string; clusterGroupId: string },
    plan: (
      people: Awaited<ReturnType<FamilyRepository['getFamilyPeople']>>,
      relations: Awaited<ReturnType<FamilyRepository['getRelations']>>,
    ) => {
      newPerson: Omit<Insertable<FamilyPersonTable>, 'personGroupId' | 'familyId'> | null;
      relations: Omit<Insertable<FamilyRelationTable>, 'familyId'>[];
      /** Relations stored once with the smaller id first (spouse, sibling, friend). */
      undirected: (type: string) => boolean;
    },
  ) {
    return this.db.transaction().execute(async (trx) => {
      await lockFamilyGraph(trx, family.id);
      const [people, existing] = await Promise.all([
        this.getFamilyPeople(family.id, trx),
        this.getRelations(family.id, trx),
      ]);
      const { newPerson, relations, undirected } = plan(people, existing);
      return this.insertRelationsIn(trx, family, newPerson, relations, undirected);
    });
  }

  /**
  Updates a person after `check` has looked at the family's people and relations under the graph lock
  (a person turned into a pet must not keep relations a pet cannot have). `check` throws to refuse.
  */
  async updateFamilyPersonChecked(
    familyId: string,
    personGroupId: string,
    values: Updateable<FamilyPersonTable>,
    check: (
      people: Awaited<ReturnType<FamilyRepository['getFamilyPeople']>>,
      relations: Awaited<ReturnType<FamilyRepository['getRelations']>>,
    ) => void,
  ) {
    return this.db.transaction().execute(async (trx) => {
      await lockFamilyGraph(trx, familyId);
      const [people, relations] = await Promise.all([
        this.getFamilyPeople(familyId, trx),
        this.getRelations(familyId, trx),
      ]);
      check(people, relations);
      return trx
        .updateTable('family_person')
        .set(values)
        .where('personGroupId', '=', personGroupId)
        .returningAll()
        .executeTakeFirstOrThrow();
    });
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  deleteRelation(id: string, familyId: string) {
    return this.db
      .deleteFrom('family_relation')
      .where('id', '=', id)
      .where('familyId', '=', familyId)
      .returningAll()
      .executeTakeFirst();
  }

  // photos

  /** The named or recorded people in a photo, for ages and relation words. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getAssetPeople(familyId: string, assetId: string) {
    return this.db
      .selectFrom('asset_face')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .innerJoin('family_person', 'family_person.personGroupId', 'asset_face.personGroupId')
      .select([
        'asset_face.id as faceId',
        'family_person.personGroupId',
        'family_person.name',
        'family_person.birthDate',
        'family_person.deathDate',
        'asset.localDateTime',
      ])
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', '=', true)
      .where('family_person.familyId', '=', familyId)
      .orderBy('asset_face.boundingBoxX1', 'asc')
      .execute();
  }

  // feed

  /**
  Uploads of the family's shared photos (FAMILY_VISIBILITIES) as groups, newest first: for the local
  day of `now` in `timeZone`, one group per uploader per upload session (a gap over 30 minutes starts
  a new one); for earlier days, one group per uploader per local day. A group's time is its latest
  upload. Groups are built over all matching photos, then cut at the cursor, so paging never splits one.
  */
  @GenerateSql({
    params: [DummyValue.UUID, { timeZone: 'UTC', now: DummyValue.DATE, limit: 21, before: undefined }],
  })
  async getFeedPhotoGroups(
    familyId: string,
    options: { timeZone: string; now: Date; limit: number; before?: FeedCursor },
  ): Promise<FeedPhotoGroupRow[]> {
    const { timeZone, now, limit, before } = options;
    const after = before
      ? sql`where ("createdAt", "id" collate "C") < (${before.at}::timestamptz, ${before.id}::text collate "C")`
      : sql``;
    const { rows } = await sql<FeedPhotoGroupRow>`
      with "visible" as (
        select
          a."id", a."ownerId", a."createdAt", a."type", a."duration",
          (a."createdAt" at time zone ${timeZone})::date as "day",
          (a."createdAt" at time zone ${timeZone})::date >= (${now}::timestamptz at time zone ${timeZone})::date as "today"
        from "asset" a
        inner join "family_member" m on m."userId" = a."ownerId" and m."familyId" = ${familyId}
        where a."deletedAt" is null and a."visibility" in (${sql.join(FAMILY_VISIBILITIES)})
      ),
      "marked" as (
        select v.*,
          case when "today" and "createdAt" - lag("createdAt") over w <= interval '30 minutes' then 0 else 1 end as "breaks"
        from "visible" v
        window w as (partition by "ownerId", "today" order by "createdAt", "id")
      ),
      "grouped" as (
        select "ownerId", min("createdAt") as "startedAt", max("createdAt") as "createdAt", count(*)::int as "count",
          (count(*) filter (where "type" = ${AssetType.Video}))::int as "videoCount",
          (array_agg("id" order by "createdAt" desc, "id" desc))[1:${FEED_ITEM_ASSET_CAP}] as "assetIds",
          (array_agg(case when "type" = ${AssetType.Video} then coalesce("duration", 0) end order by "createdAt" desc, "id" desc))[1:${FEED_ITEM_ASSET_CAP}] as "durations"
        from (
          select mk.*,
            case when "today" then 's' || (sum("breaks") over (partition by "ownerId", "today" order by "createdAt", "id"))::text
            else "day"::text end as "groupKey"
          from "marked" mk
        ) keyed
        group by "ownerId", "groupKey"
      ),
      "items" as (
        select
          g."ownerId"::text || '_' || (floor(extract(epoch from g."startedAt") * 1000))::bigint::text as "id",
          g."ownerId" as "userId", u."name" as "userName", g."assetIds", g."durations", g."count", g."videoCount",
          g."startedAt", g."createdAt",
          to_char(g."createdAt" at time zone 'UTC', ${FEED_TIMESTAMP}) as "cursorAt"
        from "grouped" g
        inner join "user" u on u."id" = g."ownerId"
      )
      select * from "items" ${after}
      order by "createdAt" desc, "id" collate "C" desc
      limit ${limit}
    `.execute(this.db);
    return rows;
  }

  /**
  Every photo of one photos item in the feed (getFeedPhotoGroups names at most FEED_ITEM_ASSET_CAP): the uploader's
  shared photos uploaded from the item's first upload to its last, newest first. An uploader's groups never overlap in
  time, so the range holds exactly the group's photos. The item's times reach the app at millisecond precision, so the
  uploads' times are compared at that precision.
  */
  @GenerateSql({ params: [DummyValue.UUID, { userId: DummyValue.UUID, from: DummyValue.DATE, to: DummyValue.DATE }] })
  async getFeedGroupPhotos(
    familyId: string,
    options: { userId: string; from: Date; to: Date },
  ): Promise<{ assetIds: string[]; durations: Array<number | null> }> {
    const { userId, from, to } = options;
    const rows = await this.db
      .selectFrom('asset')
      .innerJoin('family_member', (join) =>
        join.onRef('family_member.userId', '=', 'asset.ownerId').on('family_member.familyId', '=', familyId),
      )
      .select(['asset.id', 'asset.type', 'asset.duration'])
      .where('asset.ownerId', '=', userId)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', FAMILY_VISIBILITIES)
      .where(sql`date_trunc('milliseconds', "asset"."createdAt")`, '>=', from)
      .where(sql`date_trunc('milliseconds', "asset"."createdAt")`, '<=', to)
      .orderBy('asset.createdAt', 'desc')
      .orderBy('asset.id', 'desc')
      .execute();
    return {
      assetIds: rows.map((row) => row.id),
      durations: rows.map((row) => (row.type === AssetType.Video ? (row.duration ?? 0) : null)),
    };
  }

  /**
  Comments on the family's shared photos (FAMILY_VISIBILITIES) as posts, newest first: one per photo per local day
  in `timeZone` (owner 2026-12-05, P162), named by its latest comment (its id, text and writer), with how many
  comments it holds and who wrote them, latest first. Posts are built over all matching comments, then cut at the
  cursor, so paging never splits one.
  */
  @GenerateSql({ params: [DummyValue.UUID, { timeZone: 'UTC', limit: 21, before: undefined }] })
  async getFeedComments(
    familyId: string,
    options: { timeZone: string; limit: number; before?: FeedCursor },
  ): Promise<FeedCommentRow[]> {
    const { timeZone, limit, before } = options;
    const after = before
      ? sql`where ("createdAt", "id"::text collate "C") < (${before.at}::timestamptz, ${before.id}::text collate "C")`
      : sql``;
    const { rows } = await sql<FeedCommentRow>`
      with "visible" as (
        select c."id", c."userId", u."name" as "userName", c."assetId", c."text", c."createdAt",
          (c."createdAt" at time zone ${timeZone})::date as "day"
        from "family_comment" c
        inner join "asset" a on a."id" = c."assetId"
        inner join "family_member" m on m."userId" = a."ownerId" and m."familyId" = ${familyId}
        left join "user" u on u."id" = c."userId"
        where c."familyId" = ${familyId} and a."deletedAt" is null and a."visibility" in (${sql.join(FAMILY_VISIBILITIES)})
      ),
      "grouped" as (
        select "assetId", "day", min("createdAt") as "startedAt", count(*)::int as "commentCount",
          (array_agg("id" order by "createdAt" desc, "id"::text collate "C" desc))[1] as "latestId"
        from "visible"
        group by "assetId", "day"
      ),
      "items" as (
        select l."id", l."userId", l."userName", l."assetId", l."text", l."createdAt", g."startedAt", g."commentCount",
          (
            select json_agg(json_build_object('userId', w."userId", 'userName', w."userName") order by w."last" desc)
            from (
              select v."userId", max(v."userName") as "userName", max(v."createdAt") as "last"
              from "visible" v
              where v."assetId" = g."assetId" and v."day" = g."day"
              group by v."userId"
            ) w
          ) as "commenters",
          to_char(l."createdAt" at time zone 'UTC', ${FEED_TIMESTAMP}) as "cursorAt"
        from "grouped" g
        inner join "visible" l on l."id" = g."latestId"
      )
      select * from "items" ${after}
      order by "createdAt" desc, "id"::text collate "C" desc
      limit ${limit}
    `.execute(this.db);
    return rows;
  }

  /**
  Albums published to the family, newest publish first (the same key as the other feed sources). An album with
  no photo the family can see is left out. Making an album private, deleting it, or its publisher leaving the
  family removes it. The cover is the album's own thumbnail while that is still visible, else its newest photo.
  */
  @GenerateSql({ params: [DummyValue.UUID, { limit: 21, before: undefined }] })
  async getFeedAlbums(familyId: string, options: { limit: number; before?: FeedCursor }): Promise<FeedAlbumRow[]> {
    const { limit, before } = options;
    const after = before
      ? sql`where ("createdAt", "id"::text collate "C") < (${before.at}::timestamptz, ${before.id}::text collate "C")`
      : sql``;
    const { rows } = await sql<FeedAlbumRow>`
      with "items" as (
        select a."id", fa."publishedBy" as "userId", u."name" as "userName", a."albumName",
          c."coverAssetId", c."count", fa."publishedAt" as "createdAt",
          to_char(fa."publishedAt" at time zone 'UTC', ${FEED_TIMESTAMP}) as "cursorAt"
        from "family_album" fa
        inner join "album" a on a."id" = fa."albumId" and a."deletedAt" is null
        inner join "family_member" m on m."userId" = fa."publishedBy" and m."familyId" = ${familyId}
        inner join "user" u on u."id" = fa."publishedBy"
        cross join lateral (
          select count(*)::int as "count",
            coalesce(
              (array_agg(v."id") filter (where v."id" = a."albumThumbnailAssetId"))[1],
              (array_agg(v."id" order by v."createdAt" desc, v."id" desc))[1]
            ) as "coverAssetId"
          from "album_asset" aa
          inner join "asset" v on v."id" = aa."assetId"
          where aa."albumId" = a."id" and v."deletedAt" is null and v."visibility" in (${sql.join(FAMILY_VISIBILITIES)})
        ) c
        where fa."publishedAt" is not null and c."count" > 0
      )
      select * from "items" ${after}
      order by "createdAt" desc, "id"::text collate "C" desc
      limit ${limit}
    `.execute(this.db);
    return rows;
  }

  // comments

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getComments(familyId: string, assetId: string) {
    return this.db
      .selectFrom('family_comment')
      .leftJoin('user', 'user.id', 'family_comment.userId')
      .selectAll('family_comment')
      .select('user.name as userName')
      .where('family_comment.familyId', '=', familyId)
      .where('family_comment.assetId', '=', assetId)
      .orderBy('family_comment.createdAt', 'asc')
      .execute();
  }

  createComment(comment: Insertable<FamilyCommentTable>) {
    return this.db.insertInto('family_comment').values(comment).returningAll().executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getComment(id: string, familyId: string) {
    return this.db
      .selectFrom('family_comment')
      .selectAll()
      .where('id', '=', id)
      .where('familyId', '=', familyId)
      .executeTakeFirst();
  }

  async deleteComment(id: string): Promise<void> {
    await this.db.deleteFrom('family_comment').where('id', '=', id).execute();
  }

  // likes

  /** A photo's likes, for counting and for whether you liked it; never sent on (likes are anonymous). */
  @GenerateSql({ params: [DummyValue.UUID] })
  getLikes(assetId: string) {
    return this.db
      .selectFrom('family_asset_like')
      .select('family_asset_like.userId')
      .where('family_asset_like.assetId', '=', assetId)
      .execute();
  }

  async addLike(userId: string, assetId: string): Promise<void> {
    await this.db
      .insertInto('family_asset_like')
      .values({ userId, assetId })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  async removeLike(userId: string, assetId: string): Promise<void> {
    await this.db.deleteFrom('family_asset_like').where('userId', '=', userId).where('assetId', '=', assetId).execute();
  }

  /** Counts for checking a migration: everything the family should now share. */
  @GenerateSql({ params: [DummyValue.UUID] })
  async getReport(familyId: string): Promise<FamilyReport> {
    const { rows } = await sql<FamilyReport>`
      select
        f."id" as "familyId",
        f."name" as "familyName",
        (select count(*)::int from "family_member" m where m."familyId" = f."id" and m."removedAt" is null) as "members",
        (select count(*)::int from "asset" a join "family_member" m on m."userId" = a."ownerId"
          where m."familyId" = f."id" and a."deletedAt" is null) as "assets",
        (select count(*)::int from "family_person" fp where fp."familyId" = f."id") as "people",
        (select count(*)::int from "family_person" fp where fp."familyId" = f."id" and fp."name" != '') as "namedPeople",
        (select count(*)::int from "family_person" fp where fp."familyId" = f."id" and fp."birthDate" is not null)
          as "peopleWithBirthDate",
        (select count(*)::int from "asset_face" af join "asset" a on a."id" = af."assetId"
          join "family_member" m on m."userId" = a."ownerId"
          where m."familyId" = f."id" and af."deletedAt" is null) as "faces",
        (select count(*)::int from "asset_face" af join "asset" a on a."id" = af."assetId"
          join "family_member" m on m."userId" = a."ownerId"
          where m."familyId" = f."id" and af."deletedAt" is null and af."personGroupId" is not null) as "facesWithPerson"
      from "family" f where f."id" = ${familyId}
    `.execute(this.db);
    return rows[0];
  }

  /**
  Forgets the cover (and its cached picture) of every person whose cover face is no longer on a photo the family
  shares: the photo was locked, trashed or deleted, or the face was removed or moved. Without this the picture stays
  on disk and in the record, and is served to members even when there is no other face to replace it. Returns the
  picture files that are no longer wanted.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async clearPrivateCovers(familyId: string, personGroupId?: string): Promise<string[]> {
    const { rows } = await sql<{ thumbnailPath: string }>`
      with stale as (
        select p."personGroupId", p."thumbnailPath"
        from "family_person" p
        where p."familyId" = ${familyId}
          and (p."faceAssetId" is not null or p."thumbnailPath" != '')
          ${personGroupId ? sql`and p."personGroupId" = ${personGroupId}` : sql``}
          and not ${shareableFace(familyId, sql.ref('p.faceAssetId'), sql.ref('p.personGroupId'))}
        -- lock the row first: after waiting for a picture job's write, the path read (and so reported for deletion)
        -- is the one that is cleared, not the one before the write
        order by p."personGroupId"
        for update of p
      ), cleared as (
        update "family_person" set "faceAssetId" = null, "thumbnailPath" = ''
        from stale
        where "family_person"."personGroupId" = stale."personGroupId"
        returning 1
      )
      select "thumbnailPath" from stale where "thumbnailPath" != ''
    `.execute(this.db);
    return rows.map(({ thumbnailPath }) => thumbnailPath);
  }

  /**
  People who have no picture anyone may see: no cover face on a shareable photo (a merge kept a photo-less
  duplicate, a cover's photo was locked or trashed, its face was moved to someone else), or a cover whose picture
  was never cut. Each comes with the face to use: their cover when it is still shareable, else the largest
  shareable face.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getPeopleWithoutCover(familyId: string, personGroupId?: string) {
    return this.db
      .selectFrom('family_person')
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom('asset_face')
            .innerJoin('asset', 'asset.id', 'asset_face.assetId')
            .innerJoin('family_member', (join) =>
              join.onRef('family_member.userId', '=', 'asset.ownerId').on('family_member.familyId', '=', familyId),
            )
            .select('asset_face.id as faceId')
            .whereRef('asset_face.personGroupId', '=', 'family_person.personGroupId')
            .where('asset_face.deletedAt', 'is', null)
            .where('asset_face.isVisible', '=', true)
            .where('asset.deletedAt', 'is', null)
            .where(
              'asset.visibility',
              'in',
              FAMILY_VISIBILITIES.map((visibility) => sql.lit(visibility)),
            )
            // a pet's cover is a pet's face, a person's is a person's: the family's one kind rule
            .where(
              sql<boolean>`("asset_face"."sourceType"::text = 'pet') = ${isPetGroup(sql.ref('family_person.personGroupId'))}`,
            )
            .orderBy(
              sql`("asset_face"."boundingBoxX2" - "asset_face"."boundingBoxX1") * ("asset_face"."boundingBoxY2" - "asset_face"."boundingBoxY1")`,
              'desc',
            )
            .orderBy('asset_face.id')
            .limit(1)
            .as('cover'),
        (join) => join.onTrue(),
      )
      .select([
        'family_person.personGroupId',
        'family_person.name',
        'family_person.faceAssetId',
        'family_person.thumbnailPath',
        'cover.faceId',
      ])
      .where('family_person.familyId', '=', familyId)
      .$if(!!personGroupId, (qb) => qb.where('family_person.personGroupId', '=', personGroupId!))
      .where((eb) => eb.or([eb('family_person.faceAssetId', 'is', null), eb('family_person.thumbnailPath', '=', '')]))
      .execute();
  }

  /** The person's clearest shareable face in a photo, if they're in it and the family may see it. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.UUID] })
  getShareableFaceInAsset(familyId: string, personGroupId: string, assetId: string) {
    return this.db
      .selectFrom('asset_face')
      .select('asset_face.id')
      .where('asset_face.personGroupId', '=', personGroupId)
      .where('asset_face.assetId', '=', assetId)
      .where(() => shareableFace(familyId, sql.ref('asset_face.id'), sql.ref('asset_face.personGroupId')))
      .orderBy(
        sql`("asset_face"."boundingBoxX2" - "asset_face"."boundingBoxX1") * ("asset_face"."boundingBoxY2" - "asset_face"."boundingBoxY1")`,
        'desc',
      )
      .orderBy('asset_face.id')
      .limit(1)
      .executeTakeFirst();
  }

  /** Which of these picture files a family person still points to. */
  async getReferencedPicturePaths(paths: string[]): Promise<Set<string>> {
    if (paths.length === 0) {
      return new Set();
    }
    const found = new Set<string>();
    for (let index = 0; index < paths.length; index += 5000) {
      const rows = await this.db
        .selectFrom('family_person')
        .select('family_person.thumbnailPath')
        .where('family_person.thumbnailPath', 'in', paths.slice(index, index + 5000))
        .execute();
      for (const { thumbnailPath } of rows) {
        found.add(thumbnailPath);
      }
    }
    return found;
  }

  /**
  Sets the person's cover face. A picture belongs to the face it was cut from, so a new face clears the stored
  picture in the same statement (the thumbnail job cuts the new one, and nothing is served in between). Returns the
  picture file that was retired, which the caller deletes ('' when there was none or the face did not change).
  With `onlyIfEmpty` the cover is set only while the person still has none, so a repair never replaces a face a
  member picked after the repair looked.
  */
  setPersonCover(personGroupId: string, faceId: string, { onlyIfEmpty = false } = {}): Promise<string> {
    return this.db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('family_person')
        .select(['family_person.faceAssetId', 'family_person.thumbnailPath'])
        .where('family_person.personGroupId', '=', personGroupId)
        .forUpdate()
        .executeTakeFirst();
      if (!current || current.faceAssetId === faceId || (onlyIfEmpty && current.faceAssetId)) {
        return '';
      }
      await trx
        .updateTable('family_person')
        .set({ faceAssetId: faceId, thumbnailPath: '' })
        .where('family_person.personGroupId', '=', personGroupId)
        .execute();
      return current.thumbnailPath;
    });
  }

  // pets (family/pets)

  /**
  Photos of the family's members that pet recognition hasn't looked at with these models yet: not
  deleted or hidden, with a preview to look at. Oldest first, a batch at a time.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING, 10] })
  getAssetsForPetScan(familyId: string, modelVersion: string, limit: number, exclude: string[] = []) {
    return (
      this.db
        .selectFrom('asset')
        .innerJoin('family_member', (join) =>
          join.onRef('family_member.userId', '=', 'asset.ownerId').on('family_member.familyId', '=', familyId),
        )
        // the same preview face detection uses (an edited one first), so boxes and thumbnails line up
        .innerJoinLateral(
          (eb) =>
            eb
              .selectFrom('asset_file')
              .select('asset_file.path')
              .whereRef('asset_file.assetId', '=', 'asset.id')
              .where('asset_file.type', '=', sql.lit(AssetFileType.Preview))
              .orderBy('asset_file.isEdited', 'desc')
              .limit(1)
              .as('preview'),
          (join) => join.onTrue(),
        )
        .select(['asset.id', 'asset.ownerId', 'preview.path as previewPath'])
        .where('asset.deletedAt', 'is', null)
        // never a member's Locked folder (private) or the hidden half of a live photo
        .where('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)])
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('family_pet_scan')
                .whereRef('family_pet_scan.assetId', '=', 'asset.id')
                .where('family_pet_scan.modelVersion', '=', modelVersion),
            ),
          ),
        )
        // photos this pass already failed on are left for the next pass; they are not marked as scanned
        .$if(exclude.length > 0, (qb) => qb.where('asset.id', 'not in', exclude))
        .orderBy('asset.createdAt', 'asc')
        .limit(limit)
        .execute()
    );
  }

  /**
  Removes pet faces from photos the family may no longer see (moved to a Locked folder, hidden or
  deleted): pets only come from the family's shared photos. Returns how many went.
  */
  async removePetFacesOnPrivatePhotos() {
    const removed = await this.db
      .deleteFrom('asset_face')
      .where('asset_face.sourceType', '=', sql.lit(SourceType.Pet))
      .where('asset_face.assetId', 'in', (eb) =>
        eb
          .selectFrom('asset')
          .select('asset.id')
          .where((eb) =>
            eb.or([
              eb('asset.deletedAt', 'is not', null),
              eb('asset.visibility', 'not in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)]),
            ]),
          ),
      )
      .executeTakeFirst();
    return Number(removed.numDeletedRows);
  }

  /** One photo, if it belongs to a member of the family, with its preview and current pet faces. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getAssetForPetScan(familyId: string, assetId: string) {
    return (
      this.db
        .selectFrom('asset')
        .innerJoin('family_member', (join) =>
          join.onRef('family_member.userId', '=', 'asset.ownerId').on('family_member.familyId', '=', familyId),
        )
        // the same preview face detection uses (an edited one first), so boxes and thumbnails line up
        .innerJoinLateral(
          (eb) =>
            eb
              .selectFrom('asset_file')
              .select('asset_file.path')
              .whereRef('asset_file.assetId', '=', 'asset.id')
              .where('asset_file.type', '=', sql.lit(AssetFileType.Preview))
              .orderBy('asset_file.isEdited', 'desc')
              .limit(1)
              .as('preview'),
          (join) => join.onTrue(),
        )
        .select(['asset.id', 'asset.ownerId', 'preview.path as previewPath'])
        .where('asset.id', '=', assetId)
        .where('asset.deletedAt', 'is', null)
        // never a member's Locked folder (private) or the hidden half of a live photo
        .where('asset.visibility', 'in', [sql.lit(AssetVisibility.Timeline), sql.lit(AssetVisibility.Archive)])
        .executeTakeFirst()
    );
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getPetFaces(assetId: string) {
    return this.db
      .selectFrom('asset_face')
      .select([
        'asset_face.id',
        'asset_face.personGroupId',
        'asset_face.boundingBoxX1',
        'asset_face.boundingBoxY1',
        'asset_face.boundingBoxX2',
        'asset_face.boundingBoxY2',
        'asset_face.imageWidth',
        'asset_face.imageHeight',
      ])
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.sourceType', '=', sql.lit(SourceType.Pet))
      .execute();
  }

  /** A rescanned pet keeps its face (and its pet); only the identity numbers are replaced. */
  replaceFaceEmbedding(faceId: string, embedding: string) {
    return this.db
      .insertInto('face_search')
      .values({ faceId, embedding })
      .onConflict((oc) => oc.column('faceId').doUpdateSet({ embedding }))
      .execute();
  }

  markPetScanned(assetId: string, modelVersion: string) {
    return this.db
      .insertInto('family_pet_scan')
      .values({ assetId, modelVersion, scannedAt: new Date() })
      .onConflict((oc) => oc.column('assetId').doUpdateSet({ modelVersion, scannedAt: new Date() }))
      .execute();
  }

  /** A pet face with what grouping needs: its embedding, owner, cluster group and the photo's date. */
  @GenerateSql({ params: [DummyValue.UUID] })
  getPetFaceForGrouping(faceId: string) {
    return this.db
      .selectFrom('asset_face')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .innerJoin('user', 'user.id', 'asset.ownerId')
      .innerJoin('face_search', 'face_search.faceId', 'asset_face.id')
      .innerJoin('family_member', 'family_member.userId', 'asset.ownerId')
      .select([
        'asset_face.id',
        'asset_face.personGroupId',
        'asset.ownerId',
        'family_member.familyId',
        'user.clusterGroupId',
        'face_search.embedding',
      ])
      .where('asset_face.id', '=', faceId)
      .where('asset_face.sourceType', '=', sql.lit(SourceType.Pet))
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', '=', true)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
      .executeTakeFirst();
  }

  /** Pet faces in the family's photos that no pet has claimed yet. */
  @GenerateSql({ params: [DummyValue.UUID] })
  getUngroupedPetFaceIds(familyId: string) {
    return this.db
      .selectFrom('asset_face')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .innerJoin('family_member', (join) =>
        join.onRef('family_member.userId', '=', 'asset.ownerId').on('family_member.familyId', '=', familyId),
      )
      .select('asset_face.id')
      .where('asset_face.sourceType', '=', sql.lit(SourceType.Pet))
      .where('asset_face.personGroupId', 'is', null)
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', '=', true)
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', [AssetVisibility.Timeline, AssetVisibility.Archive])
      .orderBy('asset.fileCreatedAt', 'asc')
      .execute();
  }
}
