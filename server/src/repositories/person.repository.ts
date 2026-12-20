import { Injectable } from '@nestjs/common';
import {
  expressionBuilder,
  sql,
  type ExpressionBuilder,
  type Insertable,
  type Kysely,
  type SelectQueryBuilder,
  type SqlBool,
  type Updateable,
} from 'kysely';
import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import { AssetFace } from 'src/database.js';
import { ChunkedArray, DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetFileType, SourceType, UserMetadataKey } from 'src/enum.js';
import { FAMILY_VISIBILITIES } from 'src/family/family-access.js';
import { lockFamilyGraph } from 'src/family/graph-lock.js';
import { FamilyPersonTable } from 'src/family/schema/family-person.table.js';
import { shareableFace } from 'src/family/shareable-face.js';
import { type YearMonthDay } from 'src/repositories/asset.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';
import { FaceSearchTable } from 'src/schema/tables/face-search.table.js';
import { dummy, personColumns, withFilePath } from 'src/utils/database.js';
import { isLeapDayObserved } from 'src/utils/date.js';
import { paginationHelper, type PaginationOptions } from 'src/utils/pagination.js';

export interface PersonSearchOptions {
  familyId: string;
  withHidden: boolean;
  closestFaceAssetId?: string;
  /** order by similarity to this person's face instead; takes precedence over closestFaceAssetId */
  closestPersonId?: string;
  isFavorite?: boolean;
  isHidden?: boolean;
  name?: string;
}

export interface PersonNameSearchOptions {
  withHidden?: boolean;
}

export interface PersonNameResponse {
  personGroupId: string;
  name: string;
}

export interface AssetFaceId {
  assetId: string;
  personGroupId: string;
}

export interface UpdateFacesData {
  oldPersonGroupId?: string;
  faceIds?: string[];
  newPersonGroupId: string;
}

export interface PersonStatistics {
  assets: number;
}

export interface DeleteFacesOptions {
  sourceType: SourceType;
}

export interface GetAllPeopleOptions {
  thumbnailPath?: string;
  faceAssetId?: string | null;
  isHidden?: boolean;
}

export interface GetAllFacesOptions {
  personGroupId?: string | null;
  assetId?: string;
  sourceType?: SourceType;
  recognitionSkipped?: boolean;
}

export type UnassignFacesOptions = DeleteFacesOptions;

export type GetFacesOptions = WithPersonOptions & { isVisible?: boolean };

export type WithPersonOptions = {
  /** whose stars to show: starring a person is personal, hiding is the family's */
  viewingUserId: string;
};

/** What a person is made of when created: the rest takes the column defaults. */
export type NewPerson = Pick<
  Insertable<FamilyPersonTable>,
  'name' | 'birthDate' | 'isHidden' | 'color' | 'faceAssetId' | 'updatedById' | 'kind'
>;

// computing the operand as an initplan sets the threshold first while the index can still be used
const unaccentWithThreshold = (name: string) =>
  sql<string>`(select f_unaccent(${name}) where set_config('pg_trgm.word_similarity_threshold', '0.5', true) is not null)`;

const { fn, lit, selectFrom } = expressionBuilder<DB>();
const minimumFaces = (userId: string) =>
  fn.coalesce(
    selectFrom('user_metadata')
      .select((eb) => eb.cast<number>(sql`value -> 'people' ->> 'minimumFaces'`, 'integer').as('value'))
      .where('userId', '=', userId)
      .where('key', '=', sql.lit(UserMetadataKey.Preferences)),
    lit(3),
  );

/**
The faces the family sees a person in: on a live photo in the Timeline or Archive that a member of the family
uploaded (a removed member's photos stay the family's).
*/
const familyFaces = (familyId: string) =>
  selectFrom('asset_face')
    .where('asset_face.deletedAt', 'is', null)
    .where('asset_face.isVisible', 'is', true)
    .where(
      'asset_face.assetVisibility',
      'in',
      FAMILY_VISIBILITIES.map((visibility) => sql.lit(visibility)),
    )
    .where('asset_face.assetDeletedAt', 'is', null)
    .where('asset_face.ownerId', 'in', (eb) =>
      eb.selectFrom('family_member').select('family_member.userId').where('family_member.familyId', '=', familyId),
    );

