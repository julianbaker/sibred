/* eslint-disable unicorn/no-await-expression-member, unicorn/consistent-function-scoping, unicorn/no-unnecessary-parameters */
import { NotFoundException } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AssetEditAction, MirrorAxis } from 'src/dtos/editing.dto.js';
import { AssetFaceCreateDto } from 'src/dtos/person.dto.js';
import { AssetFileType, JobName, SourceType } from 'src/enum.js';
import { RelationType } from 'src/family/family-relations.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { AssetJobRepository } from 'src/repositories/asset-job.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { ClusterGroupRepository } from 'src/repositories/cluster-group.repository.js';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { JobRepository } from 'src/repositories/job.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MachineLearningRepository } from 'src/repositories/machine-learning.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { SearchRepository } from 'src/repositories/search.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { SystemMetadataRepository } from 'src/repositories/system-metadata.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { DB } from 'src/schema/index.js';
import { PersonService } from 'src/services/person.service.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (db?: Kysely<DB>) => {
  const result = newMediumService(PersonService, {
    database: db || defaultDatabase,
    real: [
      AccessRepository,
      AssetJobRepository,
      FamilyRepository,
      ConfigRepository,
      CryptoRepository,
      DatabaseRepository,
      PersonRepository,
      AssetRepository,
      AssetEditRepository,
      SearchRepository,
      SystemMetadataRepository,
      UserRepository,
      ClusterGroupRepository,
    ],
    mock: [JobRepository, LoggingRepository, StorageRepository, MachineLearningRepository],
  });
  result.ctx.getMock(JobRepository).queue.mockResolvedValue();
  result.ctx.getMock(JobRepository).queueAll.mockResolvedValue();
  result.ctx.getMock(StorageRepository).unlink.mockResolvedValue();
  result.ctx.getMock(StorageRepository).crawl.mockResolvedValue([]);
  return result;
};

type Ctx = MediumTestContext<typeof PersonService>;

/** An admin, a member and a viewer of one family, all in the server's one recognition scope. */
const newFamily = async (ctx: Ctx, roles: FamilyRole[] = [FamilyRole.Admin, FamilyRole.Member, FamilyRole.Viewer]) => {
  const clusterGroupId = await ctx.get(ClusterGroupRepository).getOrCreateScope();
  const users = [];
  for (const role of roles) {
    users.push({ ...(await ctx.newUser({ clusterGroupId })).user, role });
  }
  const family = await ctx.database
    .insertInto('family')
    .values({ clusterGroupId })
    .returning('id')
    .executeTakeFirstOrThrow();
  await ctx.database
    .insertInto('family_member')
    .values(users.map((user) => ({ userId: user.id, familyId: family.id, role: user.role })))
    .execute();
  return {
    familyId: family.id,
    clusterGroupId,
    users,
    auths: users.map((user) => factory.auth({ user })),
  };
};

/** A unit vector: faces on the same axis are the same person, faces on different axes never match. */
const embedding = (axis: number) => '[' + Array.from({ length: 512 }, (_, index) => (index === axis ? 1 : 0)) + ']';

const addFace = async (
  ctx: Ctx,
  {
    ownerId,
    axis,
    personGroupId = null,
    sourceType = SourceType.MachineLearning,
  }: {
    ownerId: string;
    axis: number;
    personGroupId?: string | null;
    sourceType?: SourceType;
  },
) => {
  const { asset } = await ctx.newAsset({ ownerId });
  const id = factory.uuid();
  await ctx.database.insertInto('asset_face').values({ id, assetId: asset.id, sourceType, personGroupId }).execute();
  await ctx.database
    .insertInto('face_search')
    .values({ faceId: id, embedding: embedding(axis) })
    .execute();
  return id;
};

