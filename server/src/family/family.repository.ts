import { Injectable } from '@nestjs/common';
import { ExpressionBuilder, Insertable, Kysely, RawBuilder, Updateable, sql } from 'kysely';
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
  UserStatus,
} from 'src/enum.js';
import { FAMILY_VISIBILITIES } from 'src/family/family-access.js';
import { FEED_ITEM_ASSET_CAP } from 'src/family/family-feed.dto.js';
import { FamilyHistoryAction, FamilyInviteRequestStatus, FamilyRole } from 'src/family/family.enum.js';
import { FamilyCommentTable } from 'src/family/schema/family-comment.table.js';
import { FamilyHistoryTable } from 'src/family/schema/family-history.table.js';
import { FamilyInviteRequestTable } from 'src/family/schema/family-invite-request.table.js';
import { FamilyInviteTable } from 'src/family/schema/family-invite.table.js';
import { FamilyPersonTable } from 'src/family/schema/family-person.table.js';
import { FamilyRelationTable } from 'src/family/schema/family-relation.table.js';
import { DB } from 'src/schema/index.js';
import { anyUuid } from 'src/utils/database.js';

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
    return this.db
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
      .orderBy('family_member.removedAt', 'desc')
      .execute();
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

  /** Users who share the family's cluster group without being members (the family's boundary is broken). */
  @GenerateSql({ params: [DummyValue.UUID] })
  getClusterOutsiders(clusterGroupId: string) {
    return this.db
      .selectFrom('user')
      .select(['user.id', 'user.email', 'user.name'])
      .where('user.clusterGroupId', '=', clusterGroupId)
      .where('user.deletedAt', 'is', null)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('family_member').whereRef('family_member.userId', '=', 'user.id'))))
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
  ): Promise<{ result: 'changed'; previous: FamilyRole } | { result: 'unchanged' | 'not-a-member' | 'last-admin' }> {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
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
      if (member.role === FamilyRole.Admin && members.filter((item) => item.role === FamilyRole.Admin).length === 1) {
        return { result: 'last-admin' as const };
      }
      await trx.updateTable('family_member').set({ role }).where('userId', '=', userId).execute();
      if (role === FamilyRole.Viewer) {
        // a Viewer only looks: editing the family's albums ends with the role change, not at a later reconcile
        await sql`
          update "album_user" au set "role" = ${AlbumUserRole.Viewer}
          from "album_user" owner_row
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
  Removes a member in one transaction, with the family row locked (the last admin cannot go, even with two
  removals at once). Removing locks the person's sign-in; it undoes none of the family's sharing, because their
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
    | { result: 'last-admin' }
    | { result: 'server-admin' }
  > {
    return this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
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
      if (member.role === FamilyRole.Admin && members.filter((item) => item.role === FamilyRole.Admin).length === 1) {
        return { result: 'last-admin' as const };
      }
      // a server admin cannot be removed; checked on the locked user row, so a promotion in flight cannot slip past
      const target = await trx
        .selectFrom('user')
        .select('isAdmin')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (target?.isAdmin) {
        return { result: 'server-admin' as const };
      }

      await trx
        .updateTable('family_member')
        .set({ removedAt: new Date(), removedById: actorId })
        .where('userId', '=', userId)
        .execute();

      // sign-in is locked at every check; sessions and API keys also go now, so nothing stays signed in
      const sessions = await trx.deleteFrom('session').where('userId', '=', userId).returning('id').execute();
      await trx.deleteFrom('api_key').where('userId', '=', userId).execute();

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
      // anything that raced the removal (a session made as it happened) must not come back with them
      await trx.deleteFrom('session').where('userId', '=', userId).execute();
      await trx.deleteFrom('api_key').where('userId', '=', userId).execute();
      // their own person rows catch up with what the family changed while they were away (names, birth dates and
      // hidden flags are skipped for removed members)
      await sql`
        update "person" set "isHidden" = fp."isHidden"
        from "family_person" fp
        where "person"."ownerId" = ${userId}
          and "person"."personGroupId" = fp."personGroupId"
          and fp."familyId" = ${familyId}
          and "person"."isHidden" is distinct from fp."isHidden"
      `.execute(trx);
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
      await trx.updateTable('album').set({ deletedAt: new Date() }).where(this.isAlbumOwnedBy(userId)).execute();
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

  /** Albums the user owns (the album's Owner row is theirs). */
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

  /**
  Partner rows in both directions between every pair of members, all shown in the timeline. This is
  what makes stock timeline, search, map, people lists and the mobile sync (with backfill) include
  every member's photos. Each row the family creates (or switches into the timeline) is recorded in
  `family_partner_grant` with what was there before, so removing a member can put it back. Rows the
  users already shared themselves (in the timeline) are left unrecorded and never touched.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async ensurePartnerMesh(familyId: string): Promise<void> {
    // under the family lock, so a removal in flight cannot be followed by grants from the older member list
    await this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      await this.writePartnerMesh(trx, familyId);
    });
  }

  private async writePartnerMesh(db: Kysely<DB>, familyId: string): Promise<void> {
    await sql`
      with desired as (
        select a."userId" as "sharedById", b."userId" as "sharedWithId"
        from "family_member" a
        -- a removed member's photos stay shared (they are the owner side), but nothing is shared with them
        join "family_member" b on b."familyId" = a."familyId" and b."userId" != a."userId" and b."removedAt" is null
        where a."familyId" = ${familyId}
      ),
      before as (
        select d."sharedById", d."sharedWithId", p."inTimeline" as "prev", p."sharedById" is not null as "existed"
        from desired d
        left join "partner" p on p."sharedById" = d."sharedById" and p."sharedWithId" = d."sharedWithId"
      ),
      grants as (
        insert into "family_partner_grant" ("sharedById", "sharedWithId", "previousInTimeline")
        select "sharedById", "sharedWithId", case when "existed" then "prev" end
        from before
        where not "existed" or not "prev"
        on conflict ("sharedById", "sharedWithId") do nothing
      )
      insert into "partner" ("sharedById", "sharedWithId", "inTimeline")
      select "sharedById", "sharedWithId", true from desired
      on conflict ("sharedById", "sharedWithId") do update set "inTimeline" = true
      where "partner"."inTimeline" = false
    `.execute(db);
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

  /**
  Every member is an album user on every PUBLISHED album owned by another member (see `family_album`):
  a Viewer, which is how a new member joins an album; the owner picks who edits (`setAlbumEditors`). Private
  albums get nothing. Existing rows keep their role, except that a family Viewer is always cut back to
  Viewer; owner rows are never touched. Every row the family creates or changes is recorded in
  `family_album_grant` with the role it replaced (none for a new row).
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async ensureAlbumUsers(familyId: string, options: { albumId?: string } = {}) {
    // under the family lock, so a removal in flight cannot be followed by grants from the older member list
    await this.db.transaction().execute(async (trx) => {
      await this.lockFamily(trx, familyId);
      await this.writeAlbumUsers(trx, familyId, options);
    });
  }

  private async writeAlbumUsers(db: Kysely<DB>, familyId: string, options: { albumId?: string }) {
    const { albumId } = options;
    await sql`
      with desired as (
        select album."id" as "albumId", m."userId", m."role" = ${FamilyRole.Viewer} as "isViewer"
        from "album"
        join "family_album" fa on fa."albumId" = album."id" and fa."publishedAt" is not null
        join "album_user" owner_row on owner_row."albumId" = album."id" and owner_row."role" = ${AlbumUserRole.Owner}
        join "family_member" owner on owner."userId" = owner_row."userId" and owner."familyId" = ${familyId}
        -- albums of a removed owner stay published (owner side), but nobody removed is added to an album
        join "family_member" m on m."familyId" = ${familyId} and m."userId" != owner_row."userId" and m."removedAt" is null
        where album."deletedAt" is null
        ${albumId ? sql`and album."id" = ${albumId}` : sql``}
      ),
      before as (
        select d."albumId", d."userId", d."isViewer", au."role" as "prev", au."userId" is not null as "existed"
        from desired d
        left join "album_user" au on au."albumId" = d."albumId" and au."userId" = d."userId"
      ),
      grants as (
        insert into "family_album_grant" ("albumId", "userId", "previousRole")
        select "albumId", "userId", case when "existed" then "prev"::text end
        from before
        -- a new row, or a Viewer's role cut back
        where not "existed" or ("isViewer" and "prev" != ${AlbumUserRole.Viewer} and "prev" != ${AlbumUserRole.Owner})
        on conflict ("albumId", "userId") do nothing
      ),
      added as (
        insert into "album_user" ("albumId", "userId", "role")
        select "albumId", "userId", ${AlbumUserRole.Viewer}::album_user_role_enum from desired
        on conflict ("albumId", "userId") do nothing
      )
      -- viewers are viewers in albums, whatever an owner or an earlier role gave them
      update "album_user" au set "role" = ${AlbumUserRole.Viewer}
      from "desired" d
      where d."isViewer" and au."albumId" = d."albumId" and au."userId" = d."userId"
        and au."role" != ${AlbumUserRole.Viewer} and au."role" != ${AlbumUserRole.Owner}
    `.execute(db);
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
  The family state of every album the user is on (their own and shared ones), for an albums list: whether it is
  published, whether they own it, and their role on it.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getAlbumFamilyStates(userId: string) {
    return this.db
      .selectFrom('album_user')
      .innerJoin('album', (join) => join.onRef('album.id', '=', 'album_user.albumId').on('album.deletedAt', 'is', null))
      .innerJoin('album_user as owner_row', (join) =>
        join.onRef('owner_row.albumId', '=', 'album.id').on('owner_row.role', '=', sql.lit(AlbumUserRole.Owner)),
      )
      .leftJoin('family_album', 'family_album.albumId', 'album.id')
      .select([
        'album.id as albumId',
        'album_user.role as role',
        'owner_row.userId as ownerId',
        'family_album.publishedAt',
        'family_album.publishedBy',
      ])
      .where('album_user.userId', '=', userId)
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
  Publishes an album to the family: everyone in the family becomes an album user, a Viewer except the chosen
  editors. In one transaction under the family lock. Publishing again keeps the album's earlier time and
  publisher, and sets the editors as given.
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
      await this.writeAlbumUsers(trx, familyId, { albumId });
      await this.writeAlbumEditors(trx, familyId, albumId, editorIds);
    });
  }

  /**
  Sets who edits a published album: exactly `editorIds` (family admins and members) are Editors, every other
  family member a Viewer. Returns false when the album is not published.
  */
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
      // a member who joined since the last write gets their row first
      await this.writeAlbumUsers(trx, familyId, { albumId });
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
  Takes the retained Editor grant of a removed member off a published album (they come back as a Viewer, as every
  editor taken off does). The removed member is not listed as an editor, but their grant is kept for Restore until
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
        .updateTable('album_user')
        .set({ role: AlbumUserRole.Viewer })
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

  private async writeAlbumEditors(trx: Kysely<DB>, familyId: string, albumId: string, editorIds: string[]) {
    await sql`
      with target as (
        select au."userId", au."role" as "prev",
          (case when au."userId" = any(${editorIds}::uuid[]) and m."role" != ${FamilyRole.Viewer}
            then ${AlbumUserRole.Editor} else ${AlbumUserRole.Viewer} end)::album_user_role_enum as "role"
        from "album_user" au
        join "family_member" m on m."userId" = au."userId" and m."familyId" = ${familyId} and m."removedAt" is null
        where au."albumId" = ${albumId} and au."role" != ${AlbumUserRole.Owner}
      ),
      changed as (select * from target where "prev" != "role"),
      grants as (
        insert into "family_album_grant" ("albumId", "userId", "previousRole")
        select ${albumId}, "userId", "prev"::text from changed
        on conflict ("albumId", "userId") do nothing
      )
      update "album_user" au set "role" = c."role"
      from changed c
      where au."albumId" = ${albumId} and au."userId" = c."userId"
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
      await trx.deleteFrom('family_album_grant').where('albumId', '=', albumId).execute();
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

  /** The owner of the photo a person copy's cover face is cut from (none when it has no cover face). */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getCoverSource(ownerId: string, personGroupId: string) {
    return this.db
      .selectFrom('person')
      .innerJoin('asset_face', 'asset_face.id', 'person.faceAssetId')
      .innerJoin('asset', 'asset.id', 'asset_face.assetId')
      .select(['asset.id as assetId', 'asset.ownerId'])
      .where('person.ownerId', '=', ownerId)
      .where('person.personGroupId', '=', personGroupId)
      .executeTakeFirst();
  }

  /**
  Takes back all sharing the family wrote, whoever is a member: the explicit way to stop the family
  from managing partner and album sharing (e.g. before running stock Immich again).
  */
  async releaseManagedSharing(): Promise<{ partners: number; albumUsers: number }> {
    return this.db.transaction().execute(async (trx) => {
      const partners = await sql<{ count: string }>`
        with restored as (
          update "partner" p set "inTimeline" = false
          from "family_partner_grant" g
          where g."previousInTimeline" = false and p."sharedById" = g."sharedById" and p."sharedWithId" = g."sharedWithId"
        ),
        removed as (
          delete from "partner" p
          using "family_partner_grant" g
          where g."previousInTimeline" is null and p."sharedById" = g."sharedById" and p."sharedWithId" = g."sharedWithId"
        ),
        cleared as (delete from "family_partner_grant" returning 1)
        select count(*)::text as count from cleared
      `.execute(trx);
      const albumUsers = await sql<{ count: string }>`
        with restored as (
          update "album_user" au set "role" = g."previousRole"::album_user_role_enum
          from "family_album_grant" g
          where g."previousRole" is not null and au."albumId" = g."albumId" and au."userId" = g."userId"
            and au."role" != ${AlbumUserRole.Owner}
        ),
        removed as (
          delete from "album_user" au
          using "family_album_grant" g
          where g."previousRole" is null and au."albumId" = g."albumId" and au."userId" = g."userId"
            and au."role" != ${AlbumUserRole.Owner}
        ),
        -- published albums go back to private: with the family's sharing taken back, nobody else is on them
        unpublished as (update "family_album" set "publishedAt" = null, "publishedBy" = null where "publishedAt" is not null),
        cleared as (delete from "family_album_grant" returning 1)
        select count(*)::text as count from cleared
      `.execute(trx);
      return { partners: Number(partners.rows[0].count), albumUsers: Number(albumUsers.rows[0].count) };
    });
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
  async setFavorites(userId: string, assetIds: string[], isFavorite: boolean): Promise<void> {
    if (assetIds.length === 0) {
      return;
    }

    const changed = isFavorite
      ? await this.db
          .insertInto('family_asset_favorite')
          .values(assetIds.map((assetId) => ({ userId, assetId })))
          .onConflict((oc) => oc.doNothing())
          .returning('assetId')
          .execute()
      : await this.db
          .deleteFrom('family_asset_favorite')
          .where('userId', '=', userId)
          .where('assetId', '=', anyUuid(assetIds))
          .returning('assetId')
          .execute();

    if (changed.length > 0) {
      // the asset's update trigger moves updatedAt and updateId; the values themselves are not changed
      await this.db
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

  /** The family whose cluster group this is, if any. */
  @GenerateSql({ params: [DummyValue.UUID] })
  getFamilyByClusterGroup(clusterGroupId: string) {
    return this.db.selectFrom('family').selectAll().where('clusterGroupId', '=', clusterGroupId).executeTakeFirst();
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
  owner left) are left out: they carry its description, date and place.
  */
  @GenerateSql({ params: [DummyValue.UUID, { take: 50, skip: 0 }] })
  getHistory(familyId: string, { take, skip }: { take: number; skip: number }) {
    return this.db
      .selectFrom('family_history')
      .selectAll()
      .where('familyId', '=', familyId)
      .where((eb) =>
        eb.or([
          eb('entityType', '!=', 'asset'),
          eb('entityId', 'is', null),
          eb.exists(
            eb
              .selectFrom('asset')
              .innerJoin('family_member', 'family_member.userId', 'asset.ownerId')
              .select(sql`1`.as('one'))
              .whereRef('asset.id', '=', 'family_history.entityId')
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

  /**
  Creates the family's shared record for every person group in the family's cluster group that has
  none yet, taking the name and birth date from the members' own copies (never a non-member's: a group
  that only a non-member has a copy of is not imported): a named copy first, a family
  admin's first, one with a birth date first.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async seedFamilyPeople(familyId: string): Promise<void> {
    await sql`
      insert into "family_person" ("personGroupId", "familyId", "name", "birthDate")
      select distinct on (p."personGroupId") p."personGroupId", f."id", p."name", to_char(p."birthDate", 'YYYY-MM-DD')
      from "person" p
      join "person_group" pg on pg."id" = p."personGroupId"
      join "family" f on f."clusterGroupId" = pg."clusterGroupId" and f."id" = ${familyId}
      join "family_member" m on m."userId" = p."ownerId" and m."familyId" = f."id"
      where not exists (select 1 from "family_person" fp where fp."personGroupId" = p."personGroupId")
      order by p."personGroupId", p."name" = '', m."role" = 'admin' desc, p."birthDate" is null
      on conflict ("personGroupId") do nothing
    `.execute(this.db);
  }

  /**
  Copies the family's names and birth dates into every member's own person rows, creating the rows
  members don't have yet. Stock screens, name search and the mobile sync read those rows.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async mirrorFamilyPeople(familyId: string, personGroupId?: string): Promise<void> {
    await sql`
      insert into "person" ("ownerId", "personGroupId", "name", "birthDate", "isHidden")
      -- only an exact birth date goes to the stock records (they have no idea of "just the year");
      -- a new row starts hidden when the family hid the person, so a later joiner doesn't see them in People.
      -- Existing rows keep their own isHidden: it's only synced when the family changes it (mirrorHidden)
      select m."userId", fp."personGroupId", fp."name",
        case when length(fp."birthDate") = 10 then fp."birthDate"::date end,
        fp."isHidden"
      from "family_person" fp
      join "family_member" m on m."familyId" = fp."familyId" and m."removedAt" is null
      where fp."familyId" = ${familyId}
      ${personGroupId ? sql`and fp."personGroupId" = ${personGroupId}` : sql``}
      on conflict ("ownerId", "personGroupId") do update
        set "name" = excluded."name", "birthDate" = excluded."birthDate"
        where "person"."name" is distinct from excluded."name"
          or "person"."birthDate" is distinct from excluded."birthDate"
    `.execute(this.db);
  }

  /**
  Hides (or shows) a person on every member's own People lists, the website's included.

  This overwrites every member's own flag, personal hides included: the family's flag is the one that
  counts for a family person. So showing someone again shows them for everyone, even a member who had
  hidden them for themselves before the family did. Telling the two apart would need the family hide
  tracked per member; not worth a column for a rare case.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, true] })
  async mirrorHidden(familyId: string, personGroupId: string, isHidden: boolean): Promise<void> {
    await sql`
      update "person" set "isHidden" = ${isHidden}
      where "personGroupId" = ${personGroupId}
        and "ownerId" in (select "userId" from "family_member" where "familyId" = ${familyId} and "removedAt" is null)
    `.execute(this.db);
  }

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
        // when anyone's copy last changed (its picture is rewritten by the thumbnail job): apps use it
        // to know a cached picture is out of date
        .select((eb) =>
          eb
            .selectFrom('person')
            .select((eb) => eb.fn.max('person.updatedAt').as('pictureAt'))
            .whereRef('person.personGroupId', '=', 'family_person.personGroupId')
            .as('pictureAt'),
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
  Finishes a family-wide merge, once the stock merge has run. In one transaction: finds the sources whose
  copies are all gone (merged into the target), asks `build` for the combined details and the relations to
  add (it sees the family's people and relations under the graph lock, plus those source ids), then lets the
  target take the details and relations, frees the "this is me" links of those sources and drops their
  family records, so the stock cleanup can delete their empty person groups (and the relations they had).
  A source whose copies did not all merge is left exactly as it was. `build` returns undefined to change
  nothing. Returns the sources that were folded in.
  */
  async completeFamilyMerge(
    familyId: string,
    targetId: string,
    sourceIds: string[],
    build: (
      people: Awaited<ReturnType<FamilyRepository['getFamilyPeople']>>,
      relations: Awaited<ReturnType<FamilyRepository['getRelations']>>,
      mergedIds: string[],
    ) =>
      | { values: Updateable<FamilyPersonTable>; relations: Omit<Insertable<FamilyRelationTable>, 'familyId'>[] }
      | undefined,
  ): Promise<string[]> {
    if (sourceIds.length === 0) {
      return [];
    }
    return this.db.transaction().execute(async (trx) => {
      await this.lockGraph(trx, familyId);
      const merged = (
        await trx
          .selectFrom('family_person')
          .select('personGroupId')
          .where('familyId', '=', familyId)
          .where('personGroupId', '=', anyUuid(sourceIds))
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom('person')
                  .whereRef('person.personGroupId', '=', 'family_person.personGroupId')
                  .select('person.ownerId'),
              ),
            ),
          )
          .execute()
      ).map((row) => row.personGroupId);
      if (merged.length === 0) {
        return [];
      }
      const [people, relations] = await Promise.all([
        this.getFamilyPeople(familyId, trx),
        this.getRelations(familyId, trx),
      ]);
      const built = build(people, relations, merged);
      if (!built) {
        return [];
      }
      // "this is me" is unique: free it on the sources before the target takes it
      await trx
        .updateTable('family_person')
        .set({ linkedUserId: null })
        .where('familyId', '=', familyId)
        .where('personGroupId', '=', anyUuid(merged))
        .execute();
      if (Object.keys(built.values).length > 0) {
        await trx
          .updateTable('family_person')
          .set(built.values)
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
        .deleteFrom('family_person')
        .where('familyId', '=', familyId)
        .where('personGroupId', '=', anyUuid(merged))
        .execute();
      return merged;
    });
  }

  /**
  A face thumbnail for a family person from any member's copy. Members' copies made by the mirroring
  have no face crop of their own, so the stock lookup (the viewer's own copy, or one shared with
  them) finds nothing for people whose faces are in someone else's photos.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async getFamilyThumbnailPath(familyId: string, personGroupId: string): Promise<string | undefined> {
    const row = await this.db
      .selectFrom('person')
      .innerJoin('family_member', 'family_member.userId', 'person.ownerId')
      .innerJoin('family_person', 'family_person.personGroupId', 'person.personGroupId')
      .select('person.thumbnailPath')
      .where('family_member.familyId', '=', familyId)
      .where('family_person.familyId', '=', familyId)
      .where('person.personGroupId', '=', personGroupId)
      .where('person.thumbnailPath', '!=', '')
      // a crop is the family's to see only while the face it was cut from is on a photo the family shares
      .where(() => this.shareableFace(familyId, sql.ref('person.faceAssetId'), sql.ref('person.personGroupId')))
      .limit(1)
      .executeTakeFirst();
    return row?.thumbnailPath;
  }

  // relations

  @GenerateSql({ params: [DummyValue.UUID] })
  getRelations(familyId: string, db: Kysely<DB> = this.db) {
    return db.selectFrom('family_relation').selectAll().where('familyId', '=', familyId).execute();
  }

  /**
  Takes the family's graph lock for the rest of the transaction. Everything that changes who is related
  to whom (new relations, merges, a person becoming a pet) validates and writes under this lock, so two
  requests cannot each check a graph the other is about to change (a third parent, a cycle).
  */
  private async lockGraph(trx: Kysely<DB>, familyId: string) {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`family-graph:${familyId}`}, 0))`.execute(trx);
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
      await this.lockGraph(trx, family.id);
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
      await this.lockGraph(trx, familyId);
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
  A face the whole family may see as someone's picture: still there and not cut off by an edit, still
  theirs, on a photo in a family member's timeline or archive (never Locked, Hidden or in the trash).
  `face` and `group` are SQL references to the face id and the person group it must belong to.
  */
  private shareableFace(familyId: string, face: RawBuilder<unknown>, group: RawBuilder<unknown>) {
    return sql<boolean>`exists (
      select 1 from "asset_face" sf
      join "asset" sa on sa."id" = sf."assetId"
      join "family_member" sm on sm."userId" = sa."ownerId" and sm."familyId" = ${familyId}
      where sf."id" = ${face} and sf."personGroupId" = ${group}
        and sf."deletedAt" is null and sf."isVisible" is true
        and sa."deletedAt" is null and sa."visibility" in ('timeline', 'archive')
    )`;
  }

  /**
  Forgets the cover (and its cached crop) of every family person's record whose cover face is no longer on a
  photo the family shares: the photo was locked, trashed or deleted, or the face was removed or moved. Without
  this the crop stays on disk and in the record, and is served to members even when there is no other face to
  replace it. Returns the crop files that are no longer wanted.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async clearPrivateCovers(familyId: string, personGroupId?: string): Promise<string[]> {
    const { rows } = await sql<{ thumbnailPath: string }>`
      with stale as (
        select p."ownerId", p."personGroupId", p."thumbnailPath"
        from "person" p
        join "family_member" pm on pm."userId" = p."ownerId" and pm."familyId" = ${familyId}
        join "family_person" fp on fp."personGroupId" = p."personGroupId" and fp."familyId" = ${familyId}
        where (p."faceAssetId" is not null or p."thumbnailPath" != '')
          ${personGroupId ? sql`and p."personGroupId" = ${personGroupId}` : sql``}
          and not ${this.shareableFace(familyId, sql.ref('p.faceAssetId'), sql.ref('p.personGroupId'))}
      ), cleared as (
        update "person" set "faceAssetId" = null, "thumbnailPath" = ''
        from stale
        where "person"."ownerId" = stale."ownerId" and "person"."personGroupId" = stale."personGroupId"
        returning 1
      )
      select "thumbnailPath" from stale where "thumbnailPath" != ''
    `.execute(this.db);
    return rows.map(({ thumbnailPath }) => thumbnailPath);
  }

  /**
  Members' records of people who have no picture anyone may see: nobody's cover is a shareable face
  (a merge kept a photo-less duplicate, a cover's photo was locked or trashed, its face was moved to
  someone else, or its owner left the family). Each comes with the face to use: the largest shareable one.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getPeopleWithoutCover(familyId: string, personGroupId?: string) {
    return (
      this.db
        .selectFrom('person')
        .innerJoin('family_person', 'family_person.personGroupId', 'person.personGroupId')
        .innerJoinLateral(
          (eb) =>
            eb
              .selectFrom('asset_face')
              .innerJoin('asset', 'asset.id', 'asset_face.assetId')
              .innerJoin('family_member', (join) =>
                join.onRef('family_member.userId', '=', 'asset.ownerId').on('family_member.familyId', '=', familyId),
              )
              .select('asset_face.id as faceId')
              .whereRef('asset_face.personGroupId', '=', 'person.personGroupId')
              .where('asset_face.deletedAt', 'is', null)
              .where('asset_face.isVisible', '=', true)
              .where('asset.deletedAt', 'is', null)
              .where(
                'asset.visibility',
                'in',
                FAMILY_VISIBILITIES.map((visibility) => sql.lit(visibility)),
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
        .select(['person.ownerId', 'person.personGroupId', 'cover.faceId'])
        .where('family_person.familyId', '=', familyId)
        .$if(!!personGroupId, (qb) => qb.where('person.personGroupId', '=', personGroupId!))
        // members' copies without a cover borrow anyone's picture (by design): only a group where no
        // copy has a shareable cover needs one
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('person as covered')
                .whereRef('covered.personGroupId', '=', 'person.personGroupId')
                .where('covered.faceAssetId', 'is not', null)
                .where(() =>
                  this.shareableFace(familyId, sql.ref('covered.faceAssetId'), sql.ref('covered.personGroupId')),
                ),
            ),
          ),
        )
        .execute()
    );
  }

  /** The person's clearest shareable face in a photo, if they're in it and the family may see it. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.UUID] })
  getShareableFaceInAsset(familyId: string, personGroupId: string, assetId: string) {
    return this.db
      .selectFrom('asset_face')
      .select('asset_face.id')
      .where('asset_face.personGroupId', '=', personGroupId)
      .where('asset_face.assetId', '=', assetId)
      .where(() => this.shareableFace(familyId, sql.ref('asset_face.id'), sql.ref('asset_face.personGroupId')))
      .orderBy(
        sql`("asset_face"."boundingBoxX2" - "asset_face"."boundingBoxX1") * ("asset_face"."boundingBoxY2" - "asset_face"."boundingBoxY1")`,
        'desc',
      )
      .orderBy('asset_face.id')
      .limit(1)
      .executeTakeFirst();
  }

  /** Every member's copy of a person gets the same cover face; returns whose copies changed. */
  setGroupCover(personGroupId: string, faceId: string) {
    return this.db
      .updateTable('person')
      .set({ faceAssetId: faceId })
      .where('person.personGroupId', '=', personGroupId)
      .returning('person.ownerId')
      .execute();
  }

  setPersonCover(ownerId: string, personGroupId: string, faceId: string) {
    return this.db
      .updateTable('person')
      .set({ faceAssetId: faceId })
      .where('person.ownerId', '=', ownerId)
      .where('person.personGroupId', '=', personGroupId)
      .execute();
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
      .select([
        'asset_face.id',
        'asset_face.personGroupId',
        'asset.ownerId',
        'user.clusterGroupId',
        'face_search.embedding',
      ])
      .where('asset_face.id', '=', faceId)
      .where('asset_face.sourceType', '=', sql.lit(SourceType.Pet))
      .where('asset_face.deletedAt', 'is', null)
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
      .where('asset.deletedAt', 'is', null)
      .orderBy('asset.fileCreatedAt', 'asc')
      .execute();
  }
}