/** The people nobody needs: see `PersonRepository.getAllWithoutFaces`. */
const withoutFaces = <O>(qb: SelectQueryBuilder<DB, 'family_person', O>) =>
  qb
    .where('family_person.name', '=', '')
    .where('family_person.birthDate', 'is', null)
    .where('family_person.deathDate', 'is', null)
    .where('family_person.gender', 'is', null)
    .where('family_person.kind', 'is', null)
    .where('family_person.bio', 'is', null)
    .where('family_person.linkedUserId', 'is', null)
    // nor anything a member set: hidden, a color, or a star (deleting the person would take the star with it)
    .where('family_person.isHidden', '=', false)
    .where('family_person.color', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('family_person_favorite')
            .select(sql.lit(1).as('one'))
            .whereRef('family_person_favorite.personGroupId', '=', 'family_person.personGroupId'),
        ),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('asset_face')
            .select(sql.lit(1).as('one'))
            .whereRef('asset_face.personGroupId', '=', 'family_person.personGroupId')
            .where('asset_face.deletedAt', 'is', null)
            .where('asset_face.isVisible', 'is', true),
        ),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('family_relation')
            .select(sql.lit(1).as('one'))
            .where((eb) =>
              eb.or([
                eb('family_relation.personGroupId', '=', eb.ref('family_person.personGroupId')),
                eb('family_relation.relatedPersonGroupId', '=', eb.ref('family_person.personGroupId')),
              ]),
            ),
        ),
      ),
    );

const withPerson = ({ viewingUserId }: WithPersonOptions) => {
  return (eb: ExpressionBuilder<DB, 'asset_face'>) =>
    jsonObjectFrom(
      eb
        .selectFrom('family_person')
        .select(personColumns(viewingUserId))
        .whereRef('family_person.personGroupId', '=', 'asset_face.personGroupId'),
    ).as('person');
};

const withFaceSearch = (eb: ExpressionBuilder<DB, 'asset_face'>) => {
  return jsonObjectFrom(
    eb.selectFrom('face_search').selectAll('face_search').whereRef('face_search.faceId', '=', 'asset_face.id'),
  ).as('faceSearch');
};

/** Raised by an explicit delete when someone in the batch gained a relation before the delete could run. */
export class PersonInFamilyTreeError extends Error {
  constructor() {
    super('Someone in the family tree cannot be deleted; remove their relations first');
  }
}

