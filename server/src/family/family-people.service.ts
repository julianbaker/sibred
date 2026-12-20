import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Selectable, Updateable } from 'kysely';
import { sep } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { OnEvent } from 'src/decorators.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { ImmichWorker, JobName, StorageFolder, SystemMetadataKey } from 'src/enum.js';
import { CONTRIBUTOR_ROLES, requireFamilyRole } from 'src/family/family-membership.js';
import {
  FamilyAssetPersonResponseDto,
  FamilyCommentCreateDto,
  FamilyCommentResponseDto,
  FamilyLikesResponseDto,
  FamilyPersonCoverDto,
  FamilyPersonCreateDto,
  FamilyPersonResponseDto,
  FamilyPersonUpdateDto,
  FamilyRelationCreateDto,
  FamilyRelationResponseDto,
  FamilyRelativeCreateDto,
  FamilyRelativeCreatedDto,
  FamilyRelativeResponseDto,
  FamilyRelativesQueryDto,
} from 'src/family/family-people.dto.js';
import {
  FamilyGraph,
  Gender,
  RelationQualifier,
  RelationType,
  Relationship,
  StoredRelation,
  isPetKind,
  planMergedRelations,
  relationsBlockingPet,
  validateRelation,
} from 'src/family/family-relations.js';
import { FamilyHistoryAction, FamilyRole } from 'src/family/family.enum.js';
import { FamilyMembership, FamilyRepository } from 'src/family/family.repository.js';
import { ageOnPartial, endOfPeriod, isPartialDate } from 'src/family/partial-date.js';
import { FamilyPersonTable } from 'src/family/schema/family-person.table.js';
import { FamilyRelationTable } from 'src/family/schema/family-relation.table.js';
import type { ArgOf } from 'src/repositories/event.repository.js';
import { BaseService } from 'src/services/base.service.js';

type PersonRow = Selectable<FamilyPersonTable> & {
  faceCount?: number | string | null;
  hasPetFaces?: boolean | number | null;
};

/** 'YYYY-MM-DD' from a date column, whatever form the driver returns it in. */
export const toDateString = (value: unknown): string | null => {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
};

/** A date as given ('1938', '1938-03' or '1938-03-14'), checked to be real; stored exactly as given. */
const checkedDate = (which: 'birth' | 'death', value: string | null) => {
  if (value !== null && !isPartialDate(value)) {
    throw new BadRequestException(`That ${which} date isn't a real date`);
  }
  return value;
};

/** Spouse, sibling and friend are stored once, smaller ID first. */
const UNDIRECTED = new Set([RelationType.Spouse, RelationType.Sibling, RelationType.Friend]);
const isUndirected = (type: RelationType) => UNDIRECTED.has(type);

/** What a family-wide merge needs afterwards: whose family it is and which family people are folded in. */
export type FamilyMergePlan = {
  familyId: string;
  sourceIds: string[];
};

/** The service is created afresh for each caller, so the one-run-at-a-time guard lives here. */
let cleaningOldFiles = false;