const countRows = async (ctx: Ctx) => {
  const count = async (table: 'person_group' | 'family_person') =>
    Number(
      (
        await ctx.database
          .selectFrom(table)
          .select((eb) => eb.fn.countAll().as('n'))
          .executeTakeFirstOrThrow()
      ).n,
    );
  return { groups: await count('person_group'), people: await count('family_person') };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

beforeEach(async () => {
  process.env.IMMICH_FAMILY_ENABLED = 'true';
  // the database is shared by the specs of this file: start from no people and no faces
  await defaultDatabase.deleteFrom('family').execute();
  await defaultDatabase.deleteFrom('person_group').execute();
  await defaultDatabase.deleteFrom('asset_face').execute();
});

afterEach(() => {
  delete process.env.IMMICH_FAMILY_ENABLED;
});

describe(PersonService.name, () => {
  describe('access', () => {
    it('refuses someone who is in no family', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      const { user: stranger } = await ctx.newUser();

      await expect(sut.getById(factory.auth({ user: stranger }), personGroupId)).rejects.toThrow();
      await expect(sut.getAll(factory.auth({ user: stranger }), { page: 1, size: 10 })).rejects.toThrow(
        'not in a family',
      );
    });

    it('refuses a removed member', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      await ctx.database
        .updateTable('family_member')
        .set({ removedAt: new Date() })
        .where('userId', '=', users[1].id)
        .execute();

      await expect(sut.getById(auths[1], personGroupId)).rejects.toThrow();
    });
  });

  describe('getAll and getById', () => {
    it('lists the same people for every member, counting the faces of all of them', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      await addFace(ctx, { ownerId: users[0].id, axis: 1, personGroupId });
      await addFace(ctx, { ownerId: users[1].id, axis: 1, personGroupId });

      for (const auth of auths) {
        const { people } = await sut.getAll(auth, { page: 1, size: 10 });
        expect(people.map((person) => person.id)).toEqual([personGroupId]);
        expect(await sut.getById(auth, personGroupId)).toEqual(expect.objectContaining({ name: 'Amy' }));
      }
    });

    it('serves one thumbnail per person, the same to every member', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      const faceId = await addFace(ctx, { ownerId: users[0].id, axis: 1, personGroupId });
      await ctx
        .get(PersonRepository)
        .update(personGroupId, { faceAssetId: faceId, thumbnailPath: '/data/thumbs/people/am/y.jpeg' });

      const paths = await Promise.all(auths.map((auth) => sut.getThumbnail(auth, personGroupId)));

      expect(new Set(paths.map((response) => response.path))).toEqual(new Set(['/data/thumbs/people/am/y.jpeg']));
    });

    it('fails to serve a thumbnail when there is none', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });

      await expect(sut.getThumbnail(auths[0], personGroupId)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update', () => {
    it('hides a person for the whole family, and stars one for the member only', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      await addFace(ctx, { ownerId: users[0].id, axis: 1, personGroupId });

      await sut.update(auths[1], personGroupId, { isHidden: true, isFavorite: true });

      const admin = await sut.getById(auths[0], personGroupId);
      const member = await sut.getById(auths[1], personGroupId);
      expect(admin).toEqual(expect.objectContaining({ isHidden: true, isFavorite: false }));
      expect(member).toEqual(expect.objectContaining({ isHidden: true, isFavorite: true }));
      expect((await sut.getAll(auths[0], { page: 1, size: 10 })).people).toEqual([]);
      expect((await sut.getAll(auths[2], { page: 1, size: 10 })).people).toEqual([]);
    });

    it('lets a viewer star a person, but not name, hide or date them', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      const viewer = auths[2];

      await expect(sut.update(viewer, personGroupId, { name: 'Changed' })).rejects.toThrow();
      await expect(sut.update(viewer, personGroupId, { isHidden: true })).rejects.toThrow();
      await expect(sut.update(viewer, personGroupId, { birthDate: '2000-01-01' })).rejects.toThrow();
      await expect(sut.update(viewer, personGroupId, { isFavorite: true })).resolves.toEqual(
        expect.objectContaining({ name: 'Amy', isHidden: false, isFavorite: true }),
      );
    });

    it('names a person for everyone', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, {});

      await sut.update(auths[1], personGroupId, { name: 'Amy', birthDate: '1960-02-20' });

      for (const auth of auths) {
        expect(await sut.getById(auth, personGroupId)).toEqual(
          expect.objectContaining({ name: 'Amy', birthDate: '1960-02-20' }),
        );
      }
    });
  });

  describe('create', () => {
    it('creates one family person and its person group, and nothing per member', async () => {
      const { ctx, sut } = setup();
      const { auths } = await newFamily(ctx);

      const person = await sut.create(auths[1], { name: 'New', isFavorite: true });

      expect(await countRows(ctx)).toEqual({ groups: 1, people: 1 });
      expect(person).toEqual(expect.objectContaining({ name: 'New', isFavorite: true }));
      expect(await sut.getById(auths[0], person.id)).toEqual(expect.objectContaining({ isFavorite: false }));
    });

    it('is refused for a viewer', async () => {
      const { ctx, sut } = setup();
      const { auths } = await newFamily(ctx);

      await expect(sut.create(auths[2], { name: 'New' })).rejects.toThrow();
      expect(await countRows(ctx)).toEqual({ groups: 0, people: 0 });
    });
  });

  describe('reassignFaces', () => {
    it('lets a member move a face of another member to a person', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      const { asset } = await ctx.newAsset({ ownerId: users[0].id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id });

      await sut.reassignFacesById(auths[0], personGroupId, { id: assetFace.id });

      const face = await ctx.database
        .selectFrom('asset_face')
        .select('personGroupId')
        .where('id', '=', assetFace.id)
        .executeTakeFirstOrThrow();
      expect(face.personGroupId).toBe(personGroupId);
    });

    it('is refused for a viewer', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      const { asset } = await ctx.newAsset({ ownerId: users[0].id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id });

      await expect(sut.reassignFacesById(auths[2], personGroupId, { id: assetFace.id })).rejects.toThrow();
    });
  });

  describe('delete', () => {
    it('deletes a person for the family, and refuses someone in the family tree', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const repository = ctx.get(PersonRepository);
      const [lonely, related, other] = [
        await repository.createPerson(familyId, { name: 'Lonely' }),
        await repository.createPerson(familyId, { name: 'Related' }),
        await repository.createPerson(familyId, { name: 'Other' }),
      ];
      await ctx.database
        .insertInto('family_relation')
        .values({
          familyId,
          personGroupId: related,
          relatedPersonGroupId: other,
          type: RelationType.Friend,
          createdById: users[0].id,
        })
        .execute();

      await expect(sut.delete(auths[1], related)).rejects.toThrow('family tree');
      await sut.delete(auths[1], lonely);

      expect(
        await ctx.database
          .selectFrom('family_person')
          .select('personGroupId')
          .where('personGroupId', '=', lonely)
          .execute(),
      ).toEqual([]);
      expect(
        await ctx.database
          .selectFrom('family_person')
          .select('personGroupId')
          .where('personGroupId', '=', related)
          .execute(),
      ).toHaveLength(1);
    });

    it('is refused for a viewer', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const personGroupId = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });

      await expect(sut.delete(auths[2], personGroupId)).rejects.toThrow();
    });
  });

  describe('mergePeople', () => {
    it('folds faces, relations, cover and favorites into the first person, for the whole family', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const repository = ctx.get(PersonRepository);
      const [target, source, friend] = [
        await repository.createPerson(familyId, { name: 'Amy' }),
        await repository.createPerson(familyId, { name: 'Amelia' }),
        await repository.createPerson(familyId, { name: 'Friend' }),
      ];
      const sourceFace = await addFace(ctx, { ownerId: users[1].id, axis: 1, personGroupId: source });
      await addFace(ctx, { ownerId: users[0].id, axis: 1, personGroupId: target });
      await repository.update(source, { faceAssetId: sourceFace, thumbnailPath: '/data/thumbs/people/so/urce.jpeg' });
      await ctx.database
        .insertInto('family_relation')
        .values({
          familyId,
          personGroupId: source,
          relatedPersonGroupId: friend,
          type: RelationType.Friend,
          createdById: users[0].id,
        })
        .execute();
      await repository.setFavorite(users[1].id, source, true);
      await repository.setFavorite(users[0].id, target, true);

      const results = await sut.mergePeople(auths[1], { ids: [target, source] });

      expect(results).toEqual([
        { id: target, success: true },
        { id: source, success: true },
      ]);
      const people = await ctx.database
        .selectFrom('family_person')
        .select(['personGroupId', 'faceAssetId', 'thumbnailPath'])
        .execute();
      expect(people.map((person) => person.personGroupId).sort()).toEqual([target, friend].sort());
      // the target had no cover, so it took the source's, picture file and all
      expect(people.find((person) => person.personGroupId === target)).toEqual(
        expect.objectContaining({ faceAssetId: sourceFace, thumbnailPath: '/data/thumbs/people/so/urce.jpeg' }),
      );
      const faces = await ctx.database.selectFrom('asset_face').select('personGroupId').execute();
      expect(faces.every((face) => face.personGroupId === target)).toBe(true);
      const relations = await ctx.database
        .selectFrom('family_relation')
        .select(['personGroupId', 'relatedPersonGroupId'])
        .execute();
      // a friendship has no direction: the pair is stored in either order
      expect(relations).toHaveLength(1);
      expect([relations[0].personGroupId, relations[0].relatedPersonGroupId].toSorted()).toEqual(
        [target, friend].toSorted(),
      );
      const favorites = await ctx.database
        .selectFrom('family_person_favorite')
        .select(['userId', 'personGroupId'])
        .execute();
      expect(favorites.map((favorite) => [favorite.userId, favorite.personGroupId].join('/')).toSorted()).toEqual(
        [`${users[0].id}/${target}`, `${users[1].id}/${target}`].toSorted(),
      );
      expect(await ctx.database.selectFrom('person_group').select('id').where('id', '=', source).execute()).toEqual([]);
    });

    it('repoints an invite link and an invite request for a merged person to the person they became', async () => {
      const { ctx, sut } = setup();
      const { familyId, users, auths } = await newFamily(ctx);
      const repository = ctx.get(PersonRepository);
      const [target, source] = [
        await repository.createPerson(familyId, { name: 'Amy' }),
        await repository.createPerson(familyId, { name: 'Amelia' }),
      ];
      const invite = await ctx.database
        .insertInto('family_invite')
        .values({
          familyId,
          tokenHash: Buffer.from(factory.uuid()),
          role: FamilyRole.Member,
          expiresAt: new Date(Date.now() + 86_400_000),
          personId: source,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const request = await ctx.database
        .insertInto('family_invite_request')
        .values({ familyId, requestedById: users[1].id, name: 'Amelia', personId: source })
        .returning('id')
        .executeTakeFirstOrThrow();

      await sut.mergePeople(auths[0], { ids: [target, source] });

      expect(
        (
          await ctx.database
            .selectFrom('family_invite')
            .select('personId')
            .where('id', '=', invite.id)
            .executeTakeFirstOrThrow()
        ).personId,
      ).toBe(target);
      expect(
        (
          await ctx.database
            .selectFrom('family_invite_request')
            .select('personId')
            .where('id', '=', request.id)
            .executeTakeFirstOrThrow()
        ).personId,
      ).toBe(target);
    });

    it('records the merge in the history, in the same step', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const repository = ctx.get(PersonRepository);
      const [target, source] = [
        await repository.createPerson(familyId, { name: 'Amy' }),
        await repository.createPerson(familyId, { name: 'Amelia' }),
      ];

      await sut.mergePeople(auths[0], { ids: [target, source] });

      const history = await ctx.database
        .selectFrom('family_history')
        .select(['action', 'entityId'])
        .where('entityId', '=', target)
        .execute();
      expect(history).toEqual([{ action: 'person.merge', entityId: target }]);
    });

    it('refuses when the person to keep cannot be changed, and merges nothing', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const repository = ctx.get(PersonRepository);
      const [source] = [await repository.createPerson(familyId, { name: 'Amelia' })];

      await expect(sut.mergePeople(auths[0], { ids: [factory.uuid(), source] })).rejects.toThrow();
      expect(await countRows(ctx)).toEqual({ groups: 1, people: 1 });
    });

    it('is refused for a viewer', async () => {
      const { ctx, sut } = setup();
      const { familyId, auths } = await newFamily(ctx);
      const repository = ctx.get(PersonRepository);
      const [target, source] = [
        await repository.createPerson(familyId, { name: 'Amy' }),
        await repository.createPerson(familyId, { name: 'Amelia' }),
      ];

      const results = await sut.mergePeople(auths[2], { ids: [target, source] }).catch(() => []);

      expect(results.every((result) => !result.success)).toBe(true);
      expect(await countRows(ctx)).toEqual({ groups: 2, people: 2 });
    });
  });

  describe('recognition', () => {
    const recognize = async (sut: PersonService, ids: string[]) => {
      for (const id of ids) {
        await sut.handleRecognizeFaces({ id, deferred: true });
      }
    };

    it("joins one family person across two members' photos", async () => {
      const { ctx, sut } = setup();
      const { users } = await newFamily(ctx);
      const faces = [
        await addFace(ctx, { ownerId: users[0].id, axis: 7 }),
        await addFace(ctx, { ownerId: users[1].id, axis: 7 }),
        await addFace(ctx, { ownerId: users[0].id, axis: 7 }),
      ];

      await recognize(sut, faces);

      const rows = await ctx.database
        .selectFrom('asset_face')
        .select('personGroupId')
        .where('id', 'in', faces)
        .execute();
      expect(new Set(rows.map((row) => row.personGroupId)).size).toBe(1);
      expect(rows[0].personGroupId).not.toBeNull();
      expect(await countRows(ctx)).toEqual({ groups: 1, people: 1 });
    });

    it("matches a new member's photos to the people the family already has, copying nothing", async () => {
      const { ctx, sut } = setup();
      const { familyId, clusterGroupId, users } = await newFamily(ctx, [FamilyRole.Admin]);
      const known = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      await addFace(ctx, { ownerId: users[0].id, axis: 3, personGroupId: known });
      const { user: newcomer } = await ctx.newUser({ clusterGroupId });
      await ctx.database
        .insertInto('family_member')
        .values({ userId: newcomer.id, familyId, role: FamilyRole.Member })
        .execute();
      const before = await countRows(ctx);
      const face = await addFace(ctx, { ownerId: newcomer.id, axis: 3 });

      await recognize(sut, [face]);

      const row = await ctx.database
        .selectFrom('asset_face')
        .select('personGroupId')
        .where('id', '=', face)
        .executeTakeFirstOrThrow();
      expect(row.personGroupId).toBe(known);
      expect(await countRows(ctx)).toEqual(before);
    });

    it("keeps matching against a removed member's photos, and a face of theirs joins the same person", async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx, [FamilyRole.Admin, FamilyRole.Member]);
      const known = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      await addFace(ctx, { ownerId: users[1].id, axis: 5, personGroupId: known });
      await ctx.database
        .updateTable('family_member')
        .set({ removedAt: new Date() })
        .where('userId', '=', users[1].id)
        .execute();
      const face = await addFace(ctx, { ownerId: users[0].id, axis: 5 });

      await recognize(sut, [face]);

      const row = await ctx.database
        .selectFrom('asset_face')
        .select('personGroupId')
        .where('id', '=', face)
        .executeTakeFirstOrThrow();
      expect(row.personGroupId).toBe(known);
      expect(await countRows(ctx)).toEqual({ groups: 1, people: 1 });
    });

    it('does not join a pet to a person, or a person to a pet', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx, [FamilyRole.Admin]);
      const person = await ctx.get(PersonRepository).createPerson(familyId, { name: 'Amy' });
      await addFace(ctx, { ownerId: users[0].id, axis: 9, personGroupId: person });
      const pet = await addFace(ctx, { ownerId: users[0].id, axis: 9, sourceType: SourceType.Pet });
      const human = await addFace(ctx, { ownerId: users[0].id, axis: 9 });

      await sut.handleRecognizeFaces({ id: pet, deferred: true });
      await sut.handleRecognizeFaces({ id: human, deferred: true });

      const petRow = await ctx.database
        .selectFrom('asset_face')
        .select('personGroupId')
        .where('id', '=', pet)
        .executeTakeFirstOrThrow();
      const humanRow = await ctx.database
        .selectFrom('asset_face')
        .select('personGroupId')
        .where('id', '=', human)
        .executeTakeFirstOrThrow();
      expect(petRow.personGroupId).toBeNull();
      expect(humanRow.personGroupId).toBe(person);
    });

    it('creates the person group and the family person directly, with the face as the cover', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx, [FamilyRole.Admin]);
      const faces = [
        await addFace(ctx, { ownerId: users[0].id, axis: 11 }),
        await addFace(ctx, { ownerId: users[0].id, axis: 11 }),
        await addFace(ctx, { ownerId: users[0].id, axis: 11 }),
      ];

      await recognize(sut, [faces[0]]);

      const people = await ctx.database.selectFrom('family_person').select(['familyId', 'faceAssetId']).execute();
      expect(people).toEqual([{ familyId, faceAssetId: faces[0] }]);
      expect(ctx.getMock(JobRepository).queue).toHaveBeenCalledWith({
        name: JobName.PersonGenerateThumbnail,
        data: { personGroupId: expect.any(String) },
      });
    });
  });

  describe('handleQueueRecognizeFaces', () => {
    it('forgets who the machine recognized, deletes the people nobody wrote anything about, and queues every face again', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx, [FamilyRole.Admin]);
      const jobRepo = ctx.getMock(JobRepository);
      jobRepo.waitForQueueCompletion.mockResolvedValue();
      jobRepo.getJobCounts.mockResolvedValue({ active: 0, waiting: 0, completed: 0, delayed: 0, failed: 0 });
      const repository = ctx.get(PersonRepository);
      const unnamed = await repository.createPerson(familyId, {});
      const named = await repository.createPerson(familyId, { name: 'Amy' });
      const faceA = await addFace(ctx, { ownerId: users[0].id, axis: 1, personGroupId: unnamed });
      const faceB = await addFace(ctx, { ownerId: users[0].id, axis: 2, personGroupId: named });

      await sut.handleQueueRecognizeFaces({ force: true });

      const remaining = await ctx.database.selectFrom('family_person').select('personGroupId').execute();
      expect(remaining).toEqual([{ personGroupId: named }]);
      const queued = jobRepo.queueAll.mock.calls
        .flat()
        .flat()
        .map((job) => (job as { data: { id: string } }).data.id);
      expect(queued.toSorted()).toEqual([faceA, faceB].toSorted());
    });
  });

  describe('handleDetectFaces', () => {
    it('should prefer an edited preview file', async () => {
      const { sut, ctx } = setup();
      const config = await ctx.getConfig();
      const { user } = await ctx.newUser();
      const { asset } = await ctx.newAsset({ ownerId: user.id });
      await ctx.newExif({ assetId: asset.id, description: '' });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        isEdited: true,
        path: 'edited_file.jpg',
      });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        isEdited: false,
        path: 'unedited_file.jpg',
      });
      ctx
        .getMock(MachineLearningRepository)
        .detectFaces.mockResolvedValue({ imageHeight: 42, imageWidth: 69, faces: [] });

      await sut.handleDetectFaces({ id: asset.id });

      expect(ctx.getMock(MachineLearningRepository).detectFaces).toHaveBeenCalledWith(
        'edited_file.jpg',
        config.machineLearning.facialRecognition,
      );
    });
  });

  describe('createFace', () => {
    it('should store and retrieve the face as-is when there are no edits', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 200,
        x: 50,
        y: 50,
        width: 150,
        height: 150,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      // retrieve an asset's faces
      const faces = sut.getFacesById(auth, { id: asset.id });

      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 50,
            boundingBoxX2: 200,
            boundingBoxY2: 200,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 150, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 50,
              width: 150,
              height: 200,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 150,
        imageHeight: 200,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      // retrieve an asset's faces
      const faces = sut.getFacesById(auth, { id: asset.id });

      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 0,
            boundingBoxY1: 0,
            boundingBoxX2: 100,
            boundingBoxY2: 100,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });

      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toHaveLength(1);
      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 50,
            boundingBoxX2: 150,
            boundingBoxY2: 150,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Rotate 90)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 100, height: 200 });
      await ctx.newExif({ assetId: asset.id, exifImageWidth: 200, exifImageHeight: 100 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 100,
        imageHeight: 200,
        x: 25,
        y: 50,
        width: 10,
        height: 10,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: expect.closeTo(25, 1),
            boundingBoxY1: expect.closeTo(50, 1),
            boundingBoxX2: expect.closeTo(35, 1),
            boundingBoxY2: expect.closeTo(60, 1),
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 65,
            boundingBoxX2: 60,
            boundingBoxY2: 75,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Mirror Horizontal)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 100, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 100,
        x: 50,
        y: 25,
        width: 100,
        height: 50,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 25,
            boundingBoxX2: 150,
            boundingBoxY2: 75,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 25,
            boundingBoxX2: 150,
            boundingBoxY2: 75,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop + Rotate)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 150 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 0,
              width: 150,
              height: 200,
            },
          },
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 150,
        x: 50,
        y: 25,
        width: 10,
        height: 20,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: expect.closeTo(50, 1),
            boundingBoxY1: expect.closeTo(25, 1),
            boundingBoxX2: expect.closeTo(60, 1),
            boundingBoxY2: expect.closeTo(45, 1),
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 75,
            boundingBoxY1: 140,
            boundingBoxX2: 95,
            boundingBoxY2: 150,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop + Mirror)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 150, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 100, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 0,
              width: 150,
              height: 100,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 150,
        imageHeight: 100,
        x: 25,
        y: 25,
        width: 75,
        height: 50,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 25,
            boundingBoxY1: 25,
            boundingBoxX2: 100,
            boundingBoxY2: 75,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 100,
            boundingBoxY1: 25,
            boundingBoxX2: 175,
            boundingBoxY2: 75,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Rotate + Mirror)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 200, height: 150 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 150 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 200,
        imageHeight: 150,
        x: 50,
        y: 25,
        width: 15,
        height: 20,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: expect.closeTo(50, 1),
            boundingBoxY1: expect.closeTo(25, 1),
            boundingBoxX2: expect.closeTo(65, 1),
            boundingBoxY2: expect.closeTo(45, 1),
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 25,
            boundingBoxY1: 50,
            boundingBoxX2: 45,
            boundingBoxY2: 65,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates when the asset is edited (Crop + Rotate + Mirror)', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 150, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 200 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 50,
              y: 25,
              width: 100,
              height: 150,
            },
          },
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 270,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 150,
        imageHeight: 150,
        x: 25,
        y: 50,
        width: 75,
        height: 50,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 25,
            boundingBoxY1: 49,
            boundingBoxX2: 99,
            boundingBoxY2: 100,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 50,
            boundingBoxY1: 75,
            boundingBoxX2: 100,
            boundingBoxY2: 150,
          }),
        ]),
      );
    });

    it('should properly transform the coordinates with multiple mirrors in sequence', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 100, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 100, exifImageWidth: 100 });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Vertical,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 100,
        imageHeight: 100,
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 10,
            boundingBoxY1: 10,
            boundingBoxX2: 90,
            boundingBoxY2: 90,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 10,
            boundingBoxY1: 10,
            boundingBoxX2: 90,
            boundingBoxY2: 90,
          }),
        ]),
      );
    });

    it('should properly handle exif orientation when creating a face on an edited asset', async () => {
      const { sut, ctx } = setup();
      const { user } = await ctx.newUser();
      const { person } = await ctx.newPerson({ ownerId: user.id });
      const { asset } = await ctx.newAsset({ id: factory.uuid(), ownerId: user.id, width: 100, height: 100 });
      await ctx.newExif({ assetId: asset.id, exifImageHeight: 200, exifImageWidth: 100, orientation: '6' });
      ctx.getMock(JobRepository).queueAll.mockResolvedValue();

      await ctx.newEdits(asset.id, {
        edits: [
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Horizontal,
            },
          },
          {
            action: AssetEditAction.Mirror,
            parameters: {
              axis: MirrorAxis.Vertical,
            },
          },
        ],
      });

      const auth = factory.auth({ user });

      const dto: AssetFaceCreateDto = {
        imageWidth: 100,
        imageHeight: 100,
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        personId: person.personGroupId,
        assetId: asset.id,
      };

      await sut.createFace(auth, dto);

      const faces = sut.getFacesById(auth, { id: asset.id });
      await expect(faces).resolves.toHaveLength(1);
      await expect(faces).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 110,
            boundingBoxY1: 10,
            boundingBoxX2: 190,
            boundingBoxY2: 90,
          }),
        ]),
      );

      // remove edits and verify the stored coordinates map to the original image
      await ctx.newEdits(asset.id, { edits: [] });
      const facesAfterRemovingEdits = sut.getFacesById(auth, { id: asset.id });

      await expect(facesAfterRemovingEdits).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            person: expect.objectContaining({ id: person.personGroupId }),
            boundingBoxX1: 10,
            boundingBoxY1: 10,
            boundingBoxX2: 90,
            boundingBoxY2: 90,
          }),
        ]),
      );
    });
  });
});