@Injectable()
export class PersonRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [{ oldPersonGroupId: DummyValue.UUID, newPersonGroupId: DummyValue.UUID }] })
  async reassignFaces({ oldPersonGroupId, faceIds, newPersonGroupId }: UpdateFacesData): Promise<number> {
    const result = await this.db
      .updateTable('asset_face')
      .set({ personGroupId: newPersonGroupId })
      .$if(!!oldPersonGroupId, (qb) => qb.where('asset_face.personGroupId', '=', oldPersonGroupId!))
      .$if(!!faceIds, (qb) => qb.where('asset_face.id', 'in', faceIds!))
      .executeTakeFirst();

    return Number(result.numUpdatedRows ?? 0);
  }

  @GenerateSql({ params: [{ sourceType: SourceType.MachineLearning }] })
  async unassignFaces({ sourceType }: UnassignFacesOptions): Promise<void> {
    await this.db
      .updateTable('asset_face')
      .set({ personGroupId: null })
      .where('asset_face.sourceType', '=', sourceType)
      .execute();
  }

  /**
  Deletes people (their person group, relations and stars go with them); returns the picture files to remove. Their
  rows are locked in id order first (the same order a merge and a cover repair use), then their person_group rows, so
  the path returned is the one stored at the moment of deletion, not the one before a picture job replaced it. With
  `onlyUnneeded` eligibility is checked in a fresh statement once both locks are held, so a person someone just
  named, starred or hid is never deleted.
  */
  @GenerateSql({ params: [[DummyValue.UUID]] })
  delete(
    personGroupIds: string[],
    { onlyUnneeded = false, notInTreeOf }: { onlyUnneeded?: boolean; notInTreeOf?: string } = {},
  ): Promise<{ personGroupId: string; thumbnailPath: string }[]> {
    if (personGroupIds.length === 0) {
      return Promise.resolve([]);
    }

    return this.db.transaction().execute(async (trx) => {
      // an explicit delete answers to the family tree: under the graph lock nobody can add a relation to the
      // people being deleted between the check and the delete (the lock comes first, as a merge takes it)
      if (notInTreeOf) {
        await lockFamilyGraph(trx, notInTreeOf);
      }
      // lock in the order a merge does: the family_person rows by id, then their person_group rows. A star or a
      // relation being added takes a share lock on the person_group row, so once it is ours nothing new can land.
      const rows = await trx
        .selectFrom('family_person')
        .select('family_person.personGroupId')
        .where('family_person.personGroupId', 'in', personGroupIds)
        .orderBy('family_person.personGroupId')
        .forUpdate()
        .execute();
      if (rows.length === 0) {
        return [];
      }
      const ids = rows.map((row) => row.personGroupId);
      await trx
        .selectFrom('person_group')
        .select('person_group.id')
        .where('person_group.id', 'in', ids)
        .orderBy('person_group.id')
        .forUpdate()
        .execute();

      // a fresh statement, so it sees everything committed while we waited for the locks
      if (notInTreeOf) {
        const related = await trx
          .selectFrom('family_relation')
          .select('family_relation.id')
          .where((eb) =>
            eb.or([
              eb('family_relation.personGroupId', 'in', ids),
              eb('family_relation.relatedPersonGroupId', 'in', ids),
            ]),
          )
          .limit(1)
          .executeTakeFirst();
        if (related) {
          throw new PersonInFamilyTreeError();
        }
      }
      const selected = trx
        .selectFrom('family_person')
        .select(['family_person.personGroupId', 'family_person.thumbnailPath'])
        .where('family_person.personGroupId', 'in', ids);
      const people = await (onlyUnneeded ? withoutFaces(selected) : selected).execute();
      if (people.length > 0) {
        await trx
          .deleteFrom('person_group')
          .where(
            'person_group.id',
            'in',
            people.map((person) => person.personGroupId),
          )
          .execute();
      }
      return people;
    });
  }

  /**
  People nobody needs any more: no face on any photo, and nothing the family wrote down (a name, dates, a note, a
  link to an account, a relation, a color, a star, hidden). A person the family only knows by recognition goes when their faces do.
  */
  @GenerateSql()
  getAllWithoutFaces() {
    return withoutFaces(
      this.db.selectFrom('family_person').select(['family_person.personGroupId', 'family_person.thumbnailPath']),
    ).execute();
  }

  async deleteFaces({ sourceType }: DeleteFacesOptions): Promise<void> {
    await this.db.deleteFrom('asset_face').where('asset_face.sourceType', '=', sourceType).execute();
  }

  @GenerateSql({
    params: [{ personGroupId: null, sourceType: SourceType.MachineLearning }],
    stream: true,
  })
  getAllFaces(options: GetAllFacesOptions = {}) {
    return this.db
      .selectFrom('asset_face')
      .selectAll('asset_face')
      .$if(options.personGroupId === null, (qb) => qb.where('asset_face.personGroupId', 'is', null))
      .$if(!!options.personGroupId, (qb) => qb.where('asset_face.personGroupId', '=', options.personGroupId!))
      .$if(!!options.sourceType, (qb) => qb.where('asset_face.sourceType', '=', options.sourceType!))
      .$if(!!options.assetId, (qb) => qb.where('asset_face.assetId', '=', options.assetId!))
      .$if(options.recognitionSkipped !== undefined, (qb) =>
        qb.where('asset_face.recognitionSkipped', '=', options.recognitionSkipped!),
      )
      .where('asset_face.deletedAt', 'is', null)
      .where('asset_face.isVisible', 'is', true)
      .stream();
  }

  getAll(options: GetAllPeopleOptions = {}) {
    return this.db
      .selectFrom('family_person')
      .select([
        'family_person.personGroupId',
        'family_person.familyId',
        'family_person.faceAssetId',
        'family_person.thumbnailPath',
      ])
      .$if(options.thumbnailPath !== undefined, (qb) =>
        qb.where('family_person.thumbnailPath', '=', options.thumbnailPath!),
      )
      .$if(options.faceAssetId === null, (qb) => qb.where('family_person.faceAssetId', 'is', null))
      .$if(!!options.faceAssetId, (qb) => qb.where('family_person.faceAssetId', '=', options.faceAssetId!))
      .$if(options.isHidden !== undefined, (qb) => qb.where('family_person.isHidden', '=', options.isHidden!))
      .stream();
  }

  @GenerateSql(
    { params: [DummyValue.UUID, { year: 2025, month: 1, day: 1 }] },
    { name: 'leap day fallback', params: [DummyValue.UUID, { year: 2025, month: 2, day: 28 }] },
  )
  async forBirthdayMemories(familyId: string, { year, month, day }: YearMonthDay) {
    const isLeapDayBirthday = isLeapDayObserved({ year, month, day });
    // only a whole birth date has a birthday
    const born = sql`"family_person"."birthDate"::date`;

    const people = await this.db
      .selectFrom('family_person')
      .select(['family_person.personGroupId', 'family_person.name'])
      .select(sql<number>`date_part('year', ${born})::int`.as('birthYear'))
      .select(sql<number>`date_part('month', ${born})::int`.as('birthMonth'))
      .select(sql<number>`date_part('day', ${born})::int`.as('birthDay'))
      .where('family_person.familyId', '=', familyId)
      .where('family_person.isHidden', '=', false)
      .where('family_person.name', '!=', '')
      .where(sql<SqlBool>`length("family_person"."birthDate") = 10`)
      .where((eb) => {
        const bornOn = (month: number, day: number) =>
          eb.and([
            eb(sql`date_part('month', ${born})::int`, '=', month),
            eb(sql`date_part('day', ${born})::int`, '=', day),
          ]);

        return isLeapDayBirthday ? eb.or([bornOn(month, day), bornOn(2, 29)]) : bornOn(month, day);
      })
      .where(sql`date_part('year', ${born})::int`, '<', year)
      .execute();

    return people.map(({ personGroupId, name, birthYear, birthMonth, birthDay }) => ({
      personGroupId,
      name,
      birthDate: { year: birthYear, month: birthMonth, day: birthDay },
    }));
  }

  @GenerateSql()
  getFileSamples() {
    return this.db
      .selectFrom('family_person')
      .select(['personGroupId', 'thumbnailPath'])
      .where('thumbnailPath', '!=', sql.lit(''))
      .limit(sql.lit(3))
      .execute();
  }

  @GenerateSql(
    { params: [{ take: 1, skip: 0 }, DummyValue.UUID, { familyId: DummyValue.UUID, withHidden: false }] },
    {
      name: 'closest person',
      params: [
        { take: 1, skip: 0 },
        DummyValue.UUID,
        { familyId: DummyValue.UUID, withHidden: false, closestPersonId: DummyValue.UUID },
      ],
    },
  )
  async getAllForFamily(pagination: PaginationOptions, userId: string, options: PersonSearchOptions) {
    const { people, total, hidden } = await this.db
      .with('faces', (db) =>
        db
          .selectFrom(familyFaces(options.familyId).select('asset_face.personGroupId').as('visible'))
          .select('visible.personGroupId')
          .select((eb) => eb.fn.countAll<number>().as('faceCount'))
          .groupBy('visible.personGroupId'),
      )
      .with('people', (db) =>
        db
          .selectFrom('family_person')
          .innerJoin('faces', 'faces.personGroupId', 'family_person.personGroupId')
          .select(personColumns(userId))
          .select('faces.faceCount')
          .where('family_person.familyId', '=', options.familyId)
          .where((eb) => eb.or([eb('family_person.name', '!=', ''), eb('faces.faceCount', '>=', minimumFaces(userId))]))
          .$if(options.isFavorite !== undefined, (qb) =>
            qb.where((eb) => {
              const starred = eb.exists(
                eb
                  .selectFrom('family_person_favorite')
                  .select(sql.lit(1).as('one'))
                  .whereRef('family_person_favorite.personGroupId', '=', 'family_person.personGroupId')
                  .where('family_person_favorite.userId', '=', userId),
              );
              return options.isFavorite ? starred : eb.not(starred);
            }),
          )
          .$if(options.isHidden !== undefined, (qb) => qb.where('family_person.isHidden', '=', options.isHidden!))
          .$if(options.name !== undefined, (qb) =>
            qb.where(sql<SqlBool>`f_unaccent("family_person"."name") %> ${unaccentWithThreshold(options.name!)}`),
          ),
      )
      .with('page', (db) =>
        db
          .selectFrom('people')
          .selectAll('people')
          .$if(!options.withHidden && options.isHidden === undefined, (qb) => qb.where('people.isHidden', '=', false))
          .orderBy('people.isHidden', 'asc')
          .orderBy('people.isFavorite', 'desc')
          .$if(!!options.closestPersonId || !!options.closestFaceAssetId, (qb) =>
            qb.orderBy((eb) => {
              const embedding = eb.selectFrom('face_search').select('face_search.embedding');
              // the reference face is held to the same rule as every face shown: a live, visible face on a photo
              // the family may see (so nobody can rank people by a face on a Locked, trashed or foreign photo)
              return eb(
                // the candidate's own cover is held to the same rule as the reference: one just locked or trashed
                // is ranked by nothing
                embedding
                  .whereRef('face_search.faceId', '=', 'people.faceAssetId')
                  .where('face_search.faceId', 'in', familyFaces(options.familyId).select('asset_face.id')),
                '<=>',
                options.closestPersonId
                  ? embedding
                      .innerJoin('family_person as closest', 'closest.faceAssetId', 'face_search.faceId')
                      .where('closest.personGroupId', '=', options.closestPersonId)
                      .where('closest.familyId', '=', options.familyId)
                      .where('face_search.faceId', 'in', familyFaces(options.familyId).select('asset_face.id'))
                  : embedding
                      .where('face_search.faceId', '=', options.closestFaceAssetId!)
                      .where('face_search.faceId', 'in', familyFaces(options.familyId).select('asset_face.id')),
              );
            }),
          )
          .orderBy((eb) => eb('people.name', '=', sql.lit('')))
          .orderBy('people.faceCount', 'desc')
          .orderBy('people.name')
          .orderBy('people.createdAt')
          .orderBy('people.personGroupId')
          .offset(pagination.skip ?? 0)
          .limit(pagination.take + 1),
      )
      .selectFrom((eb) =>
        eb
          .selectFrom('people')
          .select((eb) => [
            eb.fn.countAll<number>().as('total'),
            eb.fn.countAll<number>().filterWhere('people.isHidden', '=', true).as('hidden'),
          ])
          .as('counts'),
      )
      .select(['counts.total', 'counts.hidden'])
      .select((eb) => jsonArrayFrom(eb.selectFrom('page as person').selectAll('person')).as('people'))
      .executeTakeFirstOrThrow();

    return { ...paginationHelper(people, pagination.take), total, hidden };
  }

  @GenerateSql({ params: [DummyValue.UUID, { viewingUserId: DummyValue.UUID, isVisible: true }] })
  getFaces(assetId: string, options: GetFacesOptions) {
    const { viewingUserId, isVisible } = options;

    return this.db
      .selectFrom('asset_face')
      .selectAll('asset_face')
      .select(withPerson({ viewingUserId }))
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.deletedAt', 'is', null)
      .$if(isVisible !== undefined, (qb) => qb.where('asset_face.isVisible', '=', isVisible!))
      .orderBy('asset_face.boundingBoxX1', 'asc')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, { viewingUserId: DummyValue.UUID }] })
  getFaceById(id: string, { viewingUserId }: WithPersonOptions) {
    // TODO return null instead of find or fail
    return this.db
      .selectFrom('asset_face')
      .selectAll('asset_face')
      .select(withPerson({ viewingUserId }))
      .where('asset_face.id', '=', id)
      .where('asset_face.deletedAt', 'is', null)
      .executeTakeFirstOrThrow();
  }

  /** The person a face belongs to, whether or not the face was soft-deleted (a forced delete removes those too). */
  @GenerateSql({ params: [DummyValue.UUID] })
  getFacePersonGroupId(id: string) {
    return this.db
      .selectFrom('asset_face')
      .select('asset_face.personGroupId')
      .where('asset_face.id', '=', id)
      .executeTakeFirst();
  }

  /** The face to recognize, with the photo's owner and the family that owner belongs to (a removed member still does). */
  @GenerateSql({ params: [DummyValue.UUID] })
  getFaceForFacialRecognitionJob(id: string) {
    return this.db
      .selectFrom('asset_face')
      .select([
        'asset_face.id',
        'asset_face.personGroupId',
        'asset_face.sourceType',
        'asset_face.isVisible',
        'asset_face.recognitionSkipped',
      ])
      .select((eb) =>
        jsonObjectFrom(
          eb
            .selectFrom('asset')
            .innerJoin('user', 'user.id', 'asset.ownerId')
            .leftJoin('family_member', 'family_member.userId', 'asset.ownerId')
            .select([
              'asset.ownerId',
              'asset.visibility',
              'asset.deletedAt',
              'asset.fileCreatedAt',
              'user.clusterGroupId',
              'family_member.familyId',
            ])
            .whereRef('asset.id', '=', 'asset_face.assetId'),
        ).as('asset'),
      )
      .select(withFaceSearch)
      .where('asset_face.id', '=', id)
      .where('asset_face.deletedAt', 'is', null)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getFamilyIdOfPerson(personGroupId: string) {
    return this.db
      .selectFrom('family_person')
      .select('family_person.familyId')
      .where('family_person.personGroupId', '=', personGroupId)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getDataForThumbnailGenerationJob(personGroupId: string) {
    return (
      this.db
        .selectFrom('family_person')
        .innerJoin('asset_face', 'asset_face.id', 'family_person.faceAssetId')
        .innerJoin('asset', 'asset_face.assetId', 'asset.id')
        .leftJoin('asset_exif', 'asset_exif.assetId', 'asset.id')
        .select([
          'family_person.familyId',
          'family_person.thumbnailPath',
          'asset_face.id as faceId',
          'asset_face.boundingBoxX1 as x1',
          'asset_face.boundingBoxY1 as y1',
          'asset_face.boundingBoxX2 as x2',
          'asset_face.boundingBoxY2 as y2',
          'asset_face.imageWidth as oldWidth',
          'asset_face.imageHeight as oldHeight',
          'asset.type',
          'asset.originalPath',
          'asset_exif.orientation as exifOrientation',
        ])
        .select((eb) => withFilePath(eb, AssetFileType.Preview).as('previewPath'))
        .where('family_person.personGroupId', '=', personGroupId)
        // a picture is only ever cut from a face the family may see: no private, hidden or trashed photo, and of the
        // person's kind (the one rule every cover choice shares)
        .where(() =>
          shareableFace(
            sql.ref('family_person.familyId'),
            sql.ref('family_person.faceAssetId'),
            sql.ref('family_person.personGroupId'),
          ),
        )
        .executeTakeFirst()
    );
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  /** A face named by hand: face matching may take part again if the name is ever taken off another way. */
  async reassignFace(assetFaceId: string, newPersonGroupId: string): Promise<number> {
    const result = await this.db
      .updateTable('asset_face')
      .set({ personGroupId: newPersonGroupId, recognitionSkipped: false })
      .where('asset_face.id', '=', assetFaceId)
      .executeTakeFirst();

    return Number(result.numChangedRows ?? 0);
  }

  /**
  'Not [Name]': the face keeps its box but loses its person, and face matching skips it until someone names it by
  hand. Returns the person it had, if any.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async unassignFace(assetFaceId: string): Promise<{ personGroupId: string | null } | undefined> {
    return this.db
      .with('before', (qb) =>
        qb.selectFrom('asset_face').select(['id', 'personGroupId']).where('id', '=', assetFaceId).forUpdate(),
      )
      .updateTable('asset_face')
      .from('before')
      .set({ personGroupId: null, recognitionSkipped: true })
      .whereRef('asset_face.id', '=', 'before.id')
      .returning('before.personGroupId')
      .executeTakeFirst();
  }

  /**
  A face matching found a person for. Only a face still unnamed and not skipped is changed, so a name someone gave or
  took off while the job ran stands.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  async assignRecognizedFace(assetFaceId: string, personGroupId: string): Promise<boolean> {
    const result = await this.db
      .updateTable('asset_face')
      .set({ personGroupId })
      .where('asset_face.id', '=', assetFaceId)
      .where('asset_face.personGroupId', 'is', null)
      .where('asset_face.recognitionSkipped', 'is', false)
      .executeTakeFirst();

    return Number(result.numUpdatedRows ?? 0) > 0;
  }

  /** One person as the stock screens show them, with the viewer's own star. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getByGroupId(personGroupId: string, viewingUserId: string) {
    return this.db
      .selectFrom('family_person')
      .select(personColumns(viewingUserId))
      .where('family_person.personGroupId', '=', personGroupId)
      .executeTakeFirst();
  }

  /**
  The family's one picture of a person, only while the face it was cut from is still one the family may show
  (the cover repair forgets it when the photo leaves, this also holds in the moment between).
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  getThumbnailPath(personGroupId: string) {
    return this.db
      .selectFrom('family_person')
      .select('family_person.thumbnailPath')
      .where('family_person.personGroupId', '=', personGroupId)
      .where('family_person.thumbnailPath', '!=', '')
      .where(() =>
        shareableFace(
          sql.ref('family_person.familyId'),
          sql.ref('family_person.faceAssetId'),
          sql.ref('family_person.personGroupId'),
        ),
      )
      .executeTakeFirst();
  }

  /**
  Stores a freshly cut picture, but only if the person's cover is still `faceId` and that face is still one the
  family may show. Returns whether it was stored and the picture it replaced.
  */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.STRING] })
  setThumbnailIfCover(personGroupId: string, faceId: string, thumbnailPath: string) {
    return this.db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('family_person')
        .select('family_person.thumbnailPath')
        .where('family_person.personGroupId', '=', personGroupId)
        .where('family_person.faceAssetId', '=', faceId)
        .forUpdate()
        .executeTakeFirst();
      if (!current) {
        return { updated: false, previousPath: '' };
      }
      const result = await trx
        .updateTable('family_person')
        .set({ thumbnailPath })
        .where('family_person.personGroupId', '=', personGroupId)
        .where('family_person.faceAssetId', '=', faceId)
        .where(() =>
          shareableFace(
            sql.ref('family_person.familyId'),
            sql.ref('family_person.faceAssetId'),
            sql.ref('family_person.personGroupId'),
          ),
        )
        .executeTakeFirst();
      return { updated: Number(result.numUpdatedRows) > 0, previousPath: current.thumbnailPath };
    });
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, DummyValue.STRING, { withHidden: true }] })
  getByName(familyId: string, viewingUserId: string, personName: string, { withHidden }: PersonNameSearchOptions) {
    return this.db
      .selectFrom('family_person')
      .select(personColumns(viewingUserId))
      .where('family_person.familyId', '=', familyId)
      .where(sql<SqlBool>`f_unaccent("family_person"."name") %> ${unaccentWithThreshold(personName)}`)
      .orderBy(sql`f_unaccent("family_person"."name") <->>> f_unaccent(${personName})`)
      .limit(100)
      .$if(!withHidden, (qb) => qb.where('family_person.isHidden', '=', false))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, { withHidden: true }] })
  getDistinctNames(familyId: string, { withHidden }: PersonNameSearchOptions): Promise<PersonNameResponse[]> {
    return this.db
      .selectFrom('family_person')
      .select(['family_person.personGroupId', 'family_person.name'])
      .distinctOn((eb) => eb.fn('lower', ['family_person.name']))
      .where((eb) => eb.and([eb('family_person.familyId', '=', familyId), eb('family_person.name', '!=', '')]))
      .$if(!withHidden, (qb) => qb.where('family_person.isHidden', '=', false))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getStatistics(personGroupId: string, familyId: string): Promise<PersonStatistics> {
    return this.db
      .selectFrom(
        familyFaces(familyId)
          .select('asset_face.assetId')
          .where('asset_face.personGroupId', '=', personGroupId)
          .as('visible'),
      )
      .select((eb) => eb.fn.count<number>('visible.assetId').distinct().as('assets'))
      .executeTakeFirstOrThrow();
  }

  /**
  A new person: their person group (in the family's one recognition scope) and the family's record, together.
  Returns the new person group id.
  */
  @GenerateSql({ params: [DummyValue.UUID, { name: DummyValue.STRING }] })
  createPerson(familyId: string, person: NewPerson): Promise<string> {
    return this.db.transaction().execute(async (trx) => {
      const group = await trx
        .insertInto('person_group')
        .columns(['clusterGroupId'])
        .expression((eb) => eb.selectFrom('family').select('family.clusterGroupId').where('family.id', '=', familyId))
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('family_person')
        .values({ ...person, personGroupId: group.id, familyId })
        .execute();
      return group.id;
    });
  }

  /** Several new people at once, each with the person group id it was given (imported face regions). */
  async createPeople(familyId: string, people: (NewPerson & { personGroupId: string })[]): Promise<void> {
    if (people.length === 0) {
      return;
    }

    await this.db.transaction().execute(async (trx) => {
      const family = await trx
        .selectFrom('family')
        .select('family.clusterGroupId')
        .where('family.id', '=', familyId)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('person_group')
        .values(people.map(({ personGroupId }) => ({ id: personGroupId, clusterGroupId: family.clusterGroupId })))
        .execute();
      await trx
        .insertInto('family_person')
        .values(people.map((person) => ({ ...person, familyId })))
        .execute();
    });
  }

  @GenerateSql({ params: [[], [], [{ faceId: DummyValue.UUID, embedding: DummyValue.VECTOR }]] })
  async refreshFaces(
    facesToAdd: (Insertable<AssetFaceTable> & { assetId: string })[],
    faceIdsToRemove: string[],
    embeddingsToAdd?: Insertable<FaceSearchTable>[],
  ): Promise<void> {
    let query = this.db;
    if (facesToAdd.length > 0) {
      (query as any) = query.with('added', (db) => db.insertInto('asset_face').values(facesToAdd).returning('id'));
    }

    if (faceIdsToRemove.length > 0) {
      (query as any) = query.with('removed', (db) =>
        db
          .deleteFrom('asset_face')
          .where('asset_face.id', '=', (eb) => eb.fn.any(eb.val(faceIdsToRemove)))
          // ensure insert happens first to prevent deadlock on concurrent updates
          .$if(facesToAdd.length > 0, (qb) => qb.where(sql<SqlBool>`exists (select from added)`)),
      );
    }

    if (embeddingsToAdd?.length) {
      (query as any) = query.with('added_embeddings', (db) => db.insertInto('face_search').values(embeddingsToAdd));
    }

    await query.selectFrom(dummy).execute();
  }

  /** Changes the family's record of a person (name, dates, hidden, cover, picture, color). */
  async update(personGroupId: string, values: Updateable<FamilyPersonTable>) {
    return this.db
      .updateTable('family_person')
      .set(values)
      .where('family_person.personGroupId', '=', personGroupId)
      .returning('family_person.personGroupId')
      .executeTakeFirstOrThrow();
  }

  /** Stars (or un-stars) a person for one member; nobody else sees it. */
  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID, true] })
  async setFavorite(userId: string, personGroupId: string, isFavorite: boolean): Promise<void> {
    await (isFavorite
      ? this.db
          .insertInto('family_person_favorite')
          .values({ userId, personGroupId })
          .onConflict((oc) => oc.doNothing())
          .execute()
      : this.db
          .deleteFrom('family_person_favorite')
          .where('userId', '=', userId)
          .where('personGroupId', '=', personGroupId)
          .execute());
  }

  @GenerateSql({
    params: [[{ assetId: DummyValue.UUID, personGroupId: DummyValue.UUID }], { viewingUserId: DummyValue.UUID }],
  })
  @ChunkedArray()
  getFacesByIds(ids: AssetFaceId[], { viewingUserId }: WithPersonOptions) {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }

    const assetIds: string[] = [];
    const personGroupIds: string[] = [];
    for (const { assetId, personGroupId } of ids) {
      assetIds.push(assetId);
      personGroupIds.push(personGroupId);
    }

    return this.db
      .selectFrom('asset_face')
      .selectAll('asset_face')
      .select(withPerson({ viewingUserId }))
      .where('asset_face.assetId', 'in', assetIds)
      .where('asset_face.personGroupId', 'in', personGroupIds)
      .where('asset_face.deletedAt', 'is', null)
      .execute();
  }

  @GenerateSql()
  async getLatestFaceDate(): Promise<string | undefined> {
    const result = (await this.db
      .selectFrom('asset_job_status')
      .select((eb) => sql`${eb.fn.max('asset_job_status.facesRecognizedAt')}::text`.as('latestDate'))
      .executeTakeFirst()) as { latestDate: string } | undefined;

    return result?.latestDate;
  }

  async createAssetFace(face: Insertable<AssetFaceTable>): Promise<void> {
    await this.db.insertInto('asset_face').values(face).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async deleteAssetFace(id: string): Promise<void> {
    await this.db.deleteFrom('asset_face').where('asset_face.id', '=', id).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async softDeleteAssetFaces(id: string): Promise<void> {
    await this.db.updateTable('asset_face').set({ deletedAt: new Date() }).where('asset_face.id', '=', id).execute();
  }

  @GenerateSql({ params: [[], []] })
  async updateVisibility(visible: AssetFace[], hidden: AssetFace[]): Promise<void> {
    if (visible.length === 0 && hidden.length === 0) {
      return;
    }

    await this.db.transaction().execute(async (trx) => {
      if (visible.length > 0) {
        await trx
          .updateTable('asset_face')
          .set({ isVisible: true })
          .where(
            'asset_face.id',
            'in',
            visible.map(({ id }) => id),
          )
          .execute();
      }

      if (hidden.length > 0) {
        await trx
          .updateTable('asset_face')
          .set({ isVisible: false })
          .where(
            'asset_face.id',
            'in',
            hidden.map(({ id }) => id),
          )
          .execute();
      }
    });
  }

  @GenerateSql({ params: [{ personGroupId: DummyValue.UUID, assetId: DummyValue.UUID }] })
  getForFeatureFaceUpdate({ personGroupId, assetId }: { personGroupId: string; assetId: string }) {
    return this.db
      .selectFrom('asset_face')
      .select('asset_face.id')
      .where('asset_face.assetId', '=', assetId)
      .where('asset_face.personGroupId', '=', personGroupId)
      .where('asset_face.deletedAt', 'is', null)
      .innerJoin('asset', (join) => join.onRef('asset.id', '=', 'asset_face.assetId').on('asset.isOffline', '=', false))
      .executeTakeFirst();
  }
}