@Injectable()
export class FamilyPeopleService extends BaseService {
  async getAll(auth: AuthDto): Promise<FamilyPersonResponseDto[]> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    const [people, graph] = await Promise.all([
      this.familyRepository.getFamilyPeople(membership.familyId),
      this.getGraph(membership.familyId),
    ]);
    const me = people.find((person) => person.linkedUserId === auth.user.id)?.personGroupId;
    return people.map((person) => this.mapPerson(person, graph, me));
  }

  async get(auth: AuthDto, id: string): Promise<FamilyPersonResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    const person = await this.requirePerson(membership, id);
    const people = await this.familyRepository.getFamilyPeople(membership.familyId);
    const me = people.find((item) => item.linkedUserId === auth.user.id)?.personGroupId;
    const withCount = people.find((item) => item.personGroupId === id) ?? person;
    return this.mapPerson(withCount, await this.getGraph(membership.familyId), me);
  }

  /** Someone with no photos yet, usually an ancestor. */
  async create(auth: AuthDto, dto: FamilyPersonCreateDto): Promise<FamilyPersonResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    const person = await this.familyRepository.createFamilyPerson(
      { id: membership.familyId, clusterGroupId: membership.clusterGroupId },
      {
        name: dto.name,
        birthDate: checkedDate('birth', dto.birthDate ?? null),
        deathDate: checkedDate('death', dto.deathDate ?? null),
        gender: dto.gender ?? null,
        bio: dto.bio ?? null,
        kind: dto.kind ?? null,
        updatedById: auth.user.id,
      },
    );
    await this.recordHistory(membership, auth, FamilyHistoryAction.PersonCreate, person.personGroupId, null, {
      name: person.name,
    });
    return this.get(auth, person.personGroupId);
  }

  async update(auth: AuthDto, id: string, dto: FamilyPersonUpdateDto): Promise<FamilyPersonResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    const before = await this.requirePerson(membership, id);

    if (dto.linkedUserId !== undefined) {
      await this.checkLink(membership, auth, before, dto.linkedUserId);
    }

    const birthDate = dto.birthDate === undefined ? before.birthDate : checkedDate('birth', dto.birthDate);
    const deathDate = dto.deathDate === undefined ? before.deathDate : checkedDate('death', dto.deathDate);
    // "died March 1951" can't be before "born 14 March 1951": compare the last day the death could be
    if (deathDate && birthDate && endOfPeriod(deathDate) < birthDate) {
      throw new BadRequestException('The date of death is before the birth date');
    }

    const changes = Object.fromEntries(
      Object.entries({
        name: dto.name,
        birthDate: dto.birthDate,
        deathDate: dto.deathDate,
        gender: dto.gender,
        bio: dto.bio,
        kind: dto.kind,
        linkedUserId: dto.linkedUserId,
        isHidden: dto.isHidden,
      }).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(changes).length === 0) {
      return this.get(auth, id);
    }

    if (dto.kind === undefined) {
      await this.familyRepository.updateFamilyPerson(id, { ...changes, updatedById: auth.user.id });
    } else {
      // a person becoming a pet must not keep relations a pet cannot have: checked under the graph lock
      await this.familyRepository.updateFamilyPersonChecked(
        membership.familyId,
        id,
        { ...changes, updatedById: auth.user.id },
        (people, relations) => {
          const row = people.find((person) => person.personGroupId === id);
          if (!row || isPetKind(row) || !isPetKind({ kind: dto.kind, hasPetFaces: row.hasPetFaces })) {
            return;
          }
          const conflicts = relationsBlockingPet(
            this.toGraphPeople(people),
            relations.map((relation) => this.toStored(relation)),
            id,
          );
          if (conflicts.length > 0) {
            throw new BadRequestException({
              message: `${row.name || 'This person'} cannot become a pet while they have ${conflicts.length === 1 ? 'a relation' : 'relations'} a pet cannot have; remove ${conflicts.length === 1 ? 'it' : 'them'} first`,
              conflicts: conflicts.map((relation) => ({
                id: relation.id,
                personId: relation.personId,
                relatedPersonId: relation.relatedPersonId,
                type: relation.type,
              })),
            });
          }
        },
      );
    }

    const previous = Object.fromEntries(
      Object.keys(changes).map((key) => {
        const value = before[key as keyof typeof before];
        return [key, value];
      }),
    );
    await this.recordHistory(membership, auth, FamilyHistoryAction.PersonUpdate, id, previous, changes);
    return this.get(auth, id);
  }

  /**
  The person an invite (or a request for one) is for: in the family, not a pet, and not linked to an
  account yet. Checked when the invite is asked for, made, approved and accepted.
  */
  async requireInvitablePerson(familyId: string, personId: string) {
    const people = await this.familyRepository.getFamilyPeople(familyId);
    const person = people.find((item) => item.personGroupId === personId);
    if (!person) {
      throw new BadRequestException('Person not found in the family');
    }
    if (person.kind === 'pet' || (person.kind === null && !!person.hasPetFaces)) {
      throw new BadRequestException(`${person.name || 'This'} is a pet; only people can be invited`);
    }
    if (person.linkedUserId) {
      throw new BadRequestException(`${person.name || 'This person'} is already linked to an account`);
    }
    return person;
  }

  /**
  Links someone who just joined with an invite to the person the invite was for, as if they had said
  "this is me". Only while nobody is linked to that person: if someone was linked in the meantime the
  new member just joins unlinked. Returns whether the link was made.
  */
  async linkInvitedMember(membership: FamilyMembership, personId: string, userId: string): Promise<boolean> {
    const linked = await this.familyRepository.linkUnlinkedFamilyPerson(membership.familyId, personId, userId);
    if (!linked) {
      return false;
    }
    await this.familyRepository.addHistory({
      familyId: membership.familyId,
      userId,
      action: FamilyHistoryAction.PersonUpdate,
      entityType: 'person',
      entityId: personId,
      before: { linkedUserId: null },
      after: { linkedUserId: userId },
    });
    return true;
  }

  /**
  Merges people into the first one, family-wide and all at once: faces, stars, relations, details and cover move to
  the target. Refused (nothing changes) when the merged family would not be valid: more than two parents, someone
  their own ancestor, a pet with anyone but its companions. Returns the people that were merged in.
  */
  async merge(auth: AuthDto, targetId: string, sourceIds: string[]): Promise<string[]> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePerson(membership, targetId);

    let merged: { personGroupId: string; name: string }[] = [];
    let values: Updateable<FamilyPersonTable> = {};
    const result = await this.familyRepository.mergeFamilyPeople(
      membership.familyId,
      targetId,
      sourceIds,
      (people, relations, ids) => {
        const target = people.find((person) => person.personGroupId === targetId);
        if (!target) {
          throw new BadRequestException('Person not found in the family');
        }
        // the order the caller asked for decides whose details are inherited first (not the family's name order)
        const sources = sourceIds
          .filter((id) => ids.includes(id))
          .map((id) => people.find((person) => person.personGroupId === id))
          .filter((person): person is NonNullable<typeof person> => !!person);
        const planned = planMergedRelations(
          this.toGraphPeople(people),
          relations.map((relation) => this.toStored(relation)),
          targetId,
          ids,
        );
        if (planned.error) {
          throw new BadRequestException(`These people cannot be merged: ${planned.error}`);
        }
        // each account is someone's 'this is me': a merge may bring in at most one of them, never drop one (B274,
        // owner decision 2026-12-20). Checked here, on the rows the merge has locked
        const linked = [target, ...sources].filter((person) => person.linkedUserId);
        if (linked.length > 1) {
          const names = linked.map((person) => person.name || 'An unnamed person');
          throw new BadRequestException(
            `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are each linked to an account, so they can't be merged`,
          );
        }
        merged = sources.map(({ personGroupId, name }) => ({ personGroupId, name }));
        values = this.mergedValues(auth, target, sources);
        return {
          values,
          relations: planned.added.map((relation) => ({
            personGroupId: relation.personId,
            relatedPersonGroupId: relation.relatedPersonId,
            type: relation.type,
            qualifier: relation.qualifier,
            label: relation.label,
            createdById: auth.user.id,
          })),
        };
      },
      () => ({
        familyId: membership.familyId,
        userId: auth.user.id,
        action: FamilyHistoryAction.PersonMerge,
        entityType: 'person',
        entityId: targetId,
        before: { merged },
        after: values,
      }),
    );
    if (result.mergedIds.length === 0) {
      return [];
    }
    if (result.files.length > 0) {
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: result.files } });
    }
    await this.repairCovers(membership.familyId, targetId);
    return result.mergedIds;
  }

  /** The target's own details win; a source only fills what the target lacks. */
  private mergedValues(
    auth: AuthDto,
    target: Awaited<ReturnType<FamilyRepository['getFamilyPeople']>>[number],
    sources: Awaited<ReturnType<FamilyRepository['getFamilyPeople']>>,
  ) {
    const values: Updateable<FamilyPersonTable> = {};
    const first = <T>(pick: (person: (typeof sources)[number]) => T | null | undefined): T | undefined =>
      sources
        .map((person) => pick(person))
        .find((value): value is T => value !== null && value !== undefined && value !== '');
    if (!target.name) {
      values.name = first((person) => person.name);
    }
    if (!target.birthDate) {
      values.birthDate = first((person) => person.birthDate);
    }
    if (!target.deathDate) {
      values.deathDate = first((person) => person.deathDate);
    }
    if (!target.gender) {
      values.gender = first((person) => person.gender);
    }
    if (!target.color) {
      // the merge deletes the sources, so a color only a source has would be lost: the first one in request order
      values.color = first((person) => person.color);
    }
    if (!target.linkedUserId) {
      values.linkedUserId = first((person) => person.linkedUserId);
    }
    const bios = [target.bio, ...sources.map((person) => person.bio)].filter((bio) => !!bio?.trim());
    if (bios.length > 1 || (!target.bio && bios.length === 1)) {
      values.bio = bios.join('\n\n');
    }
    for (const key of Object.keys(values) as (keyof typeof values)[]) {
      if (values[key] === undefined) {
        delete values[key];
      }
    }
    if (Object.keys(values).length > 0) {
      values.updatedById = auth.user.id;
    }
    return values;
  }

  /**
  The family's choice of someone's picture: their clearest face in one photo (the family shares one picture of
  each person). The photo must be one the family may see.
  */
  async setCover(auth: AuthDto, id: string, dto: FamilyPersonCoverDto): Promise<FamilyPersonResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePerson(membership, id);
    const face = await this.familyRepository.getShareableFaceInAsset(membership.familyId, id, dto.assetId);
    if (!face) {
      throw new BadRequestException('They are not recognised in a photo the family can see');
    }
    await this.changeCover(id, face.id);
    // the picture's version (updatedAt) changes again when the job has written the new picture
    await this.jobRepository.queue({ name: JobName.PersonGenerateThumbnail, data: { personGroupId: id } });
    await this.recordHistory(membership, auth, FamilyHistoryAction.PersonUpdate, id, null, { cover: dto.assetId });
    return this.get(auth, id);
  }

  /**
  Deletes picture files in the people folder that no person points to: a crop that was written but never stored (the
  job stopped after encoding, or lost the race for the cover). Only that folder is looked at, a file a person points
  to is never deleted, and a file younger than the grace period is left alone (its job may still be storing it).
  Returns how many were deleted.
  */
  async deleteOrphanPictures(graceMs = 60 * 60 * 1000): Promise<number> {
    const folder = StorageCore.getFolderLocation(StorageFolder.Thumbnails, 'people');
    const crawled = await this.storageRepository.crawl({ pathsToCrawl: [folder] });
    const files = crawled.filter((file) => file.startsWith(`${folder}${sep}`));
    const old: string[] = [];
    for (const file of files) {
      try {
        const { mtimeMs } = await this.storageRepository.stat(file);
        if (Date.now() - mtimeMs > graceMs) {
          old.push(file);
        }
      } catch {
        // gone already
      }
    }
    const referenced = await this.familyRepository.getReferencedPicturePaths(old);
    let deleted = 0;
    for (const file of old) {
      if (referenced.has(file)) {
        continue;
      }
      try {
        await this.storageRepository.unlink(file);
        deleted++;
      } catch (error) {
        this.logger.warn(`Could not delete the orphaned person picture ${file}: ${error}`);
      }
    }
    if (deleted > 0) {
      this.logger.log(`Deleted ${deleted} person pictures that no person points to`);
    }
    return deleted;
  }

  /**
  Changes a person's cover face. The stored picture was cut from the old face, so it is cleared with the change (a
  person with no picture shows none until the new one is cut, instead of the old face's) and its file is deleted.
  Chosen over storing the face a file was cut from: nothing can serve the old file, even when the new cut fails.
  Every cover change goes through here (a choice, a repair, a stock-screen choice); a merge moves a source's face and
  picture together.
  */
  async changeCover(personGroupId: string, faceId: string, options?: { onlyIfEmpty?: boolean }) {
    const retired = await (options
      ? this.familyRepository.setPersonCover(personGroupId, faceId, options)
      : this.familyRepository.setPersonCover(personGroupId, faceId));
    if (retired) {
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: [retired] } });
    }
  }

  /**
  Gives a shareable picture to anyone who has none: a merge kept a photo-less duplicate, the cover's photo
  was locked or trashed, its face was moved to someone else, or it was never cut.
  */
  async repairCovers(familyId: string, personGroupId?: string) {
    // first forget covers (and their cached crops) that are no longer on a photo the family shares, even
    // where no replacement exists: a stale crop would otherwise still be served
    const stale = await this.familyRepository.clearPrivateCovers(familyId, personGroupId);
    if (stale.length > 0) {
      await this.jobRepository.queue({ name: JobName.FileDelete, data: { files: stale } });
    }
    const missing = await this.familyRepository.getPeopleWithoutCover(familyId, personGroupId);
    for (const person of missing) {
      // a cover that is still shareable only lacks its picture; anyone else gets their clearest face
      if (!person.faceAssetId) {
        // a member may have picked a cover since the list was read: that choice stands
        await this.changeCover(person.personGroupId, person.faceId, { onlyIfEmpty: true });
      }
      await this.jobRepository.queue({
        name: JobName.PersonGenerateThumbnail,
        data: { personGroupId: person.personGroupId },
      });
    }
    if (missing.length > 0) {
      this.logger.log(`Gave ${missing.length} family people a picture`);
    }
  }

  async getRelatives(auth: AuthDto, id: string, dto: FamilyRelativesQueryDto): Promise<FamilyRelativeResponseDto[]> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requirePerson(membership, id);
    const [people, graph] = await Promise.all([
      this.familyRepository.getFamilyPeople(membership.familyId),
      this.getGraph(membership.familyId),
    ]);
    const names = new Map(people.map((person) => [person.personGroupId, person.name]));
    const keys = dto.keys
      ?.split(',')
      .map((key) => key.trim())
      .filter(Boolean);
    return graph
      .relatives(id)
      .filter((relative) => !keys || keys.includes(relative.key))
      .map((relative) => ({ ...relative, name: names.get(relative.personId) ?? '' }));
  }

  async getRelations(auth: AuthDto): Promise<FamilyRelationResponseDto[]> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    const relations = await this.familyRepository.getRelations(membership.familyId);
    return relations.map((relation) => this.mapRelation(relation));
  }

  async createRelation(auth: AuthDto, dto: FamilyRelationCreateDto): Promise<FamilyRelationResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePerson(membership, dto.personId);
    await this.requirePerson(membership, dto.relatedPersonId);

    let { personId, relatedPersonId } = dto;
    if (isUndirected(dto.type) && personId > relatedPersonId) {
      [personId, relatedPersonId] = [relatedPersonId, personId];
    }
    const candidate = {
      personId,
      relatedPersonId,
      type: dto.type,
      qualifier: dto.qualifier ?? null,
      label: dto.label ?? null,
    };

    // checked and written under the family's graph lock: two requests cannot both pass the check
    const { relations } = await this.familyRepository.addRelationsLocked(
      { id: membership.familyId, clusterGroupId: membership.clusterGroupId },
      (people, existing) => {
        const error = validateRelation(
          new FamilyGraph(
            this.toGraphPeople(people),
            existing.map((item) => this.toStored(item)),
          ),
          candidate,
        );
        if (error) {
          throw new BadRequestException(error);
        }
        if (
          existing.some(
            (relation) =>
              relation.personGroupId === personId &&
              relation.relatedPersonGroupId === relatedPersonId &&
              relation.type === dto.type,
          )
        ) {
          throw new BadRequestException('That relation is already recorded');
        }
        return {
          newPerson: null,
          undirected: (type) => isUndirected(type as RelationType),
          relations: [
            {
              personGroupId: personId,
              relatedPersonGroupId: relatedPersonId,
              type: dto.type,
              qualifier: candidate.qualifier,
              label: candidate.label,
              createdById: auth.user.id,
            },
          ],
        };
      },
    );
    const relation = relations[0];
    await this.recordHistory(
      membership,
      auth,
      FamilyHistoryAction.RelationCreate,
      relation.id,
      null,
      candidate,
      'relation',
    );
    return this.mapRelation(relation);
  }

  /**
  Adds a father, mother, parent, partner, child, sibling, godparent, godchild, pet or (for a pet) owner: someone already in
  the family or a new person, plus the one companion relation asked for. Every relation is checked
  against the family's rules first and everything is written in one transaction, so a rejected relation
  never leaves a new person behind.
  */
  async addRelative(auth: AuthDto, id: string, dto: FamilyRelativeCreateDto): Promise<FamilyRelativeCreatedDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    await this.requirePerson(membership, id);
    if (dto.existingId) {
      await this.requirePerson(membership, dto.existingId);
    }
    if (dto.alsoWith) {
      await this.requirePerson(membership, dto.alsoWith);
    }
    const gender =
      dto.kind === 'father' || dto.kind === 'godfather'
        ? 'male'
        : dto.kind === 'mother' || dto.kind === 'godmother'
          ? 'female'
          : null;

    // the plan is checked and written under the family's graph lock, against the people and relations
    // read inside it: two requests cannot both pass the check (a third parent, a cycle)
    const { newId, relations } = await this.familyRepository.addRelationsLocked(
      { id: membership.familyId, clusterGroupId: membership.clusterGroupId },
      (people, stored) => {
        const self = people.find((item) => item.personGroupId === id);
        const selfIsPet = !!self && isPetKind(self);
        if (dto.kind === 'owner' && !selfIsPet) {
          throw new BadRequestException('Only a pet has companions');
        }
        if (dto.kind !== 'owner' && selfIsPet) {
          throw new BadRequestException("A pet's people are its companions");
        }

        const other = dto.existingId ?? 'NEW';
        const parent = (from: string, to: string) => ({
          personId: from,
          relatedPersonId: to,
          type: RelationType.Parent,
        });
        const planned: Array<{ personId: string; relatedPersonId: string; type: RelationType }> = [];
        switch (dto.kind) {
          case 'father':
          case 'mother':
          case 'parent':
          case 'owner': {
            planned.push(parent(other, id));
            if (dto.alsoWith && dto.kind !== 'owner') {
              planned.push({ personId: dto.alsoWith, relatedPersonId: other, type: RelationType.Spouse });
            }
            break;
          }
          case 'child':
          case 'pet': {
            planned.push(parent(id, other));
            if (dto.alsoWith) {
              planned.push(parent(dto.alsoWith, other));
            }
            break;
          }
          case 'partner': {
            planned.push({ personId: id, relatedPersonId: other, type: RelationType.Spouse });
            break;
          }
          case 'godfather':
          case 'godmother':
          case 'godparent': {
            // a godparent relation runs from the godparent to the godchild
            planned.push({ personId: other, relatedPersonId: id, type: RelationType.Godparent });
            break;
          }
          case 'godchild': {
            planned.push({ personId: id, relatedPersonId: other, type: RelationType.Godparent });
            break;
          }
          default: {
            planned.push({ personId: id, relatedPersonId: other, type: RelationType.Sibling });
          }
        }

        // check each relation against the family as it would be with the ones before it, new person included
        const graphPeople = [
          ...this.toGraphPeople(people),
          ...(dto.existingId ? [] : [{ id: 'NEW', gender: gender as Gender, pet: dto.kind === 'pet' }]),
        ];
        const accepted: StoredRelation[] = stored.map((relation) => this.toStored(relation));
        const toWrite: Array<{ personId: string; relatedPersonId: string; type: RelationType }> = [];
        for (const relation of planned) {
          let { personId, relatedPersonId } = relation;
          if (
            isUndirected(relation.type) &&
            personId !== 'NEW' &&
            relatedPersonId !== 'NEW' &&
            personId > relatedPersonId
          ) {
            [personId, relatedPersonId] = [relatedPersonId, personId];
          }
          const candidate = { personId, relatedPersonId, type: relation.type, qualifier: null, label: null };
          const error = validateRelation(new FamilyGraph(graphPeople, accepted), candidate);
          if (error) {
            throw new BadRequestException(error);
          }
          if (
            accepted.some(
              (item) =>
                item.personId === personId && item.relatedPersonId === relatedPersonId && item.type === relation.type,
            )
          ) {
            throw new BadRequestException('That relation is already recorded');
          }
          accepted.push({ id: `planned-${accepted.length}`, ...candidate });
          toWrite.push({ personId, relatedPersonId, type: relation.type });
        }

        return {
          newPerson: dto.newName
            ? { name: dto.newName, gender, kind: dto.kind === 'pet' ? 'pet' : null, updatedById: auth.user.id }
            : null,
          undirected: (type) => isUndirected(type as RelationType),
          relations: toWrite.map((relation) => ({
            personGroupId: relation.personId,
            relatedPersonGroupId: relation.relatedPersonId,
            type: relation.type,
            qualifier: null,
            label: null,
            createdById: auth.user.id,
          })),
        };
      },
    );
    const relativeId = newId ?? dto.existingId!;
    if (newId) {
      await this.recordHistory(membership, auth, FamilyHistoryAction.PersonCreate, newId, null, { name: dto.newName });
    }
    for (const relation of relations) {
      await this.recordHistory(
        membership,
        auth,
        FamilyHistoryAction.RelationCreate,
        relation.id,
        null,
        this.toStored(relation),
        'relation',
      );
    }
    const latest = await this.familyRepository.getRelations(membership.familyId);
    return {
      personId: relativeId,
      relations: latest
        .filter((relation) => relations.some((created) => created.id === relation.id))
        .map((relation) => this.mapRelation(relation)),
    };
  }

  async deleteRelation(auth: AuthDto, id: string): Promise<void> {
    const membership = await requireFamilyRole(this.familyRepository, auth, CONTRIBUTOR_ROLES);
    const relation = await this.familyRepository.deleteRelation(id, membership.familyId);
    if (!relation) {
      throw new BadRequestException('Relation not found');
    }
    await this.recordHistory(
      membership,
      auth,
      FamilyHistoryAction.RelationDelete,
      id,
      this.mapRelation(relation) as unknown as Record<string, unknown>,
      null,
      'relation',
    );
  }

  /** The people in a photo, with their age when it was taken and how they're related to the viewer. */
  async getAssetPeople(auth: AuthDto, assetId: string): Promise<FamilyAssetPersonResponseDto[]> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requireFamilyAsset(membership, assetId);
    const [rows, people, graph] = await Promise.all([
      this.familyRepository.getAssetPeople(membership.familyId, assetId),
      this.familyRepository.getFamilyPeople(membership.familyId),
      this.getGraph(membership.familyId),
    ]);
    const me = people.find((person) => person.linkedUserId === auth.user.id)?.personGroupId;
    return rows.map((row) => ({
      faceId: row.faceId,
      personId: row.personGroupId,
      name: row.name,
      age: ageOnPartial(row.birthDate, toDateString(row.localDateTime)),
      relationToMe: me ? graph.relationship(me, row.personGroupId) : null,
    }));
  }

  async getComments(auth: AuthDto, assetId: string): Promise<FamilyCommentResponseDto[]> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requireFamilyAsset(membership, assetId);
    const comments = await this.familyRepository.getComments(membership.familyId, assetId);
    return comments.map((comment) => ({
      id: comment.id,
      assetId: comment.assetId,
      userId: comment.userId,
      userName: comment.userName,
      text: comment.text,
      createdAt: comment.createdAt as unknown as Date,
      // anyone may delete their own comment (viewers too: comments are the one thing they write); admins any
      canDelete: comment.userId === auth.user.id || membership.role === FamilyRole.Admin,
    }));
  }

  async createComment(auth: AuthDto, assetId: string, dto: FamilyCommentCreateDto): Promise<FamilyCommentResponseDto> {
    // every member comments, viewers included (owner decision 2026-11-25)
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requireFamilyAsset(membership, assetId);
    const comment = await this.familyRepository.createComment({
      familyId: membership.familyId,
      assetId,
      userId: auth.user.id,
      text: dto.text,
    });
    return {
      id: comment.id,
      assetId,
      userId: auth.user.id,
      userName: auth.user.name,
      text: comment.text,
      createdAt: comment.createdAt as unknown as Date,
      canDelete: true,
    };
  }

  // anyone in the family may like any shared photo, viewers too; nobody is told (owner 2026-12-04); likes are
  // anonymous: a count, never who liked (owner 2026-12-05)

  async getLikes(auth: AuthDto, assetId: string): Promise<FamilyLikesResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requireFamilyAsset(membership, assetId);
    return this.likesOf(auth, assetId);
  }

  async like(auth: AuthDto, assetId: string): Promise<FamilyLikesResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requireFamilyAsset(membership, assetId);
    await this.familyRepository.addLike(auth.user.id, assetId);
    return this.likesOf(auth, assetId);
  }

  async unlike(auth: AuthDto, assetId: string): Promise<FamilyLikesResponseDto> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    await this.requireFamilyAsset(membership, assetId);
    await this.familyRepository.removeLike(auth.user.id, assetId);
    return this.likesOf(auth, assetId);
  }

  private async likesOf(auth: AuthDto, assetId: string): Promise<FamilyLikesResponseDto> {
    const rows = await this.familyRepository.getLikes(assetId);
    return { count: rows.length, likedByMe: rows.some((row) => row.userId === auth.user.id) };
  }

  async deleteComment(auth: AuthDto, id: string): Promise<void> {
    const membership = await requireFamilyRole(this.familyRepository, auth);
    const comment = await this.familyRepository.getComment(id, membership.familyId);
    if (!comment) {
      throw new BadRequestException('Comment not found');
    }
    if (comment.userId !== auth.user.id && membership.role !== FamilyRole.Admin) {
      throw new ForbiddenException('Only the author or a family admin can delete a comment');
    }
    await this.familyRepository.deleteComment(id);
    await this.recordHistory(
      membership,
      auth,
      FamilyHistoryAction.CommentDelete,
      id,
      { text: comment.text, assetId: comment.assetId, userId: comment.userId },
      null,
      'comment',
    );
  }

  /**
  At startup, finishes what the upgrade to one person record left for the server to do: writes the upgrade's fold
  report to the log, deletes the picture files of the old per-member copies (a job, never the migration), and gives
  anyone without a picture one.
  */
  @OnEvent({ name: 'AppBootstrap', workers: [ImmichWorker.Api] })
  async onBootstrap() {
    try {
      await this.logFoldReport();
      const family = await this.familyRepository.getAnyFamily();
      if (family) {
        await this.repairCovers(family.id);
        await this.queueOldFileCleanup(family.id);
      }
    } catch (error) {
      this.logger.error(`Family people could not be brought up to date at startup: ${error}`);
    }
  }

  /** Every person the upgrade folded into another (or left for a person to look at), once, in the server log. */
  private async logFoldReport() {
    const rows = await this.familyRepository.takeUnloggedFoldReport();
    for (const row of rows) {
      this.logger.warn(
        `People upgrade: ${row.action} "${row.name}"${row.birthDate ? ` (born ${row.birthDate})` : ''}: ` +
          `${row.otherPersonGroupId} -> ${row.keptPersonGroupId}, ${row.facesMoved} faces moved; ${row.detail}`,
      );
    }
  }

  /**
  The picture files of the per-member person copies the upgrade deleted, deleted one by one; any that cannot be
  deleted are kept in the list for the next run. They never wait on a picture that cannot be cut (a missing preview file fails on every attempt): a person still
  without one is named in the log, and a file that a person still points to is never deleted. Called at startup and
  after each picture is cut (one run at a time).
  */
  async queueOldFileCleanup(familyId: string) {
    const stored = await this.systemMetadataRepository.get(SystemMetadataKey.FamilyPersonFileCleanup);
    const stale = stored?.paths ?? [];
    if (stale.length === 0) {
      if (stored) {
        await this.systemMetadataRepository.delete(SystemMetadataKey.FamilyPersonFileCleanup);
      }
      return;
    }
    const pending = await this.familyRepository.getPeopleWithoutCover(familyId);
    for (const person of pending) {
      this.logger.warn(
        `Person ${person.personGroupId}${person.name ? ` ("${person.name}")` : ''} has no picture yet; ` +
          'deleting the old per-member picture files anyway',
      );
    }
    const referenced = await this.familyRepository.getReferencedPicturePaths(stale);
    const list = stale.filter((path) => !referenced.has(path));
    if (cleaningOldFiles) {
      return;
    }
    cleaningOldFiles = true;
    try {
      // deleted here, not by a job that always reports success: a file that cannot be deleted stays in the list
      // and is tried again at the next startup and the next cut
      const failed: string[] = [];
      for (const path of list) {
        try {
          await this.storageRepository.unlink(path);
        } catch (error) {
          failed.push(path);
          this.logger.warn(`Could not delete the old picture file ${path}, will retry: ${error}`);
        }
      }
      if (failed.length > 0) {
        await this.systemMetadataRepository.set(SystemMetadataKey.FamilyPersonFileCleanup, { paths: failed });
      } else {
        await this.systemMetadataRepository.delete(SystemMetadataKey.FamilyPersonFileCleanup);
      }
      this.logger.log(
        `Deleted ${list.length - failed.length} picture files of the old per-member person copies` +
          (failed.length > 0 ? `, ${failed.length} left to retry` : ''),
      );
    } finally {
      cleaningOldFiles = false;
    }
  }

  /**
  Photos left the family's view (trashed or deleted, or moved to the Locked folder or hidden) or came back from
  the trash: any person whose picture was cut from one that left loses it, and anyone without a picture gets a
  face from a photo the family can see, if there is one.
  */
  async onAssetsLeftFamilyView(userId: string) {
    const membership = await this.familyRepository.getMembership(userId);
    if (membership) {
      await this.repairCovers(membership.familyId);
    }
  }

  @OnEvent({ name: 'AssetTrashAll' })
  async onAssetTrashAll({ userId }: ArgOf<'AssetTrashAll'>) {
    await this.onAssetsLeftFamilyView(userId);
  }

  @OnEvent({ name: 'AssetDeleteAll' })
  async onAssetDeleteAll({ userId }: ArgOf<'AssetDeleteAll'>) {
    await this.onAssetsLeftFamilyView(userId);
  }

  /** Photos back from the trash: a person left with no picture when they went gets one from them again. */
  @OnEvent({ name: 'AssetRestoreAll' })
  async onAssetRestoreAll({ userId }: ArgOf<'AssetRestoreAll'>) {
    await this.onAssetsLeftFamilyView(userId);
  }

  private async checkLink(
    membership: FamilyMembership,
    auth: AuthDto,
    person: Selectable<FamilyPersonTable>,
    linkedUserId: string | null,
  ) {
    const isAdmin = membership.role === FamilyRole.Admin;
    const touchesSomeoneElse =
      (linkedUserId !== null && linkedUserId !== auth.user.id) ||
      (person.linkedUserId !== null && person.linkedUserId !== auth.user.id);
    if (touchesSomeoneElse && !isAdmin) {
      throw new ForbiddenException('You can only link yourself; ask an admin to link someone else');
    }
    if (!linkedUserId) {
      return;
    }
    const members = await this.familyRepository.getMemberIds(membership.familyId);
    if (!members.includes(linkedUserId)) {
      throw new BadRequestException('That user is not in the family');
    }
    const people = await this.familyRepository.getFamilyPeople(membership.familyId);
    const other = people.find(
      (item) => item.linkedUserId === linkedUserId && item.personGroupId !== person.personGroupId,
    );
    if (other) {
      throw new BadRequestException(`That account is already linked to ${other.name || 'another person'}`);
    }
  }

  private async requirePerson(membership: FamilyMembership, id: string) {
    const person = await this.familyRepository.getFamilyPerson(membership.familyId, id);
    if (!person) {
      throw new BadRequestException('Person not found in the family');
    }
    return person;
  }

  private async requireFamilyAsset(membership: FamilyMembership, assetId: string) {
    const ids = await this.familyRepository.getFamilyAssetIds(membership.familyId, [assetId]);
    if (!ids.has(assetId)) {
      throw new BadRequestException('Photo not found in the family library');
    }
  }

  private async getGraph(familyId: string): Promise<FamilyGraph> {
    const [people, relations] = await Promise.all([
      this.familyRepository.getFamilyPeople(familyId),
      this.familyRepository.getRelations(familyId),
    ]);
    return new FamilyGraph(
      this.toGraphPeople(people),
      relations.map((relation) => this.toStored(relation)),
    );
  }

  private toGraphPeople(
    people: Array<{
      personGroupId: string;
      gender: string | null;
      kind: string | null;
      hasPetFaces?: boolean | number | null;
    }>,
  ) {
    return people.map((person) => ({
      id: person.personGroupId,
      gender: (person.gender as Gender) ?? null,
      pet: isPetKind(person),
    }));
  }

  private toStored(relation: Selectable<FamilyRelationTable>): StoredRelation {
    return {
      id: relation.id,
      personId: relation.personGroupId,
      relatedPersonId: relation.relatedPersonGroupId,
      type: relation.type as RelationType,
      qualifier: relation.qualifier as RelationQualifier | null,
      label: relation.label,
    };
  }

  private mapRelation(relation: Selectable<FamilyRelationTable>): FamilyRelationResponseDto {
    const stored = this.toStored(relation);
    return {
      id: stored.id,
      personId: stored.personId,
      relatedPersonId: stored.relatedPersonId,
      type: stored.type,
      qualifier: stored.qualifier,
      label: stored.label,
    };
  }

  private mapPerson(person: PersonRow, graph: FamilyGraph, me: string | undefined): FamilyPersonResponseDto {
    const relationToMe: Relationship | null = me ? graph.relationship(me, person.personGroupId) : null;
    return {
      id: person.personGroupId,
      name: person.name,
      birthDate: person.birthDate,
      deathDate: person.deathDate,
      gender: (person.gender as 'female' | 'male' | null) ?? null,
      bio: person.bio,
      linkedUserId: person.linkedUserId,
      faceCount: Number(person.faceCount ?? 0),
      // set by hand, or a pet because pet recognition found its photos
      kind: person.kind === 'pet' || person.kind === 'person' ? person.kind : person.hasPetFaces ? 'pet' : 'person',
      isHidden: person.isHidden,
      // the family record changes when its picture is rewritten: a new value means a new picture
      updatedAt: new Date(person.updatedAt).toISOString(),
      relationToMe,
    };
  }

  private async recordHistory(
    membership: FamilyMembership,
    auth: AuthDto,
    action: FamilyHistoryAction,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    entityType = 'person',
  ) {
    await this.familyRepository.addHistory({
      familyId: membership.familyId,
      userId: auth.user.id,
      action,
      entityType,
      entityId,
      before,
      after,
    });
  }
}
