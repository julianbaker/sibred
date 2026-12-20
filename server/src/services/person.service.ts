import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Insertable } from 'kysely';
import { OnJob } from 'src/decorators.js';
import { BulkIdErrorReason, BulkIdResponseDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import {
  AssetFaceCreateDto,
  AssetFaceDeleteDto,
  AssetFaceResponseDto,
  AssetFaceUpdateDto,
  FaceDto,
  MergePersonDto,
  PeopleDeleteDto,
  PeopleResponseDto,
  PeopleUpdateDto,
  PersonCreateDto,
  PersonResponseDto,
  PersonSearchDto,
  PersonStatisticsResponseDto,
  PersonUpdateDto,
  mapFaces,
  mapPerson,
} from 'src/dtos/person.dto.js';
import {
  AssetVisibility,
  CacheControl,
  DatabaseLock,
  JobName,
  JobStatus,
  Permission,
  QueueName,
  SourceType,
  SystemMetadataKey,
  VectorIndex,
} from 'src/enum.js';
import { CONTRIBUTOR_ROLES, requireFamilyRole } from 'src/family/family-membership.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { FamilyHistoryAction } from 'src/family/family.enum.js';
import { stockBirthDateChange } from 'src/family/partial-date.js';
import { BoundingBox } from 'src/repositories/machine-learning.repository.js';
import { PersonInFamilyTreeError } from 'src/repositories/person.repository.js';
import { DB } from 'src/schema/index.js';
import { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';
import { FaceSearchTable } from 'src/schema/tables/face-search.table.js';
import { BaseService } from 'src/services/base.service.js';
import type { JobOf } from 'src/types.js';
import { requireFamilyWriter } from 'src/utils/access.js';
import { getDimensions } from 'src/utils/asset.util.js';
import { ImmichFileResponse } from 'src/utils/file.js';
import { isHttpException } from 'src/utils/logger.js';
import { mimeTypes } from 'src/utils/mime-types.js';
import { batched, findOrFail, hasSomeDefined, isFacialRecognitionEnabled } from 'src/utils/misc.js';
import { Point, transformPoints } from 'src/utils/transform.js';

@Injectable()
export class PersonService extends BaseService {
  /** People are the family's: whoever asks must be a current member. */
  private requireMembership(auth: AuthDto) {
    return requireFamilyRole(this.familyRepository, auth);
  }

  async getAll(auth: AuthDto, dto: PersonSearchDto): Promise<PeopleResponseDto> {
    const { withHidden = false, closestAssetId, closestPersonId, page, size, ...filters } = dto;
    const pagination = {
      take: size,
      skip: (page - 1) * size,
    };
    const { familyId } = await this.requireMembership(auth);
    const { items, hasNextPage, total, hidden } = await this.personRepository.getAllForFamily(
      pagination,
      auth.user.id,
      {
        familyId,
        withHidden,
        closestFaceAssetId: closestAssetId,
        closestPersonId,
        ...filters,
      },
    );

    return {
      people: items.map((person) => mapPerson(person)),
      hasNextPage,
      total,
      hidden,
    };
  }

  async reassignFaces(auth: AuthDto, personGroupId: string, dto: AssetFaceUpdateDto): Promise<PersonResponseDto[]> {
    await requireFamilyWriter(this.accessRepository, auth);
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePersonAccess({
      auth,
      permission: Permission.PersonUpdate,
      ids: [personGroupId, ...dto.data.map((item) => item.personId)],
    });

    const person = await this.findOrFail(auth, personGroupId);

    const result: PersonResponseDto[] = [];
    const changeFeaturePhoto = new Set<string>();
    for (const data of dto.data) {
      const faces = await this.personRepository.getFacesByIds(
        [{ personGroupId: data.personId, assetId: data.assetId }],
        { viewingUserId: auth.user.id },
      );

      for (const face of faces) {
        const ids = await this.checkAccess({ auth, permission: Permission.PersonCreate, ids: [face.id] });

        if (ids.size !== 1) {
          continue;
        }

        if (person.faceAssetId === null) {
          changeFeaturePhoto.add(person.personGroupId);
        }
        if (face.person && face.person.faceAssetId === face.id) {
          changeFeaturePhoto.add(face.person.personGroupId);
        }

        await this.personRepository.reassignFace(face.id, person.personGroupId);
      }

      result.push(mapPerson(person));
    }
    await this.createNewFeaturePhoto(familyId, [...changeFeaturePhoto]);
    return result;
  }

  async reassignFacesById(auth: AuthDto, personGroupId: string, dto: FaceDto): Promise<PersonResponseDto> {
    await requireFamilyWriter(this.accessRepository, auth);
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePersonAccess({ auth, permission: Permission.PersonUpdate, ids: [personGroupId] });
    await this.requireAccess({ auth, permission: Permission.PersonCreate, ids: [dto.id] });
    const face = await this.personRepository.getFaceById(dto.id, { viewingUserId: auth.user.id });
    const person = await this.findOrFail(auth, personGroupId);

    await this.personRepository.reassignFace(face.id, person.personGroupId);
    const changed = new Set<string>();
    if (person.faceAssetId === null) {
      changed.add(person.personGroupId);
    }
    if (face.person && face.person.faceAssetId === face.id) {
      changed.add(face.person.personGroupId);
    }
    await this.createNewFeaturePhoto(familyId, [...changed]);

    return mapPerson(await this.findOrFail(auth, personGroupId));
  }

  async getFacesById(auth: AuthDto, dto: FaceDto): Promise<AssetFaceResponseDto[]> {
    // the people on a photo are the family's: only a current member (any role) sees them
    await this.requireMembership(auth);
    await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [dto.id] });
    const faces = await this.personRepository.getFaces(dto.id, { viewingUserId: auth.user.id, isVisible: true });
    const asset = await this.assetRepository.getForFaces(dto.id);
    const assetDimensions = getDimensions(asset);

    return faces.map((face) => mapFaces(face, asset.edits, assetDimensions));
  }

  /** Gives people whose cover face moved (or who have none) a face the family may show, and cuts its picture. */
  async createNewFeaturePhoto(familyId: string, personGroupIds: string[]) {
    if (personGroupIds.length === 0) {
      return;
    }
    this.logger.debug(
      `Changing feature photos for ${personGroupIds.length} ${personGroupIds.length > 1 ? 'people' : 'person'}`,
    );
    const familyPeople = BaseService.create(FamilyPeopleService, this);
    for (const personGroupId of personGroupIds) {
      await familyPeople.repairCovers(familyId, personGroupId);
    }
  }

  async getById(auth: AuthDto, personGroupId: string): Promise<PersonResponseDto> {
    await this.requireMembership(auth);
    await this.requirePersonAccess({ auth, permission: Permission.PersonRead, ids: [personGroupId] });
    return mapPerson(await this.findOrFail(auth, personGroupId));
  }

  async getStatistics(auth: AuthDto, personGroupId: string): Promise<PersonStatisticsResponseDto> {
    const { familyId } = await this.requireMembership(auth);
    await this.requirePersonAccess({ auth, permission: Permission.PersonRead, ids: [personGroupId] });
    return this.personRepository.getStatistics(personGroupId, familyId);
  }

  async getThumbnail(auth: AuthDto, personGroupId: string): Promise<ImmichFileResponse> {
    await this.requireMembership(auth);
    await this.requirePersonAccess({ auth, permission: Permission.PersonRead, ids: [personGroupId] });
    // the family's one picture of the person; a cover cut from a photo the family no longer shows is forgotten
    // by the cover repair when the photo leaves, so what is stored is what may be shown
    const person = await this.personRepository.getThumbnailPath(personGroupId);
    if (!person?.thumbnailPath) {
      throw new NotFoundException();
    }

    return new ImmichFileResponse({
      path: person.thumbnailPath,
      contentType: mimeTypes.lookup(person.thumbnailPath),
      cacheControl: CacheControl.PrivateWithoutCache,
    });
  }

  async create(auth: AuthDto, dto: PersonCreateDto): Promise<PersonResponseDto> {
    await requireFamilyWriter(this.accessRepository, auth);
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    const personGroupId = await this.personRepository.createPerson(membership.familyId, {
      name: dto.name,
      birthDate: dto.birthDate ?? null,
      isHidden: dto.isHidden,
      color: dto.color,
      updatedById: auth.user.id,
    });
    if (dto.isFavorite) {
      await this.personRepository.setFavorite(auth.user.id, personGroupId, true);
    }
    await this.familyRepository.addHistory({
      familyId: membership.familyId,
      userId: auth.user.id,
      action: FamilyHistoryAction.PersonCreate,
      entityType: 'person',
      entityId: personGroupId,
      before: null,
      after: { name: dto.name ?? '' },
    });

    return mapPerson(await this.findOrFail(auth, personGroupId));
  }

  async update(auth: AuthDto, personGroupId: string, dto: PersonUpdateDto): Promise<PersonResponseDto> {
    const { name, birthDate, isHidden, featureFaceAssetId: assetId, isFavorite, color } = dto;
    // name, dates, hidden, color and cover are the family's: only Admins and Members set them, checked before
    // anything changes. Starring is each member's own, so a Viewer may star.
    const changesFamilyRecord = hasSomeDefined([name, birthDate, isHidden, color, assetId]);
    const membership = await requireFamilyRole(
      this.familyRepository,
      auth,
      changesFamilyRecord ? CONTRIBUTOR_ROLES : undefined,
    );
    if (changesFamilyRecord) {
      await requireFamilyWriter(this.accessRepository, auth);
    }
    await this.requirePersonAccess({
      auth,
      permission: changesFamilyRecord ? Permission.PersonUpdate : Permission.PersonRead,
      ids: [personGroupId],
    });

    if (hasSomeDefined([name, birthDate, isHidden])) {
      const before = await this.familyRepository.getFamilyPerson(membership.familyId, personGroupId);
      if (!before) {
        throw new BadRequestException('Person not found');
      }
      // a stock screen sends a whole day, or none: saving "none" back never wipes a year or month the family knows
      const birthDateChange = birthDate === undefined ? undefined : stockBirthDateChange(birthDate, before.birthDate);
      const familyPeople = BaseService.create(FamilyPeopleService, this);
      await familyPeople.update(auth, personGroupId, {
        name: name === before.name ? undefined : name,
        birthDate: birthDateChange,
        isHidden: isHidden === before.isHidden ? undefined : isHidden,
      });
    }

    if (assetId) {
      await this.requireAccess({ auth, permission: Permission.AssetRead, ids: [assetId] });
      const face = await this.familyRepository.getShareableFaceInAsset(membership.familyId, personGroupId, assetId);
      if (!face) {
        throw new BadRequestException('Invalid assetId for feature face or asset is offline');
      }
      await BaseService.create(FamilyPeopleService, this).changeCover(personGroupId, face.id);
      await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { personGroupId } });
    }

    if (color !== undefined) {
      await this.personRepository.update(personGroupId, { color });
    }
    if (isFavorite !== undefined) {
      await this.personRepository.setFavorite(auth.user.id, personGroupId, isFavorite);
    }

    return mapPerson(await this.findOrFail(auth, personGroupId));
  }

  delete(auth: AuthDto, id: string): Promise<void> {
    return this.deleteAll(auth, { ids: [id] });
  }

  async updateAll(auth: AuthDto, dto: PeopleUpdateDto): Promise<BulkIdResponseDto[]> {
    const results: BulkIdResponseDto[] = [];
    for (const person of dto.people) {
      try {
        await this.update(auth, person.id, {
          isHidden: person.isHidden,
          name: person.name,
          birthDate: person.birthDate,
          featureFaceAssetId: person.featureFaceAssetId,
          isFavorite: person.isFavorite,
          color: person.color,
        });
        results.push({ id: person.id, success: true });
      } catch (error: Error | any) {
        if (!isHttpException(error)) {
          this.logger.error(`Unable to update ${person.id} : ${error}`, error?.stack);
        }
        results.push({ id: person.id, success: false, error: BulkIdErrorReason.UNKNOWN });
      }
    }
    return results;
  }

  async deleteAll(auth: AuthDto, { ids }: PeopleDeleteDto): Promise<void> {
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePersonAccess({ auth, permission: Permission.PersonDelete, ids });
    // a person in the family tree is not deleted by accident: take their relations away first. Checked here for a
    // clear early answer, and again under the graph lock in the delete itself (a relation added in between wins)
    const relations = await this.familyRepository.getRelations(familyId);
    const related = new Set(relations.flatMap((relation) => [relation.personGroupId, relation.relatedPersonGroupId]));
    if (ids.some((id) => related.has(id))) {
      throw new BadRequestException('Someone in the family tree cannot be deleted; remove their relations first');
    }
    try {
      await this.removeAllPeople(ids, { notInTreeOf: familyId });
    } catch (error) {
      if (error instanceof PersonInFamilyTreeError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private async removeAllPeople(personGroupIds: string[], options?: { onlyUnneeded?: boolean; notInTreeOf?: string }) {
    if (personGroupIds.length === 0) {
      return [];
    }

    const people: { personGroupId: string; thumbnailPath: string }[] = [];
    for (let index = 0; index < personGroupIds.length; index += 5000) {
      const chunk = personGroupIds.slice(index, index + 5000);
      people.push(
        ...(await (options ? this.personRepository.delete(chunk, options) : this.personRepository.delete(chunk))),
      );
    }
    await Promise.all(people.map((person) => this.storageRepository.unlink(person.thumbnailPath)));
    this.logger.debug(`Deleted ${people.length} people`);
    return people;
  }

  @OnJob({ name: JobName.PersonCleanup, queue: QueueName.BackgroundTask })
  async handlePersonCleanup(): Promise<JobStatus> {
    // a person nobody has written anything down about goes when their faces do; named people, ancestors and anyone
    // in the family tree stay, with their relations
    // the repository checks each one again under lock, so a person edited meanwhile is kept
    const candidates = await this.personRepository.getAllWithoutFaces();
    const people = await this.removeAllPeople(
      candidates.map((person) => person.personGroupId),
      { onlyUnneeded: true },
    );
    this.logger.debug(`Deleted ${people.length} people without faces`);
    // and the person pictures nothing points to any more (a crop that was never stored)
    await BaseService.create(FamilyPeopleService, this).deleteOrphanPictures();

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDetectFacesQueueAll, queue: QueueName.FaceDetection })
  async handleQueueDetectFaces({ force }: JobOf<JobName.AssetDetectFacesQueueAll>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: false });
    if (!isFacialRecognitionEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    // family fork: no reset that deletes the family's faces first (B275, owner decision 2026-12-20). A forced run
    // re-detects every photo like Refresh does, and re-detection keeps every named or 'Not [Name]' face
    for await (const assets of batched(this.assetJobRepository.streamForDetectFacesJob(force))) {
      await this.jobRepository.queueAll(
        assets.map((asset) => ({ name: JobName.AssetDetectFaces, data: { id: asset.id } })),
      );
    }

    if (force === undefined) {
      await this.jobRepository.queue({ name: JobName.PersonCleanup });
    }

    return JobStatus.Success;
  }

  @OnJob({ name: JobName.AssetDetectFaces, queue: QueueName.FaceDetection })
  async handleDetectFaces({ id }: JobOf<JobName.AssetDetectFaces>): Promise<JobStatus> {
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isFacialRecognitionEnabled(machineLearning)) {
      return JobStatus.Skipped;
    }

    const asset = await this.assetJobRepository.getForDetectFacesJob(id);
    const previewFile = asset?.previewFile;
    if (!asset || !previewFile) {
      return JobStatus.Failed;
    }

    if (asset.visibility === AssetVisibility.Hidden) {
      return JobStatus.Skipped;
    }

    const { imageHeight, imageWidth, faces } = await this.machineLearningRepository.detectFaces(
      previewFile.path,
      machineLearning.facialRecognition,
    );
    this.logger.debug(`${faces.length} faces detected in ${previewFile.path}`);

    const facesToAdd: (Insertable<AssetFaceTable> & { id: string })[] = [];
    const embeddings: FaceSearchTable[] = [];
    const mlFaceIds = new Set<string>();

    for (const face of asset.faces) {
      if (face.sourceType === SourceType.MachineLearning) {
        mlFaceIds.add(face.id);
      }
    }

    // family fork: pets found by sibred's pet recognition are not faces; never match a face to one
    const humanFaces = asset.faces.filter((face) => face.sourceType !== SourceType.Pet);
    for (const { boundingBox, embedding } of faces) {
      const matches = humanFaces.filter((face) => this.iou(face, boundingBox, imageWidth, imageHeight) > 0.5);
      // prefer metadata faces over machine learning duplicates
      const match = matches.find((face) => face.sourceType !== SourceType.MachineLearning) ?? matches[0];

      if (match && !mlFaceIds.delete(match.id)) {
        embeddings.push({ faceId: match.id, embedding });
      } else if (!match) {
        const faceId = this.cryptoRepository.randomUUID();
        facesToAdd.push({
          id: faceId,
          assetId: asset.id,
          imageHeight,
          imageWidth,
          boundingBoxX1: boundingBox.x1,
          boundingBoxY1: boundingBox.y1,
          boundingBoxX2: boundingBox.x2,
          boundingBoxY2: boundingBox.y2,
        });
        embeddings.push({ faceId, embedding });
      }
    }
    // family fork: a face the family named, or marked 'Not [Name]', is never removed by detection, even when a new
    // model or threshold no longer finds it (B275)
    const kept = new Set(
      asset.faces.filter((face) => face.personGroupId || face.recognitionSkipped).map((face) => face.id),
    );
    const faceIdsToRemove = [...mlFaceIds.difference(kept)];

    if (facesToAdd.length > 0 || faceIdsToRemove.length > 0 || embeddings.length > 0) {
      await this.personRepository.refreshFaces(facesToAdd, faceIdsToRemove, embeddings);
    }

    if (faceIdsToRemove.length > 0) {
      this.logger.log(`Removed ${faceIdsToRemove.length} faces below detection threshold in asset ${id}`);
    }

    if (facesToAdd.length > 0) {
      this.logger.log(`Detected ${facesToAdd.length} new faces in asset ${id}`);
      const jobs = facesToAdd.map((face) => ({ name: JobName.FacialRecognition, data: { id: face.id } }) as const);
      await this.jobRepository.queueAll([{ name: JobName.FacialRecognitionQueueAll, data: { force: false } }, ...jobs]);
    } else if (embeddings.length > 0) {
      this.logger.log(`Added ${embeddings.length} face embeddings for asset ${id}`);
    }

    await this.assetRepository.upsertJobStatus({ assetId: asset.id, facesRecognizedAt: new Date() });

    return JobStatus.Success;
  }

  private iou(
    face: {
      boundingBoxX1: number;
      boundingBoxY1: number;
      boundingBoxX2: number;
      boundingBoxY2: number;
      imageWidth: number;
      imageHeight: number;
    },
    newBox: BoundingBox,
    imageWidth: number,
    imageHeight: number,
  ): number {
    const box1 = {
      x1: face.boundingBoxX1 / face.imageWidth,
      y1: face.boundingBoxY1 / face.imageHeight,
      x2: face.boundingBoxX2 / face.imageWidth,
      y2: face.boundingBoxY2 / face.imageHeight,
    };
    const box2 = {
      x1: newBox.x1 / imageWidth,
      y1: newBox.y1 / imageHeight,
      x2: newBox.x2 / imageWidth,
      y2: newBox.y2 / imageHeight,
    };

    const x1 = Math.max(box1.x1, box2.x1);
    const y1 = Math.max(box1.y1, box2.y1);
    const x2 = Math.min(box1.x2, box2.x2);
    const y2 = Math.min(box1.y2, box2.y2);

    const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const area1 = (box1.x2 - box1.x1) * (box1.y2 - box1.y1);
    const area2 = (box2.x2 - box2.x1) * (box2.y2 - box2.y1);
    const union = area1 + area2 - intersection;

    return intersection / union;
  }

  @OnJob({ name: JobName.FacialRecognitionQueueAll, queue: QueueName.FacialRecognition })
  async handleQueueRecognizeFaces({ force, nightly }: JobOf<JobName.FacialRecognitionQueueAll>): Promise<JobStatus> {
    return this.databaseRepository.withLock(DatabaseLock.FacialRecognition, async () => {
      const { machineLearning } = await this.getConfig({ withCache: false });
      if (!isFacialRecognitionEnabled(machineLearning)) {
        return JobStatus.Skipped;
      }

      await this.jobRepository.waitForQueueCompletion(QueueName.ThumbnailGeneration, QueueName.FaceDetection);

      if (nightly) {
        const [state, latestFaceDate] = await Promise.all([
          this.systemMetadataRepository.get(SystemMetadataKey.FacialRecognitionState),
          this.personRepository.getLatestFaceDate(),
        ]);

        if (state?.lastRun && latestFaceDate && state.lastRun > latestFaceDate) {
          this.logger.debug('Skipping facial recognition nightly since no face has been added since the last run');
          return JobStatus.Skipped;
        }
      }

      const { waiting } = await this.jobRepository.getJobCounts(QueueName.FacialRecognition);

      // family fork: no reset that takes the family's names off faces first (B275, owner decision 2026-12-20). A forced
      // run only queues every face again, and a face that has a person or was marked 'Not [Name]' is skipped
      if (!force && waiting) {
        this.logger.debug(
          `Skipping facial recognition queueing because ${waiting} job${waiting > 1 ? 's are' : ' is'} already queued`,
        );
        return JobStatus.Skipped;
      }

      await this.databaseRepository.prewarm(VectorIndex.Face);

      const lastRun = new Date().toISOString();

      const faces = this.personRepository.getAllFaces(
        force ? {} : { personGroupId: null, sourceType: SourceType.MachineLearning, recognitionSkipped: false },
      );
      for await (const batch of batched(faces)) {
        await this.jobRepository.queueAll(
          batch.map((face) => ({ name: JobName.FacialRecognition, data: { id: face.id, deferred: false } })),
        );
      }

      await this.systemMetadataRepository.set(SystemMetadataKey.FacialRecognitionState, { lastRun });

      return JobStatus.Success;
    });
  }

  @OnJob({ name: JobName.FacialRecognition, queue: QueueName.FacialRecognition })
  async handleRecognizeFaces({ id, deferred }: JobOf<JobName.FacialRecognition>): Promise<JobStatus> {
    return this.databaseRepository.withLock(DatabaseLock.FacialRecognition, async () => {
      const { machineLearning } = await this.getConfig({ withCache: true });
      if (!isFacialRecognitionEnabled(machineLearning)) {
        return JobStatus.Skipped;
      }

      const face = await this.personRepository.getFaceForFacialRecognitionJob(id);
      if (!face || !face.asset) {
        this.logger.warn(`Face ${id} not found`);
        return JobStatus.Failed;
      }

      if (face.sourceType !== SourceType.MachineLearning) {
        this.logger.warn(`Skipping face ${id} due to source ${face.sourceType}`);
        return JobStatus.Skipped;
      }

      if (!face.faceSearch?.embedding) {
        this.logger.warn(`Face ${id} does not have an embedding`);
        return JobStatus.Failed;
      }

      if (face.personGroupId) {
        this.logger.debug(`Face ${id} already has a person assigned`);
        return JobStatus.Skipped;
      }

      if (face.recognitionSkipped) {
        this.logger.debug(`Face ${id} was marked as not its person, skipping`);
        return JobStatus.Skipped;
      }

      if (
        !face.isVisible ||
        face.asset.deletedAt ||
        (face.asset.visibility !== AssetVisibility.Timeline && face.asset.visibility !== AssetVisibility.Archive)
      ) {
        // only shared faces take part: a Locked, Hidden or trashed photo never decides who someone is
        this.logger.debug(`Face ${id} is not on a shared photo, skipping`);
        return JobStatus.Skipped;
      }

      const { clusterGroupId, familyId } = face.asset;
      if (!familyId) {
        // people are the family's: a photo from an account that is in no family has no one to be matched to
        this.logger.debug(`Face ${id} belongs to an account in no family, skipping`);
        return JobStatus.Skipped;
      }
      // one scope for the whole server: the face is matched against every face the family has, including photos
      // of members who were removed
      const matches = await this.searchRepository.searchFaces({
        clusterGroupId,
        embedding: face.faceSearch.embedding,
        maxDistance: machineLearning.facialRecognition.maxDistance,
        numResults: machineLearning.facialRecognition.minFaces,
        minBirthDate: new Date(face.asset.fileCreatedAt),
      });

      // `matches` also includes the face itself
      if (machineLearning.facialRecognition.minFaces > 1 && matches.length <= 1) {
        this.logger.debug(`Face ${id} only matched the face itself, skipping`);
        return JobStatus.Skipped;
      }

      this.logger.debug(`Face ${id} has ${matches.length} matches`);

      const isCore =
        matches.length >= machineLearning.facialRecognition.minFaces &&
        face.asset.visibility === AssetVisibility.Timeline;
      if (!isCore && !deferred) {
        this.logger.debug(`Deferring non-core face ${id} for later processing`);
        await this.jobRepository.queue({ name: JobName.FacialRecognition, data: { id, deferred: true } });
        return JobStatus.Skipped;
      }

      let personGroupId = matches.find((match) => match.personGroupId)?.personGroupId;
      if (!personGroupId) {
        const [matchWithPerson] = await this.searchRepository.searchFaces({
          clusterGroupId,
          embedding: face.faceSearch.embedding,
          maxDistance: machineLearning.facialRecognition.maxDistance,
          numResults: 1,
          hasPerson: true,
          minBirthDate: new Date(face.asset.fileCreatedAt),
        });

        personGroupId = matchWithPerson?.personGroupId ?? undefined;
      }

      if (!personGroupId && isCore) {
        // a new person: their person group and the family's one record of them, nothing per member
        // the face is their cover only on a live photo; anything else is given a cover by the thumbnail job
        const live = !face.asset.deletedAt;
        personGroupId = await this.personRepository.createPerson(familyId, live ? { faceAssetId: face.id } : {});
        this.logger.log(`Created person ${personGroupId} for face ${id}`);
        await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { personGroupId } });
      }

      if (personGroupId) {
        this.logger.debug(`Assigning face ${id} to person ${personGroupId}`);
        await this.personRepository.assignRecognizedFace(id, personGroupId);
      }

      return JobStatus.Success;
    });
  }

  async mergePeople(auth: AuthDto, { ids }: MergePersonDto): Promise<BulkIdResponseDto[]> {
    await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    if (ids.length < 2) {
      throw new BadRequestException('At least two people are required for merging');
    }

    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Cannot merge a person into themselves');
    }

    const allowed = await this.checkPersonAccess({ auth, permission: Permission.PersonMerge, ids });
    const results = new Map<string, BulkIdResponseDto>(
      ids.map((id) => [
        id,
        {
          id,
          success: false,
          error: allowed.has(id) ? BulkIdErrorReason.NOT_FOUND : BulkIdErrorReason.NO_PERMISSION,
        },
      ]),
    );

    // the first person is kept; the others fold into them family-wide, faces, stars, relations and all, at once
    // (a first person who can't be changed is an error: the merge never silently keeps someone else)
    const [requestedTarget, ...requestedSources] = ids;
    if (!allowed.has(requestedTarget)) {
      throw new BadRequestException('The person to keep was not found, or you cannot change them');
    }
    const targetId = requestedTarget;
    const sourceIds = requestedSources.filter((id) => allowed.has(id));
    results.set(targetId, { id: targetId, success: true });
    const merged = await BaseService.create(FamilyPeopleService, this).merge(auth, targetId, sourceIds);
    for (const id of merged) {
      results.set(id, { id, success: true });
      this.logger.log(`Merged ${id} into ${targetId}`);
    }

    return results.values().toArray();
  }

  private findOrFail(auth: AuthDto, personGroupId: string) {
    return findOrFail(() => this.personRepository.getByGroupId(personGroupId, auth.user.id), 'Person');
  }

  // TODO return a asset face response
  async createFace(auth: AuthDto, dto: AssetFaceCreateDto): Promise<void> {
    // before anything changes: a current Admin or Member (a Viewer, or someone removed, changes nothing)
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await Promise.all([
      this.requireAccess({ auth, permission: Permission.AssetUpdate, ids: [dto.assetId], familyGrant: true }),
      this.requirePersonAccess({ auth, permission: Permission.PersonRead, ids: [dto.personId] }),
    ]);

    const [asset, person] = await Promise.all([
      this.assetRepository.getById(dto.assetId, { edits: true, exifInfo: true }),
      this.findOrFail(auth, dto.personId),
    ]);

    if (!asset) {
      throw new NotFoundException('Asset not found');
    }

    const edits = asset.edits || [];

    let topLeft: Point = { x: dto.x, y: dto.y };
    let bottomRight: Point = { x: dto.x + dto.width, y: dto.y + dto.height };

    // the coordinates received from the client are based on the edited preview image
    // we need to convert them to the coordinate space of the original unedited image
    if (edits.length > 0) {
      if (!asset.width || !asset.height || !asset.exifInfo?.exifImageWidth || !asset.exifInfo?.exifImageHeight) {
        throw new BadRequestException('Asset does not have valid dimensions');
      }

      // convert from preview to full dimensions
      const scaleFactor = asset.width / dto.imageWidth;
      topLeft = { x: topLeft.x * scaleFactor, y: topLeft.y * scaleFactor };
      bottomRight = { x: bottomRight.x * scaleFactor, y: bottomRight.y * scaleFactor };
      const [invertedTopLeft, invertedBottomRight] = transformPoints(
        [topLeft, bottomRight],
        edits,
        { width: asset.width, height: asset.height },
        { inverse: true },
      ).points;

      // make sure topLeft is top-left and bottomRight is bottom-right
      topLeft = {
        x: Math.min(invertedTopLeft.x, invertedBottomRight.x),
        y: Math.min(invertedTopLeft.y, invertedBottomRight.y),
      };
      bottomRight = {
        x: Math.max(invertedTopLeft.x, invertedBottomRight.x),
        y: Math.max(invertedTopLeft.y, invertedBottomRight.y),
      };

      // now coordinates are in original image space
      const originalDimensions = getDimensions(asset.exifInfo);
      dto.imageWidth = originalDimensions.width;
      dto.imageHeight = originalDimensions.height;
    }

    await this.personRepository.createAssetFace({
      personGroupId: person.personGroupId,
      assetId: dto.assetId,
      imageHeight: dto.imageHeight,
      imageWidth: dto.imageWidth,
      boundingBoxX1: Math.round(topLeft.x),
      boundingBoxX2: Math.round(bottomRight.x),
      boundingBoxY1: Math.round(topLeft.y),
      boundingBoxY2: Math.round(bottomRight.y),
      sourceType: SourceType.Manual,
    });

    if (!person.faceAssetId) {
      await this.createNewFeaturePhoto(familyId, [person.personGroupId]);
    }
  }

  async deleteFace(auth: AuthDto, id: string, dto: AssetFaceDeleteDto): Promise<void> {
    // before anything changes: a current Admin or Member (a Viewer, or someone removed, changes nothing)
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requireAccess({ auth, permission: Permission.FaceDelete, ids: [id] });

    const face = await this.personRepository.getFacePersonGroupId(id);
    await (dto.force ? this.personRepository.deleteAssetFace(id) : this.personRepository.softDeleteAssetFaces(id));

    // a person whose cover was this face gets another face (or none) and a new picture
    if (!face?.personGroupId) {
      return;
    }
    await BaseService.create(FamilyPeopleService, this).repairCovers(familyId, face.personGroupId);
  }

  /** 'Not [Name]': the face stays on the photo, unnamed, and face matching leaves it alone. */
  async unassignFace(auth: AuthDto, id: string): Promise<void> {
    // before anything changes: a current Admin or Member (a Viewer, or someone removed, changes nothing)
    const { familyId } = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requireAccess({ auth, permission: Permission.FaceUpdate, ids: [id] });

    const before = await this.personRepository.unassignFace(id);
    if (!before) {
      throw new BadRequestException('Face not found');
    }

    // a person whose cover was this face gets another face (or none) and a new picture
    if (before.personGroupId) {
      await BaseService.create(FamilyPeopleService, this).repairCovers(familyId, before.personGroupId);
    }
  }

  private vacuum(...tables: (keyof DB)[]): Promise<unknown> {
    return Promise.all(
      tables.map((table) =>
        this.databaseRepository
          .vacuum({ analyze: true, table })
          .then(() => this.databaseRepository.reindex(table, { concurrently: true })),
      ),
    );
  }
}
