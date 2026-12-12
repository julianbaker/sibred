import { BadRequestException, Injectable } from '@nestjs/common';
import {
  sql,
  type ExpressionBuilder,
  type Insertable,
  type Kysely,
  type NotNull,
  type SelectQueryBuilder,
  type Selectable,
  type ShallowDehydrateObject,
  type Updateable,
} from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { isEmpty, isUndefined, omitBy } from 'lodash-es';
import { InjectKysely } from 'nestjs-kysely';
import { JOBS_LIBRARY_PAGINATION_SIZE } from 'src/constants.js';
import { LockableProperty, Stack } from 'src/database.js';
import { Chunked, ChunkedArray, DummyValue, GenerateSql } from 'src/decorators.js';
import { isMetadataHidden, type AuthDto } from 'src/dtos/auth.dto.js';
import {
  AssetFileType,
  AssetOrder,
  AssetOrderBy,
  AssetStatus,
  AssetType,
  AssetVisibility,
  CalendarHeatmapType,
} from 'src/enum.js';
import { DB } from 'src/schema/index.js';
import { AssetAudioTable, AssetKeyframeTable, AssetVideoTable } from 'src/schema/tables/asset-av.table.js';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';
import { AssetFileTable } from 'src/schema/tables/asset-file.table.js';
import { AssetJobStatusTable } from 'src/schema/tables/asset-job-status.table.js';
import { AssetMetadataTable } from 'src/schema/tables/asset-metadata.table.js';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import {
  anyUuid,
  asUuid,
  hasPeople,
  inSharedAlbum,
  isFavoriteOf,
  motionFileReadable,
  readableMotionId,
  removeUndefinedKeys,
  truncatedDate,
  unnest,
  withDefaultVisibility,
  withEdits,
  withExif,
  withFaces,
  withFacesAndPeople,
  withFilePath,
  withFiles,
  withLibrary,
  withOwner,
  withSmartSearch,
  withTagId,
  withTags,
} from 'src/utils/database.js';

/** After this many failed attempts a recorded file is no longer retried (its row stays for an admin to see). */
export const MAX_FILE_DELETION_ATTEMPTS = 10;

export type OrphanFate = { fate: 'keep' | 'cascade' | 'trashed' | 'shown'; ownerId?: string };

export type AssetStats = Record<AssetType, number>;

export interface BoundingBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface AssetStatsOptions {
  isFavorite?: boolean;
  isTrashed?: boolean;
  visibility?: AssetVisibility;
}

interface LivePhotoSearchOptions {
  ownerId: string;
  libraryId?: string | null;
  livePhotoCID: string;
  otherAssetId: string;
  type: AssetType;
}

interface AssetBuilderOptions {
  isFavorite?: boolean;
  isTrashed?: boolean;
  isDuplicate?: boolean;
  albumId?: string;
  tagId?: string;
  personId?: string;
  userIds?: string[];
  withStacked?: boolean;
  exifInfo?: boolean;
  status?: AssetStatus;
  assetType?: AssetType;
  visibility?: AssetVisibility;
  withCoordinates?: boolean;
  bbox?: BoundingBox;
}

export interface TimeBucketOptions extends AssetBuilderOptions {
  order?: AssetOrder;
  orderBy?: AssetOrderBy;
}

export interface TimeBucketItem {
  timeBucket: string;
  count: number;
}

export interface YearMonthDay {
  day: number;
  month: number;
  year: number;
}

interface AssetExploreFieldOptions {
  maxFields: number;
  minAssetsPerField: number;
}

interface AssetGetByChecksumOptions {
  ownerId: string;
  checksum: Buffer;
  libraryId?: string;
}

interface GetByIdsRelations {
  exifInfo?: boolean;
  faces?: { person?: boolean; withDeleted?: boolean; viewingUserId?: string };
  files?: boolean;
  library?: boolean;
  owner?: boolean;
  smartSearch?: boolean;
  stack?: { assets?: boolean };
  tags?: boolean;
  edits?: boolean;
}

type UpsertExifOptions = {
  exif: Insertable<AssetExifTable>;
  audio?: Insertable<AssetAudioTable>;
  video?: Insertable<AssetVideoTable>;
  keyframes?: Insertable<AssetKeyframeTable>;
  lockedPropertiesBehavior: 'override' | 'append' | 'skip';
  /** family fork: write inside the caller's transaction */
  db?: Kysely<DB>;
};

const distinctLocked = <T extends LockableProperty[] | null>(eb: ExpressionBuilder<DB, 'asset_exif'>, columns: T) =>
  sql<T>`nullif(array(select distinct unnest(${eb.ref('asset_exif.lockedProperties')} || ${columns})), '{}')`;

const getBoundingCircle = (bbox: BoundingBox) => {
  const { west, south, east, north } = bbox;
  const eastUnwrapped = west <= east ? east : east + 360;
  const centerLongitude = (((west + eastUnwrapped) / 2 + 540) % 360) - 180;
  const centerLatitude = (south + north) / 2;
  const radius = sql<number>`greatest(
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${south}, ${west})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${south}, ${east})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${north}, ${west})),
    earth_distance(ll_to_earth_public(${centerLatitude}, ${centerLongitude}), ll_to_earth_public(${north}, ${east}))
  )`;

  return { centerLatitude, centerLongitude, radius };
};

const withBoundingBox = <T>(qb: SelectQueryBuilder<DB, 'asset' | 'asset_exif', T>, bbox: BoundingBox) => {
  const { west, south, east, north } = bbox;
  const withLatitude = qb.where('asset_exif.latitude', '>=', south).where('asset_exif.latitude', '<=', north);

  if (west <= east) {
    return withLatitude.where('asset_exif.longitude', '>=', west).where('asset_exif.longitude', '<=', east);
  }

  return withLatitude.where((eb) =>
    eb.or([eb('asset_exif.longitude', '>=', west), eb('asset_exif.longitude', '<=', east)]),
  );
};

const isPersonalTimeline = (options: { isTrashed?: boolean; visibility?: AssetVisibility }) =>
  !!options.isTrashed ||
  options.visibility === AssetVisibility.Archive ||
  options.visibility === AssetVisibility.Hidden ||
  options.visibility === AssetVisibility.Locked;

@Injectable()
export class AssetRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({
    params: [
      {
        exif: { dateTimeOriginal: DummyValue.DATE, lockedProperties: ['dateTimeOriginal'] },
        lockedPropertiesBehavior: 'append',
      },
    ],
  })
  async upsertExif({ exif, audio, video, keyframes, lockedPropertiesBehavior, db }: UpsertExifOptions): Promise<void> {
    const base = db ?? this.db;
    let query = base;
    if (audio) {
      (query as any) = base.with('audio', (qb) =>
        qb
          .insertInto('asset_audio')
          .values(audio)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              bitrate: ref('excluded.bitrate'),
              index: ref('excluded.index'),
              profile: ref('excluded.profile'),
              codecName: ref('excluded.codecName'),
            })),
          ),
      );
    }

    if (video) {
      (query as any) = query.with('video', (qb) =>
        qb
          .insertInto('asset_video')
          .values(video)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              bitrate: ref('excluded.bitrate'),
              frameCount: ref('excluded.frameCount'),
              timeBase: ref('excluded.timeBase'),
              index: ref('excluded.index'),
              profile: ref('excluded.profile'),
              level: ref('excluded.level'),
              colorPrimaries: ref('excluded.colorPrimaries'),
              colorTransfer: ref('excluded.colorTransfer'),
              colorMatrix: ref('excluded.colorMatrix'),
              dvProfile: ref('excluded.dvProfile'),
              dvLevel: ref('excluded.dvLevel'),
              dvBlSignalCompatibilityId: ref('excluded.dvBlSignalCompatibilityId'),
              codecName: ref('excluded.codecName'),
              formatName: ref('excluded.formatName'),
              formatLongName: ref('excluded.formatLongName'),
              pixelFormat: ref('excluded.pixelFormat'),
            })),
          ),
      );
    }

    if (keyframes) {
      (query as any) = query.with('keyframe', (qb) =>
        qb
          .insertInto('asset_keyframe')
          .values(keyframes)
          .onConflict((oc) =>
            oc.column('assetId').doUpdateSet(({ ref }) => ({
              pts: ref('excluded.pts'),
              accDuration: ref('excluded.accDuration'),
              ownDuration: ref('excluded.ownDuration'),
              totalDuration: ref('excluded.totalDuration'),
              packetCount: ref('excluded.packetCount'),
              outputFrames: ref('excluded.outputFrames'),
            })),
          ),
      );
    }

    await query
      .insertInto('asset_exif')
      .values(exif)
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) => {
          const updateLocked = <T extends keyof AssetExifTable>(col: T) => eb.ref(`excluded.${col}`);
          const skipLocked = <T extends keyof AssetExifTable>(col: T) =>
            eb
              .case()
              .when(sql`${col}`, '=', eb.fn.any('asset_exif.lockedProperties'))
              .then(eb.ref(`asset_exif.${col}`))
              .else(eb.ref(`excluded.${col}`))
              .end();
          const ref = lockedPropertiesBehavior === 'skip' ? skipLocked : updateLocked;
          return {
            ...removeUndefinedKeys(
              {
                description: ref('description'),
                exifImageWidth: ref('exifImageWidth'),
                exifImageHeight: ref('exifImageHeight'),
                fileSizeInByte: ref('fileSizeInByte'),
                orientation: ref('orientation'),
                dateTimeOriginal: ref('dateTimeOriginal'),
                modifyDate: ref('modifyDate'),
                timeZone: ref('timeZone'),
                latitude: ref('latitude'),
                longitude: ref('longitude'),
                projectionType: ref('projectionType'),
                city: ref('city'),
                livePhotoCID: ref('livePhotoCID'),
                autoStackId: ref('autoStackId'),
                state: ref('state'),
                country: ref('country'),
                make: ref('make'),
                model: ref('model'),
                lensModel: ref('lensModel'),
                fNumber: ref('fNumber'),
                focalLength: ref('focalLength'),
                iso: ref('iso'),
                exposureTime: ref('exposureTime'),
                profileDescription: ref('profileDescription'),
                colorspace: ref('colorspace'),
                bitsPerSample: ref('bitsPerSample'),
                rating: ref('rating'),
                fps: ref('fps'),
                tags: ref('tags'),
                lockedProperties:
                  lockedPropertiesBehavior === 'append'
                    ? distinctLocked(eb, exif.lockedProperties ?? null)
                    : ref('lockedProperties'),
              },
              exif,
            ),
          };
        }),
      )
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], { model: DummyValue.STRING }] })
  @Chunked()
  async updateAllExif(ids: string[], options: Updateable<AssetExifTable>): Promise<void> {
    if (ids.length === 0) {
      return;
    }

    await this.db
      .updateTable('asset_exif')
      .set((eb) => ({
        ...options,
        lockedProperties: distinctLocked(eb, Object.keys(options) as LockableProperty[]),
      }))
      .where('assetId', 'in', ids)
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID], DummyValue.NUMBER, DummyValue.STRING] })
  @Chunked()
  updateDateTimeOriginal(ids: string[], delta?: number, timeZone?: string) {
    return this.db
      .updateTable('asset_exif')
      .set((eb) => ({
        dateTimeOriginal: sql`"dateTimeOriginal" + ${(delta ?? 0) + ' minute'}::interval`,
        timeZone,
        lockedProperties: distinctLocked(eb, ['dateTimeOriginal', 'timeZone']),
      }))
      .where('assetId', 'in', ids)
      .returning(['assetId', 'dateTimeOriginal', 'timeZone'])
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, ['description']] })
  unlockProperties(assetId: string, properties: LockableProperty[]) {
    return this.db
      .updateTable('asset_exif')
      .where('assetId', '=', assetId)
      .set((eb) => ({
        lockedProperties: sql`nullif(array(select distinct property from unnest(${eb.ref('asset_exif.lockedProperties')}) property where not property = any(${properties})), '{}')`,
      }))
      .execute();
  }

  async upsertJobStatus(...jobStatus: Insertable<AssetJobStatusTable>[]): Promise<void> {
    if (jobStatus.length === 0) {
      return;
    }

    const values = jobStatus.map((row) => ({ ...row, assetId: asUuid(row.assetId) }));
    await this.db
      .insertInto('asset_job_status')
      .values(values)
      .onConflict((oc) =>
        oc.column('assetId').doUpdateSet((eb) =>
          removeUndefinedKeys(
            {
              duplicatesDetectedAt: eb.ref('excluded.duplicatesDetectedAt'),
              facesRecognizedAt: eb.ref('excluded.facesRecognizedAt'),
              metadataExtractedAt: eb.ref('excluded.metadataExtractedAt'),
              ocrAt: eb.ref('excluded.ocrAt'),
            },
            values[0],
          ),
        ),
      )
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getMetadata(assetId: string) {
    return this.db
      .selectFrom('asset_metadata')
      .select(['key', 'value', 'updatedAt'])
      .where('assetId', '=', assetId)
      .execute();
  }

  upsertMetadata(id: string, items: Array<{ key: string; value: Record<string, unknown> }>, db: Kysely<DB> = this.db) {
    if (items.length === 0) {
      return [];
    }

    return db
      .insertInto('asset_metadata')
      .values(items.map((item) => ({ assetId: id, ...item })))
      .onConflict((oc) =>
        oc
          .columns(['assetId', 'key'])
          .doUpdateSet((eb) => ({ key: eb.ref('excluded.key'), value: eb.ref('excluded.value') })),
      )
      .returning(['key', 'value', 'updatedAt'])
      .execute();
  }

  upsertBulkMetadata(items: Insertable<AssetMetadataTable>[]) {
    return this.db
      .insertInto('asset_metadata')
      .values(items)
      .onConflict((oc) =>
        oc
          .columns(['assetId', 'key'])
          .doUpdateSet((eb) => ({ key: eb.ref('excluded.key'), value: eb.ref('excluded.value') })),
      )
      .returning(['assetId', 'key', 'value', 'updatedAt'])
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getMetadataByKey(assetId: string, key: string) {
    return this.db
      .selectFrom('asset_metadata')
      .select(['key', 'value', 'updatedAt'])
      .where('assetId', '=', assetId)
      .where('key', '=', key)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  async deleteMetadataByKey(id: string, key: string) {
    await this.db.deleteFrom('asset_metadata').where('assetId', '=', id).where('key', '=', key).execute();
  }

  @GenerateSql({ params: [[{ assetId: DummyValue.UUID, key: DummyValue.STRING }]] })
  async deleteBulkMetadata(items: Array<{ assetId: string; key: string }>) {
    if (items.length === 0) {
      return;
    }

    await this.db.transaction().execute(async (tx) => {
      for (const { assetId, key } of items) {
        await tx.deleteFrom('asset_metadata').where('assetId', '=', assetId).where('key', '=', key).execute();
      }
    });
  }

  create(asset: Insertable<AssetTable>, db: Kysely<DB> = this.db) {
    return db.insertInto('asset').values(asset).returningAll().executeTakeFirstOrThrow();
  }

  @ChunkedArray({ chunkSize: 4000 })
  async createAll(assets: Insertable<AssetTable>[]) {
    if (assets.length === 0) {
      return [];
    }
    const ids = await this.db.insertInto('asset').values(assets).returning('id').execute();
    return ids.map(({ id }) => id);
  }

  @GenerateSql({ params: [DummyValue.UUID, { year: 2000, day: 1, month: 1 }] })
  getByDayOfYear(ownerIds: string[], { year, day, month }: YearMonthDay) {
    return this.db
      .with('res', (qb) =>
        qb
          .with('today', (qb) =>
            qb
              .selectFrom((eb) =>
                eb
                  .fn('generate_series', [
                    sql`(select date_part('year', min(("localDateTime" at time zone 'UTC')::date))::int from asset)`,
                    sql`${year - 1}`,
                  ])
                  .as('year'),
              )
              .select((eb) => eb.fn('make_date', [sql`year::int`, sql`${month}::int`, sql`${day}::int`]).as('date')),
          )
          .selectFrom('today')
          .innerJoinLateral(
            (qb) =>
              qb
                .selectFrom('asset')
                .select(['asset.id', 'asset.localDateTime'])
                .innerJoin('asset_job_status', 'asset.id', 'asset_job_status.assetId')
                .where(sql`(asset."localDateTime" at time zone 'UTC')::date`, '=', sql`today.date`)
                .where('asset.ownerId', '=', anyUuid(ownerIds))
                .where('asset.visibility', '=', AssetVisibility.Timeline)
                .where((eb) =>
                  eb.exists((qb) =>
                    qb
                      .selectFrom('asset_file')
                      .whereRef('assetId', '=', 'asset.id')
                      .where('asset_file.type', '=', AssetFileType.Preview),
                  ),
                )
                .where('asset.deletedAt', 'is', null)
                .orderBy(sql`(asset."localDateTime" at time zone 'UTC')::date`, 'desc')
                .limit(20)
                .as('a'),
            (join) => join.onTrue(),
          )
          .selectAll('a'),
      )
      .selectFrom('res')
      .select(sql<number>`date_part('year', ("localDateTime" at time zone 'UTC')::date)::int`.as('year'))
      .select((eb) => eb.fn.jsonAgg(eb.table('res')).as('assets'))
      .groupBy(sql`("localDateTime" at time zone 'UTC')::date`)
      .orderBy(sql`("localDateTime" at time zone 'UTC')::date`, 'desc')
      .execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray()
  getByIds(ids: string[]) {
    return this.db.selectFrom('asset').selectAll('asset').where('asset.id', '=', anyUuid(ids)).execute();
  }

  @GenerateSql({ params: [[DummyValue.UUID]] })
  @ChunkedArray({ paramIndex: 0 })
  getByIdsWithAllRelationsButStacks(ids: string[], viewingUserId?: string) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .select(withFacesAndPeople({ viewingUserId }))
      .select(withTags)
      .$call(withExif)
      .where('asset.id', '=', anyUuid(ids))
      .execute();
  }

  /**
  family fork: the photo as an upload event announces it, read once, right before sending: nothing if it is trashed
  or no longer listed (Timeline, Archive), and its motion file's id only while that file is live and not Locked.
  */
  @GenerateSql({ params: [DummyValue.UUID] })
  async getForUploadEvent(id: string) {
    const row = await this.db
      .selectFrom('asset')
      .selectAll('asset')
      .select(withFacesAndPeople({}))
      .select(withTags)
      .$call(withExif)
      .select(
        sql<boolean>`exists (select 1 from asset as v where v.id = asset."livePhotoVideoId" and ${motionFileReadable('v')})`.as(
          'motionReadable',
        ),
      )
      // the uploader's own bookmark, read in the same statement as the visibility check
      .select(
        sql<boolean>`exists (select 1 from family_asset_favorite as fav where fav."assetId" = asset.id and fav."userId" = asset."ownerId")`.as(
          'ownerBookmarked',
        ),
      )
      .where('asset.id', '=', asUuid(id))
      .where('asset.deletedAt', 'is', null)
      .where('asset.visibility', 'in', [AssetVisibility.Archive, AssetVisibility.Timeline])
      .executeTakeFirst();
    if (!row) {
      return;
    }
    const { motionReadable, ...asset } = row;
    return { ...asset, livePhotoVideoId: motionReadable ? asset.livePhotoVideoId : null };
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async deleteAll(ownerId: string): Promise<void> {
    await this.db.deleteFrom('asset').where('ownerId', '=', ownerId).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.STRING] })
  getByLibraryIdAndOriginalPath(libraryId: string, originalPath: string) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .where('libraryId', '=', asUuid(libraryId))
      .where('originalPath', '=', originalPath)
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getLivePhotoCount(motionId: string, db: Kysely<DB> = this.db): Promise<number> {
    const [{ count }] = await db
      .selectFrom('asset')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('livePhotoVideoId', '=', asUuid(motionId))
      .execute();
    return count;
  }

  @GenerateSql()
  getFileSamples() {
    return this.db.selectFrom('asset_file').select(['assetId', 'path']).limit(sql.lit(3)).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getForCopy(id: string) {
    return this.db
      .selectFrom('asset')
      .select(['id', 'stackId', 'originalPath', 'isFavorite'])
      .select(withFiles)
      .where('id', '=', asUuid(id))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getById(
    id: string,
    { exifInfo, faces, files, library, owner, smartSearch, stack, tags, edits }: GetByIdsRelations = {},
  ) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .where('asset.id', '=', asUuid(id))
      .$if(!!exifInfo, withExif)
      .$if(!!faces, (qb) =>
        qb
          .select(faces?.person ? withFacesAndPeople({ viewingUserId: faces.viewingUserId! }) : withFaces)
          .$narrowType<{ faces: NotNull }>(),
      )
      .$if(!!library, (qb) => qb.select(withLibrary))
      .$if(!!owner, (qb) => qb.select(withOwner))
      .$if(!!smartSearch, withSmartSearch)
      .$if(!!stack, (qb) =>
        qb
          .leftJoin('stack', 'stack.id', 'asset.stackId')
          .$if(!stack!.assets, (qb) =>
            qb.select((eb) => eb.fn.toJson(eb.table('stack')).$castTo<Stack | null>().as('stack')),
          )
          .$if(!!stack!.assets, (qb) =>
            qb
              .leftJoinLateral(
                (eb) =>
                  eb
                    .selectFrom('asset as stacked')
                    .selectAll('stack')
                    .select(
                      sql<
                        ShallowDehydrateObject<Selectable<AssetTable>>[]
                      >`array_agg(to_json(stacked) ORDER BY stacked."fileCreatedAt" ASC)`.as('assets'),
                    )
                    .whereRef('stacked.stackId', '=', 'stack.id')
                    .whereRef('stacked.id', '!=', 'stack.primaryAssetId')
                    .where('stacked.deletedAt', 'is', null)
                    .where('stacked.visibility', '=', AssetVisibility.Timeline)
                    .groupBy('stack.id')
                    .as('stacked_assets'),
                (join) => join.on('stack.id', 'is not', null),
              )
              .select((eb) => eb.fn.toJson(eb.table('stacked_assets')).as('stack')),
          ),
      )
      .$if(!!files, (qb) => qb.select(withFiles))
      .$if(!!tags, (qb) => qb.select(withTags))
      .$if(!!edits, (qb) => qb.select(withEdits))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [[DummyValue.UUID], {}] })
  @Chunked()
  async updateAll(ids: string[], options: Updateable<AssetTable>): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.db.updateTable('asset').set(options).where('id', '=', anyUuid(ids)).execute();
  }

  async updateByLibraryId(libraryId: string, options: Updateable<AssetTable>): Promise<void> {
    await this.db.updateTable('asset').set(options).where('libraryId', '=', asUuid(libraryId)).execute();
  }

  async update(asset: Updateable<AssetTable> & { id: string }, db: Kysely<DB> = this.db) {
    const value = omitBy(asset, isUndefined);
    delete value.id;
    if (!isEmpty(value)) {
      return db
        .with('asset', (qb) => qb.updateTable('asset').set(asset).where('id', '=', asUuid(asset.id)).returningAll())
        .selectFrom('asset')
        .selectAll('asset')
        .$call(withExif)
        .$call((qb) => qb.select(withFaces))
        .$call((qb) => qb.select(withEdits))
        .executeTakeFirst();
    }

    return this.getById(asset.id, { exifInfo: true, faces: {}, edits: true });
  }

  /**
  Deletes the photo row. With `files`, their paths are recorded in the same transaction (family fork: they stay
  in family_pending_file_deletion until the files are really gone, and the nightly job retries them), and with
  `refund` the owner's quota is credited in it too, so a crash never leaves a deleted row with its file or its
  quota behind. With `releaseMotion` the fate of the video the photo linked to is decided in the same
  transaction, under that video's row lock, so two photos letting go of it at once cannot both miss the other.
  Returns whether the photo was deleted and what became of its video.
  */
  async remove(
    asset: { id: string },
    options?: {
      files?: string[];
      refund?: { userId: string; bytes: number };
      /** a motion video goes only if no still points at it, checked under the video's row lock (see lockMotion) */
      onlyIfUnreferenced?: boolean;
      releaseMotion?: { motionId: string; stillOwnerId: string };
    },
  ): Promise<{ removed: boolean; motion?: OrphanFate }> {
    const files = [...new Set((options?.files ?? []).filter(Boolean))];
    const refund = options?.refund;
    if (files.length === 0 && !refund?.bytes && !options?.onlyIfUnreferenced && !options?.releaseMotion) {
      await this.db.deleteFrom('asset').where('id', '=', asUuid(asset.id)).execute();
      return { removed: true };
    }

    return this.db.transaction().execute(async (trx) => {
      // the lock order is always the owner's row, then the video's row (an upload takes the uploader's row, then
      // the video it links to), so a cascade delete and an upload of the same Live Photo cannot deadlock. The
      // owner's row is also locked before the photo goes, so a usage recount (UserRepository.syncUsage) sees the
      // photo and the refund together or neither
      if (refund?.bytes) {
        await trx.selectFrom('user').select('id').where('id', '=', asUuid(refund.userId)).forUpdate().execute();
      }
      if (options?.onlyIfUnreferenced) {
        await this.lockMotion(asset.id, trx);
        if ((await this.getLivePhotoCount(asset.id, trx)) > 0) {
          return { removed: false };
        }
      }
      if (options?.releaseMotion) {
        await this.lockMotion(options.releaseMotion.motionId, trx);
      }
      const deleted = await trx.deleteFrom('asset').where('id', '=', asUuid(asset.id)).executeTakeFirst();
      if (files.length > 0) {
        await trx
          .insertInto('family_pending_file_deletion')
          .values(files.map((path) => ({ path, assetId: asset.id })))
          .onConflict((oc) => oc.column('path').doNothing())
          .execute();
      }
      if (refund?.bytes && Number(deleted.numDeletedRows) > 0) {
        await trx
          .updateTable('user')
          .set({ quotaUsageInBytes: sql`"quotaUsageInBytes" - ${refund.bytes}`, updatedAt: new Date() })
          .where('id', '=', asUuid(refund.userId))
          .where('user.deletedAt', 'is', null)
          .execute();
      }
      const motion = options?.releaseMotion
        ? await this.orphanFate(trx, options.releaseMotion.motionId, options.releaseMotion.stillOwnerId, 'cascade')
        : undefined;
      return { removed: true, motion };
    });
  }

  /**
  Family fork: a video that photos link to (a Live Photo's motion) is changed only under its row lock, so linking
  a photo to it and deciding what happens to it when the last photo lets go never interleave. Returns the row, or
  undefined when it is gone.
  */
  private lockMotion(motionId: string, db: Kysely<DB>) {
    return db
      .selectFrom('asset')
      .select(['id', 'ownerId', 'type', 'visibility', 'deletedAt'])
      .where('id', '=', asUuid(motionId))
      .forUpdate()
      .executeTakeFirst();
  }

  /** Locks the video, checks it can be linked and hides it. True when this call hid it. */
  async hideMotionForLink(motionId: string, db?: Kysely<DB>): Promise<boolean> {
    if (!db) {
      return this.db.transaction().execute((trx) => this.hideMotionForLink(motionId, trx));
    }
    const motion = await this.lockMotion(motionId, db);
    if (!motion || motion.deletedAt) {
      throw new BadRequestException('Live photo video not found');
    }
    if (motion.type !== AssetType.Video) {
      throw new BadRequestException('Live photo video must be a video');
    }
    if (motion.visibility !== AssetVisibility.Timeline) {
      return false;
    }
    await db
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Hidden })
      .where('id', '=', asUuid(motionId))
      .execute();
    return true;
  }

  /** Links a photo to its motion video (hiding the video) and saves the photo's other changes, as one step. */
  async linkMotion(update: Updateable<AssetTable> & { id: string }, motionId: string) {
    return this.db.transaction().execute(async (trx) => {
      const hidden = await this.hideMotionForLink(motionId, trx);
      const asset = await this.update(update, trx);
      return { asset, hidden };
    });
  }

  /**
  What becomes of a video that a photo just let go of (deleted, unlinked or linked elsewhere), decided in the
  caller's transaction with the video's row locked and the references counted again. Nothing links to it any more:
  the photo owner's own video is `cascade` (delete it, for a deleted photo) or `shown` again (for an unlink); another
  member's goes to its owner's trash (`trashed`); `keep` means a photo still links to it, or it is not a hidden half.
  */
  private async orphanFate(
    trx: Kysely<DB>,
    motionId: string,
    stillOwnerId: string,
    onOwn: 'cascade' | { show: AssetVisibility },
  ): Promise<OrphanFate> {
    const motion = await this.lockMotion(motionId, trx);
    if ((await this.getLivePhotoCount(motionId, trx)) > 0) {
      return { fate: 'keep' };
    }
    if (!motion) {
      return onOwn === 'cascade' ? { fate: 'cascade' } : { fate: 'keep' };
    }
    if (motion.ownerId === stillOwnerId) {
      if (onOwn === 'cascade') {
        return { fate: 'cascade' };
      }
      await trx.updateTable('asset').set({ visibility: onOwn.show }).where('id', '=', asUuid(motionId)).execute();
      return { fate: 'shown', ownerId: motion.ownerId };
    }
    if (motion.visibility !== AssetVisibility.Hidden || motion.deletedAt) {
      return { fate: 'keep' };
    }
    // it goes to its owner's trash (visible there, so it can be restored, and purged on the normal schedule)
    await trx
      .updateTable('asset')
      .set({ visibility: AssetVisibility.Timeline, deletedAt: new Date(), status: AssetStatus.Trashed })
      .where('id', '=', asUuid(motionId))
      .execute();
    return { fate: 'trashed', ownerId: motion.ownerId };
  }

  /**
  Saves a photo whose Live Photo video changes (linked, unlinked or linked to another one), and decides the old
  video's fate in the same transaction: both videos are locked in a fixed order, the new one is hidden, and an old
  one nothing links to any more is shown again (the photo owner's) or goes to its owner's trash (another member's).
  */
  async updateWithMotion(
    update: Updateable<AssetTable> & { id: string },
    change: {
      motionId?: string | null;
      previousMotionId?: string | null;
      stillOwnerId: string;
      restoreVisibility: AssetVisibility;
    },
  ) {
    return this.db.transaction().execute(async (trx) => {
      const ids = [...new Set([change.motionId, change.previousMotionId].filter((id): id is string => !!id))].sort();
      for (const id of ids) {
        await this.lockMotion(id, trx);
      }
      const hidden = change.motionId ? await this.hideMotionForLink(change.motionId, trx) : false;
      const asset = await this.update(update, trx);
      const orphan =
        change.previousMotionId && change.previousMotionId !== change.motionId
          ? await this.orphanFate(trx, change.previousMotionId, change.stillOwnerId, {
              show: change.restoreVisibility,
            })
          : undefined;
      return { asset, hidden, orphan };
    });
  }

  /**
  Photos stored since `since` whose metadata extraction never finished (the upload committed, then the queue was
  down). Only recent ones: a file whose extraction keeps failing is dropped from the retry once it is older.
  */
  @GenerateSql({ params: [DummyValue.DATE, DummyValue.NUMBER] })
  async getRecentWithoutMetadata(since: Date, limit: number): Promise<string[]> {
    const rows = await this.db
      .selectFrom('asset')
      .leftJoin('asset_job_status', 'asset_job_status.assetId', 'asset.id')
      .select('asset.id')
      .where('asset.createdAt', '>=', since)
      .where('asset.deletedAt', 'is', null)
      .where('asset.libraryId', 'is', null)
      .where('asset_job_status.metadataExtractedAt', 'is', null)
      .orderBy('asset.createdAt')
      .limit(limit)
      .execute();
    return rows.map(({ id }) => id);
  }

  /** Files still to delete, the ones tried longest ago first; a file that failed too often is left alone. */
  @GenerateSql({ params: [DummyValue.NUMBER] })
  async getPendingFileDeletions(limit: number): Promise<string[]> {
    const rows = await this.db
      .selectFrom('family_pending_file_deletion')
      .select('path')
      .where('attempts', '<', MAX_FILE_DELETION_ATTEMPTS)
      .orderBy(sql`"lastAttemptAt" asc nulls first`)
      .orderBy('createdAt')
      .limit(limit)
      .execute();
    return rows.map(({ path }) => path);
  }

  /**
  Records whose file a live photo now uses (a new photo took the same path after the old one was deleted) are
  dropped without deleting anything; returns those paths.
  */
  async dropReferencedPendingFileDeletions(paths: string[]): Promise<string[]> {
    if (paths.length === 0) {
      return [];
    }
    const rows = await this.db
      .deleteFrom('family_pending_file_deletion')
      .where('path', 'in', paths)
      .where((eb) =>
        eb.or([
          eb.exists(
            eb
              .selectFrom('asset')
              .select(sql.lit(1).as('one'))
              .whereRef('asset.originalPath', '=', 'family_pending_file_deletion.path'),
          ),
          eb.exists(
            eb
              .selectFrom('asset_file')
              .select(sql.lit(1).as('one'))
              .whereRef('asset_file.path', '=', 'family_pending_file_deletion.path'),
          ),
        ]),
      )
      .returning('path')
      .execute();
    return rows.map(({ path }) => path);
  }

  /** True when any photo's original or file (sidecar, thumbnail, encoded video) is at this path. */
  async isFileReferenced(path: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('asset')
      .select('asset.id')
      .where('asset.originalPath', '=', path)
      .unionAll(this.db.selectFrom('asset_file').select('asset_file.assetId as id').where('asset_file.path', '=', path))
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }

  /** Forget files that are deleted from disk (or were never there). */
  async clearPendingFileDeletions(paths: string[]): Promise<void> {
    if (paths.length === 0) {
      return;
    }
    await this.db.deleteFrom('family_pending_file_deletion').where('path', 'in', paths).execute();
  }

  /** Counts a failed delete for each file; returns those that have now used up their attempts. */
  async recordFailedFileDeletions(paths: string[]): Promise<string[]> {
    if (paths.length === 0) {
      return [];
    }
    const rows = await this.db
      .updateTable('family_pending_file_deletion')
      .set({ attempts: sql`"attempts" + 1`, lastAttemptAt: new Date() })
      .where('path', 'in', paths)
      .returning(['path', 'attempts'])
      .execute();
    return rows.filter(({ attempts }) => attempts >= MAX_FILE_DELETION_ATTEMPTS).map(({ path }) => path);
  }

  @GenerateSql({ params: [{ ownerId: DummyValue.UUID, libraryId: DummyValue.UUID, checksum: DummyValue.BUFFER }] })
  getByChecksum({ ownerId, libraryId, checksum }: AssetGetByChecksumOptions) {
    return this.db
      .selectFrom('asset')
      .selectAll('asset')
      .where('ownerId', '=', asUuid(ownerId))
      .where('checksum', '=', checksum)
      .$call((qb) => (libraryId ? qb.where('libraryId', '=', asUuid(libraryId)) : qb.where('libraryId', 'is', null)))
      .limit(1)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.BUFFER]] })
  getByChecksums(userId: string, checksums: Buffer[]) {
    return this.db
      .selectFrom('asset')
      .select(['id', 'checksum', 'deletedAt'])
      .where('ownerId', '=', asUuid(userId))
      .where('checksum', 'in', checksums)
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.BUFFER] })
  async getUploadAssetIdByChecksum(ownerId: string, checksum: Buffer): Promise<string | undefined> {
    const asset = await this.db
      .selectFrom('asset')
      .select('id')
      .where('ownerId', '=', asUuid(ownerId))
      .where('checksum', '=', checksum)
      .where('libraryId', 'is', null)
      .limit(1)
      .executeTakeFirst();

    return asset?.id;
  }

  findLivePhotoMatch(options: LivePhotoSearchOptions) {
    const { ownerId, libraryId, otherAssetId, livePhotoCID, type } = options;
    return this.db
      .selectFrom('asset')
      .select(['asset.id', 'asset.ownerId'])
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .where('id', '!=', asUuid(otherAssetId))
      .where('ownerId', '=', asUuid(ownerId))
      .$call((qb) => (libraryId ? qb.where('libraryId', '=', asUuid(libraryId)) : qb.where('libraryId', 'is', null)))
      .where('type', '=', type)
      .where('asset_exif.livePhotoCID', '=', livePhotoCID)
      .limit(1)
      .executeTakeFirst();
  }

  getStatistics(
    ownerIds: string[],
    viewingUserId: string,
    { visibility, isFavorite, isTrashed }: AssetStatsOptions,
  ): Promise<AssetStats> {
    return this.db
      .selectFrom('asset')
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Audio).as(AssetType.Audio))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Image).as(AssetType.Image))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Video).as(AssetType.Video))
      .select((eb) => eb.fn.countAll<number>().filterWhere('type', '=', AssetType.Other).as(AssetType.Other))
      .where('ownerId', '=', anyUuid(ownerIds))
      .$if(visibility === undefined, withDefaultVisibility)
      .$if(!!visibility, (qb) => qb.where('asset.visibility', '=', visibility!))
      .$if(isFavorite !== undefined, (qb) => qb.where((eb) => eb(isFavoriteOf(eb, viewingUserId), '=', isFavorite!)))
      .$if(!!isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
      .where('deletedAt', isTrashed ? 'is not' : 'is', null)
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({
    params: [DummyValue.UUID, { from: DummyValue.DATE, to: DummyValue.DATE, type: CalendarHeatmapType.Upload }],
  })
  getCalendarHeatmap(ownerId: string, dto: { from: Date; to: Date; type: CalendarHeatmapType }) {
    const dateColumns: Record<CalendarHeatmapType, { order: AssetOrderBy; column: 'createdAt' | 'localDateTime' }> = {
      [CalendarHeatmapType.Upload]: { order: AssetOrderBy.CreatedAt, column: 'createdAt' },
      [CalendarHeatmapType.Taken]: { order: AssetOrderBy.TakenAt, column: 'localDateTime' },
    } as const;

    const { order, column } = dateColumns[dto.type];

    const date = truncatedDate<Date>(order, 'DAY');

    return this.db
      .selectFrom('asset')
      .select(date.as('date'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('ownerId', '=', asUuid(ownerId))
      .where(column, '>=', dto.from)
      .where(column, '<', dto.to)
      .where('deletedAt', 'is', null)
      .groupBy(date)
      .orderBy('date', 'asc')
      .execute();
  }

  @GenerateSql({ params: [{}, { user: { id: DummyValue.UUID } }] })
  async getTimeBuckets(options: TimeBucketOptions, auth: AuthDto): Promise<TimeBucketItem[]> {
    return this.db
      .with('asset', (qb) =>
        qb
          .selectFrom('asset')
          .select(truncatedDate<Date>(options.orderBy).as('timeBucket'))
          .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
          .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
          .$if(!!options.bbox, (qb) => {
            const bbox = options.bbox!;
            const circle = getBoundingCircle(bbox);

            const withBoundingCircle = qb
              .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
              .where(
                sql`earth_box(ll_to_earth_public(${circle.centerLatitude}, ${circle.centerLongitude}), ${circle.radius})`,
                '@>',
                sql`ll_to_earth_public(asset_exif.latitude, asset_exif.longitude)`,
              );

            return withBoundingBox(withBoundingCircle, bbox);
          })
          .$if(options.visibility === undefined, withDefaultVisibility)
          .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
          .$if(!!options.albumId, (qb) =>
            qb
              .innerJoin('album_asset', 'asset.id', 'album_asset.assetId')
              .where('album_asset.albumId', '=', asUuid(options.albumId!)),
          )
          .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
          .$if(!!options.withStacked, (qb) =>
            qb
              .leftJoin('stack', (join) =>
                join.onRef('stack.id', '=', 'asset.stackId').onRef('stack.primaryAssetId', '=', 'asset.id'),
              )
              .where((eb) => eb.or([eb('asset.stackId', 'is', null), eb(eb.table('stack'), 'is not', null)])),
          )
          .$if(!!options.userIds, (qb) =>
            qb.where((eb) => {
              const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
              // family fork: Trash, Archive, Hidden and Locked lists are the uploader's alone; no album widens them
              return options.personId && !isPersonalTimeline(options)
                ? eb.or([isOwner, inSharedAlbum(auth.user.id, 'asset.id')])
                : isOwner;
            }),
          )
          .$if(options.isFavorite !== undefined, (qb) =>
            qb.where((eb) => eb(isFavoriteOf(eb, auth.user.id), '=', options.isFavorite!)),
          )
          .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
          .$if(options.isDuplicate !== undefined, (qb) =>
            qb.where('asset.duplicateId', options.isDuplicate ? 'is not' : 'is', null),
          )
          .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!)),
      )
      .selectFrom('asset')
      .select(sql<string>`("timeBucket" AT TIME ZONE 'UTC')::date::text`.as('timeBucket'))
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .groupBy('timeBucket')
      .orderBy('timeBucket', options.order ?? 'desc')
      .execute() as any as Promise<TimeBucketItem[]>;
  }

  @GenerateSql({
    params: [DummyValue.TIME_BUCKET, { withStacked: true }, { user: { id: DummyValue.UUID } }],
  })
  getTimeBucket(timeBucket: string, options: TimeBucketOptions, auth: AuthDto) {
    const order = options.order ?? 'desc';
    const bucket = timeBucket.replace(/^[+-]/, '');
    const query = this.db
      .with('cte', (qb) =>
        qb
          .selectFrom('asset')
          .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
          .select((eb) => [
            'asset.duration',
            'asset.id',
            'asset.visibility',
            // family fork: the signed-in member's own favorite
            isFavoriteOf(eb, auth.user.id).as('isFavorite'),
            sql`asset.type = 'IMAGE'`.as('isImage'),
            sql`asset."deletedAt" is not null`.as('isTrashed'),
            // family fork: when it was trashed, for the days a trashed photo has left (the app's Trash)
            'asset.deletedAt',
            // family fork: really in the trash; an offline external-library photo also has a deletedAt (the app's Trash)
            sql<boolean>`asset."status" = ${AssetStatus.Trashed}`.as('inTrash'),
            // family fork: the motion file's id only while that file is live and not Locked (its owner always)
            readableMotionId(auth.user.id),
            sql`extract(epoch from (asset."localDateTime" AT TIME ZONE 'UTC' - asset."fileCreatedAt" at time zone 'UTC'))::real / 3600`.as(
              'localOffsetHours',
            ),
            'asset.ownerId',
            'asset.status',
            sql`asset."fileCreatedAt" at time zone 'utc'`.as('fileCreatedAt'),
            sql`asset."createdAt" at time zone 'utc'`.as('createdAt'),
            eb.fn('encode', ['asset.thumbhash', sql.lit('base64')]).as('thumbhash'),
            'asset_exif.projectionType',
            eb.fn
              .coalesce(
                eb
                  .case()
                  .when(sql`asset."height" = 0 or asset."width" = 0`)
                  .then(eb.lit(1))
                  .else(sql`round(asset."width"::numeric / asset."height"::numeric, 3)`)
                  .end(),
                eb.lit(1),
              )
              .as('ratio'),
          ])
          .$if(!isMetadataHidden(auth), (qb) => qb.select(['asset_exif.city', 'asset_exif.country']))
          .$if(!!options.withCoordinates, (qb) => qb.select(['asset_exif.latitude', 'asset_exif.longitude']))
          .where('asset.deletedAt', options.isTrashed ? 'is not' : 'is', null)
          .$if(options.visibility === undefined, withDefaultVisibility)
          .$if(!!options.visibility, (qb) => qb.where('asset.visibility', '=', options.visibility!))
          .$if(!!options.bbox, (qb) => {
            const bbox = options.bbox!;
            const circle = getBoundingCircle(bbox);

            const withBoundingCircle = qb.where(
              sql`earth_box(ll_to_earth_public(${circle.centerLatitude}, ${circle.centerLongitude}), ${circle.radius})`,
              '@>',
              sql`ll_to_earth_public(asset_exif.latitude, asset_exif.longitude)`,
            );

            return withBoundingBox(withBoundingCircle, bbox);
          })
          .$if(options.orderBy === AssetOrderBy.CreatedAt, (qb) =>
            qb
              .where('asset.createdAt', '>=', sql<Date>`${bucket}::timestamp AT TIME ZONE 'UTC'`)
              .where('asset.createdAt', '<', sql<Date>`(${bucket}::timestamp + interval '1 month') AT TIME ZONE 'UTC'`),
          )
          .$if(options.orderBy !== AssetOrderBy.CreatedAt, (qb) =>
            qb.where(truncatedDate(options.orderBy), '=', bucket),
          )
          .$if(!!options.albumId, (qb) =>
            qb.where((eb) =>
              eb.exists(
                eb
                  .selectFrom('album_asset')
                  .whereRef('album_asset.assetId', '=', 'asset.id')
                  .where('album_asset.albumId', '=', asUuid(options.albumId!)),
              ),
            ),
          )
          .$if(!!options.personId, (qb) => hasPeople(qb, [options.personId!]))
          .$if(!!options.userIds, (qb) =>
            qb.where((eb) => {
              const isOwner = eb('asset.ownerId', '=', anyUuid(options.userIds!));
              // family fork: Trash, Archive, Hidden and Locked lists are the uploader's alone; no album widens them
              return options.personId && !isPersonalTimeline(options)
                ? eb.or([isOwner, inSharedAlbum(auth.user.id, 'asset.id')])
                : isOwner;
            }),
          )
          .$if(options.isFavorite !== undefined, (qb) =>
            qb.where((eb) => eb(isFavoriteOf(eb, auth.user.id), '=', options.isFavorite!)),
          )
          .$if(!!options.withStacked, (qb) =>
            qb
              .where((eb) =>
                eb.not(
                  eb.exists(
                    eb
                      .selectFrom('stack')
                      .whereRef('stack.id', '=', 'asset.stackId')
                      .whereRef('stack.primaryAssetId', '!=', 'asset.id'),
                  ),
                ),
              )
              .leftJoinLateral(
                (eb) =>
                  eb
                    .selectFrom('asset as stacked')
                    .select(sql`array[stacked."stackId"::text, count('stacked')::text]`.as('stack'))
                    .whereRef('stacked.stackId', '=', 'asset.stackId')
                    .where('stacked.deletedAt', 'is', null)
                    .where('stacked.visibility', '=', AssetVisibility.Timeline)
                    .groupBy('stacked.stackId')
                    .as('stacked_assets'),
                (join) => join.onTrue(),
              )
              .select('stack'),
          )
          .$if(!!options.assetType, (qb) => qb.where('asset.type', '=', options.assetType!))
          .$if(options.isDuplicate !== undefined, (qb) =>
            qb.where('asset.duplicateId', options.isDuplicate ? 'is not' : 'is', null),
          )
          .$if(!!options.isTrashed, (qb) => qb.where('asset.status', '!=', AssetStatus.Deleted))
          .$if(!!options.tagId, (qb) => withTagId(qb, options.tagId!))
          .orderBy(
            options.orderBy === AssetOrderBy.CreatedAt
              ? sql`"createdAt"`
              : sql`(asset."localDateTime" AT TIME ZONE 'UTC')::date`,
            order,
          )
          .orderBy('asset.fileCreatedAt', order)
          .orderBy('asset.originalFileName', order),
      )
      .with('agg', (qb) =>
        qb
          .selectFrom('cte')
          .select((eb) => [
            eb.fn.coalesce(eb.fn('array_agg', ['duration']), sql.lit('{}')).as('duration'),
            eb.fn.coalesce(eb.fn('array_agg', ['id']), sql.lit('{}')).as('id'),
            eb.fn.coalesce(eb.fn('array_agg', ['visibility']), sql.lit('{}')).as('visibility'),
            eb.fn.coalesce(eb.fn('array_agg', ['isFavorite']), sql.lit('{}')).as('isFavorite'),
            eb.fn.coalesce(eb.fn('array_agg', ['isImage']), sql.lit('{}')).as('isImage'),
            // TODO: isTrashed is redundant as it will always be all true or false depending on the options
            eb.fn.coalesce(eb.fn('array_agg', ['isTrashed']), sql.lit('{}')).as('isTrashed'),
            eb.fn.coalesce(eb.fn('array_agg', ['livePhotoVideoId']), sql.lit('{}')).as('livePhotoVideoId'),
            eb.fn.coalesce(eb.fn('array_agg', ['fileCreatedAt']), sql.lit('{}')).as('fileCreatedAt'),
            eb.fn.coalesce(eb.fn('array_agg', ['localOffsetHours']), sql.lit('{}')).as('localOffsetHours'),
            eb.fn.coalesce(eb.fn('array_agg', ['createdAt']), sql.lit('{}')).as('createdAt'),
            eb.fn.coalesce(eb.fn('array_agg', ['ownerId']), sql.lit('{}')).as('ownerId'),
            eb.fn.coalesce(eb.fn('array_agg', ['projectionType']), sql.lit('{}')).as('projectionType'),
            eb.fn.coalesce(eb.fn('array_agg', ['ratio']), sql.lit('{}')).as('ratio'),
            eb.fn.coalesce(eb.fn('array_agg', ['status']), sql.lit('{}')).as('status'),
            eb.fn.coalesce(eb.fn('array_agg', ['thumbhash']), sql.lit('{}')).as('thumbhash'),
          ])
          .$if(!isMetadataHidden(auth), (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['city']), sql.lit('{}')).as('city'),
              eb.fn.coalesce(eb.fn('array_agg', ['country']), sql.lit('{}')).as('country'),
            ]),
          )
          // family fork: the trash's dates, only when the trash is asked for
          .$if(!!options.isTrashed, (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['deletedAt']), sql.lit('{}')).as('deletedAt'),
              eb.fn.coalesce(eb.fn('array_agg', ['inTrash']), sql.lit('{}')).as('inTrash'),
            ]),
          )
          .$if(!!options.withCoordinates, (qb) =>
            qb.select((eb) => [
              eb.fn.coalesce(eb.fn('array_agg', ['latitude']), sql.lit('{}')).as('latitude'),
              eb.fn.coalesce(eb.fn('array_agg', ['longitude']), sql.lit('{}')).as('longitude'),
            ]),
          )
          .$if(!!options.withStacked, (qb) =>
            qb.select((eb) => eb.fn.coalesce(eb.fn('json_agg', ['stack']), sql.lit('[]')).as('stack')),
          ),
      )
      .selectFrom('agg')
      .select(sql<string>`to_json(agg)::text`.as('assets'));

    return query.executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [[DummyValue.UUID], { minAssetsPerField: 5, maxFields: 12 }] })
  async getAssetIdByCity(ownerIds: string[], { minAssetsPerField, maxFields }: AssetExploreFieldOptions) {
    const items = await this.db
      .with('cities', (qb) =>
        qb
          .selectFrom('asset_exif')
          .select('city')
          .where('city', 'is not', null)
          .groupBy('city')
          .having((eb) => eb.fn('count', [eb.ref('assetId')]), '>=', minAssetsPerField),
      )
      .selectFrom('asset')
      .innerJoin('asset_exif', 'asset.id', 'asset_exif.assetId')
      .innerJoin('cities', 'asset_exif.city', 'cities.city')
      .distinctOn('asset_exif.city')
      .select(['assetId as data', 'asset_exif.city as value'])
      .$narrowType<{ value: NotNull }>()
      .where('ownerId', '=', anyUuid(ownerIds))
      .where('visibility', '=', AssetVisibility.Timeline)
      .where('type', '=', AssetType.Image)
      .where('deletedAt', 'is', null)
      .limit(maxFields)
      .execute();

    return { fieldName: 'exifInfo.city', items };
  }

  @GenerateSql({ params: [[DummyValue.UUID], 12] })
  async getRecentlyCreatedAssetIds(ownerIds: string[], maxAssets: number) {
    const items = await this.db
      .selectFrom('asset')
      .select(['id as data', 'createdAt as value'])
      .where('ownerId', '=', anyUuid(ownerIds))
      .where('asset.visibility', '=', AssetVisibility.Timeline)
      .where('type', '=', AssetType.Image)
      .where('deletedAt', 'is', null)
      .orderBy('value', 'desc')
      .limit(maxAssets)
      .execute();

    return { fieldName: 'createdAt', items };
  }

  async upsertFile(
    file: Pick<
      Insertable<AssetFileTable>,
      'assetId' | 'path' | 'type' | 'isEdited' | 'isProgressive' | 'isTransparent'
    >,
    db: Kysely<DB> = this.db,
  ): Promise<void> {
    await db
      .insertInto('asset_file')
      .values(file)
      .onConflict((oc) =>
        oc.columns(['assetId', 'type', 'isEdited']).doUpdateSet((eb) => ({
          path: eb.ref('excluded.path'),
        })),
      )
      .execute();
  }

  async upsertFiles(
    files: Pick<
      Insertable<AssetFileTable>,
      'assetId' | 'path' | 'type' | 'isEdited' | 'isProgressive' | 'isTransparent'
    >[],
  ): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.db
      .insertInto('asset_file')
      .values(files)
      .onConflict((oc) =>
        oc.columns(['assetId', 'type', 'isEdited']).doUpdateSet((eb) => ({
          path: eb.ref('excluded.path'),
          isProgressive: eb.ref('excluded.isProgressive'),
          isTransparent: eb.ref('excluded.isTransparent'),
        })),
      )
      .execute();
  }

  async deleteFile({
    assetId,
    type,
    edited,
  }: {
    assetId: string;
    type: AssetFileType;
    edited?: boolean;
  }): Promise<void> {
    await this.db
      .deleteFrom('asset_file')
      .where('assetId', '=', asUuid(assetId))
      .where('type', '=', type)
      .$if(edited !== undefined, (qb) => qb.where('isEdited', '=', edited!))
      .execute();
  }

  async deleteFiles(files: Pick<Selectable<AssetFileTable>, 'id'>[]): Promise<void> {
    if (files.length === 0) {
      return;
    }

    await this.db
      .deleteFrom('asset_file')
      .where('id', '=', anyUuid(files.map((file) => file.id)))
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, () => true] })
  detectOfflineExternalAssets(libraryId: string, isInLibrary: (originalPath: string) => boolean): Promise<number> {
    // read and write on one connection, so concurrent library scans can't deadlock on the pool
    return this.db.transaction().execute(async (trx) => {
      const query = trx
        .selectFrom('asset')
        .select(['asset.id', 'asset.originalPath'])
        .where('asset.libraryId', '=', asUuid(libraryId))
        .where('asset.isOffline', '=', false)
        .where('asset.isExternal', '=', true);
      await sql`declare offline_check no scroll cursor for ${query}`.execute(trx);

      const fetchBatch = async () => {
        const { rows } = await sql<{ id: string; originalPath: string }>`
          fetch ${sql.lit(JOBS_LIBRARY_PAGINATION_SIZE)} from offline_check
        `.execute(trx);
        return rows;
      };

      const deletedAt = new Date();
      let count = 0;
      for (let rows = await fetchBatch(); rows.length > 0; rows = await fetchBatch()) {
        const ids = rows.filter(({ originalPath }) => !isInLibrary(originalPath)).map(({ id }) => id);
        if (ids.length === 0) {
          continue;
        }

        // a concurrent check of the same library may have offlined these rows after the cursor was declared
        const { numUpdatedRows } = await trx
          .updateTable('asset')
          .set({ isOffline: true, deletedAt })
          .where('id', '=', anyUuid(ids))
          .where('isOffline', '=', false)
          .executeTakeFirst();
        count += Number(numUpdatedRows);
      }

      return count;
    });
  }

  @GenerateSql({ params: [DummyValue.UUID, [DummyValue.STRING]] })
  async filterNewExternalAssetPaths(libraryId: string, paths: string[]): Promise<string[]> {
    const result = await this.db
      .selectFrom(unnest(paths).as('path'))
      .select('path')
      .where((eb) =>
        eb.not(
          eb.exists(
            this.db
              .selectFrom('asset')
              .select('originalPath')
              .whereRef('asset.originalPath', '=', eb.ref('path'))
              .where('libraryId', '=', asUuid(libraryId))
              .where('isExternal', '=', true),
          ),
        ),
      )
      .execute();

    return result.map((row) => row.path as string);
  }

  async getLibraryAssetCount(libraryId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('asset')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('libraryId', '=', asUuid(libraryId))
      .executeTakeFirstOrThrow();

    return count;
  }

  private buildGetForOriginal(ids: string[], isEdited: boolean) {
    return this.db
      .selectFrom('asset')
      .select('asset.id')
      .select('originalFileName')
      .where('asset.id', 'in', ids)
      .$if(isEdited, (qb) =>
        qb
          .leftJoin('asset_file', (join) =>
            join
              .onRef('asset.id', '=', 'asset_file.assetId')
              .on('asset_file.isEdited', '=', true)
              .on('asset_file.type', '=', AssetFileType.FullSize),
          )
          .select('asset_file.path as editedPath'),
      )
      .select('originalPath');
  }

  @GenerateSql({ params: [DummyValue.UUID, true] })
  getForOriginal(id: string, isEdited: boolean) {
    return this.buildGetForOriginal([id], isEdited).executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [[DummyValue.UUID], true] })
  getForOriginals(ids: string[], isEdited: boolean) {
    return this.buildGetForOriginal(ids, isEdited).execute();
  }

  @GenerateSql({ params: [DummyValue.UUID, AssetFileType.Preview, true] })
  async getForThumbnail(id: string, type: AssetFileType, isEdited: boolean) {
    return this.db
      .selectFrom('asset')
      .where('asset.id', '=', id)
      .leftJoin('asset_file', (join) =>
        join.onRef('asset.id', '=', 'asset_file.assetId').on('asset_file.type', '=', type),
      )
      .select(['asset.originalPath', 'asset.originalFileName', 'asset_file.path as path'])
      .orderBy('asset_file.isEdited', isEdited ? 'desc' : 'asc')
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForVideo(id: string) {
    return this.db
      .selectFrom('asset')
      .select(['asset.originalPath'])
      .select((eb) => withFilePath(eb, AssetFileType.EncodedVideo).as('encodedVideoPath'))
      .where('asset.id', '=', id)
      .where('asset.type', '=', AssetType.Video)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForOcr(id: string) {
    return this.db
      .selectFrom('asset')
      .where('asset.id', '=', id)
      .select(withEdits)
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .select(['asset_exif.exifImageWidth', 'asset_exif.exifImageHeight', 'asset_exif.orientation'])
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForEdit(id: string) {
    return this.db
      .selectFrom('asset')
      .select(['asset.type', 'asset.livePhotoVideoId', 'asset.originalPath', 'asset.originalFileName'])
      .where('asset.id', '=', id)
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .select([
        'asset_exif.exifImageWidth',
        'asset_exif.exifImageHeight',
        'asset_exif.orientation',
        'asset_exif.projectionType',
      ])
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForMetadataExtractionTags(id: string) {
    return this.db
      .selectFrom('asset_exif')
      .select('asset_exif.tags')
      .where('asset_exif.assetId', '=', id)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForFaces(id: string) {
    return this.db
      .selectFrom('asset')
      .innerJoin('asset_exif', (join) => join.onRef('asset_exif.assetId', '=', 'asset.id'))
      .select(['asset_exif.exifImageHeight', 'asset_exif.exifImageWidth', 'asset_exif.orientation'])
      .select(withEdits)
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async getForUpdateTags(id: string) {
    return this.db
      .selectFrom('asset')
      .select((eb) =>
        jsonArrayFrom(
          eb
            .selectFrom('tag')
            .select('tag.value')
            .innerJoin('tag_asset', 'tag.id', 'tag_asset.tagId')
            .whereRef('asset.id', '=', 'tag_asset.assetId'),
        ).as('tags'),
      )
      .where('asset.id', '=', id)
      .executeTakeFirstOrThrow();
  }
}
