/* eslint-disable unicorn/no-await-expression-member */
import { Kysely } from 'kysely';
import { AssetFileType, AssetVisibility, SourceType } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PersonRepository, type PersonSearchOptions } from 'src/repositories/person.repository.js';
import { DB } from 'src/schema/index.js';
import { BaseService } from 'src/services/base.service.js';
import { MediumTestContext, newMediumService } from 'test/medium.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (db?: Kysely<DB>) => {
  const { ctx } = newMediumService(BaseService, {
    database: db || defaultDatabase,
    real: [],
    mock: [LoggingRepository],
  });
  return { ctx, sut: ctx.get(PersonRepository) };
};

/** A family of the given size: its members, and the family itself. */
const newFamily = async (ctx: MediumTestContext, size = 2) => {
  const users = [];
  for (let index = 0; index < size; index++) {
    users.push((await ctx.newUser()).user);
  }
  const family = await ctx.database
    .insertInto('family')
    .values({ clusterGroupId: users[0].clusterGroupId })
    .returning('id')
    .executeTakeFirstOrThrow();
  await ctx.database
    .insertInto('family_member')
    .values(
      users.map((user, index) => ({
        userId: user.id,
        familyId: family.id,
        role: index === 0 ? FamilyRole.Admin : FamilyRole.Member,
      })),
    )
    .execute();
  return { familyId: family.id, users };
};

const listFor = async (
  sut: PersonRepository,
  familyId: string,
  userId: string,
  options?: Partial<PersonSearchOptions>,
) => {
  const { items } = await sut.getAllForFamily({ take: 100, skip: 0 }, userId, {
    familyId,
    withHidden: false,
    ...options,
  });
  return items;
};

/** Gives the person `count` visible faces on photos of the given uploader. */
const addFaces = async (ctx: MediumTestContext, ownerId: string, personGroupId: string, count = 1) => {
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const { asset } = await ctx.newAsset({ ownerId });
    const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId });
    ids.push(assetFace.id);
  }
  return ids;
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

const named = async (ctx: MediumTestContext, familyId: string, ownerId: string, name: string) => {
  const { person } = await ctx.newPerson({ familyId, name });
  await addFaces(ctx, ownerId, person.personGroupId);
  return person;
};

const faceRow = (ctx: MediumTestContext, id: string) =>
  ctx.database
    .selectFrom('asset_face')
    .select(['personGroupId', 'recognitionSkipped', 'deletedAt'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

describe(PersonRepository.name, () => {
  describe('createPerson', () => {
    it('creates the person group and the family person, in the family scope, and nothing else', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);

      const personGroupId = await sut.createPerson(familyId, { name: 'Amy' });

      const group = await ctx.database
        .selectFrom('person_group')
        .select('clusterGroupId')
        .where('id', '=', personGroupId)
        .executeTakeFirstOrThrow();
      expect(group.clusterGroupId).toBe(users[0].clusterGroupId);
      const rows = await ctx.database
        .selectFrom('family_person')
        .select(['familyId', 'name'])
        .where('personGroupId', '=', personGroupId)
        .execute();
      expect(rows).toEqual([{ familyId, name: 'Amy' }]);
    });
  });

  describe('getAllForFamily', () => {
    it('counts the faces of every member of the family, including a removed member', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx, 3);
      const personGroupId = await sut.createPerson(familyId, { name: 'Amy' });
      await addFaces(ctx, users[0].id, personGroupId, 2);
      await addFaces(ctx, users[1].id, personGroupId, 1);
      await addFaces(ctx, users[2].id, personGroupId, 3);
      await ctx.database
        .updateTable('family_member')
        .set({ removedAt: new Date() })
        .where('userId', '=', users[2].id)
        .execute();

      const items = await listFor(sut, familyId, users[0].id);

      expect(items).toEqual([expect.objectContaining({ personGroupId, name: 'Amy', faceCount: 6 })]);
    });

    it('ignores the photos of people outside the family and photos the family does not show', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const { user: outsider } = await ctx.newUser();
      const personGroupId = await sut.createPerson(familyId, { name: 'Amy' });
      await addFaces(ctx, users[0].id, personGroupId, 1);
      await addFaces(ctx, outsider.id, personGroupId, 5);
      const { asset: locked } = await ctx.newAsset({ ownerId: users[1].id, visibility: AssetVisibility.Locked });
      await ctx.newAssetFace({ assetId: locked.id, personGroupId });

      const items = await listFor(sut, familyId, users[0].id);

      expect(items).toEqual([expect.objectContaining({ personGroupId, faceCount: 1 })]);
    });

    it('lists an unnamed person only with enough faces, and a named one always', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const few = await sut.createPerson(familyId, {});
      const many = await sut.createPerson(familyId, {});
      const named = await sut.createPerson(familyId, { name: 'Bo' });
      await addFaces(ctx, users[0].id, few, 2);
      await addFaces(ctx, users[0].id, many, 3);
      await addFaces(ctx, users[0].id, named, 1);

      const items = await listFor(sut, familyId, users[1].id);

      expect(items.map((item) => item.personGroupId).sort()).toEqual([many, named].sort());
    });

    it('hides a hidden person for the whole family, and lists them with withHidden', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const personGroupId = await sut.createPerson(familyId, { name: 'Amy', isHidden: true });
      await addFaces(ctx, users[0].id, personGroupId);

      for (const user of users) {
        expect(await listFor(sut, familyId, user.id)).toEqual([]);
        const { items, hidden } = await sut.getAllForFamily({ take: 10, skip: 0 }, user.id, {
          familyId,
          withHidden: true,
        });
        expect(items).toEqual([expect.objectContaining({ personGroupId, isHidden: true })]);
        expect(hidden).toBe(1);
      }
    });

    it('stars a person for one member only, and lists their stars first', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const [first, second] = [
        await sut.createPerson(familyId, { name: 'Ann' }),
        await sut.createPerson(familyId, { name: 'Zed' }),
      ];
      await addFaces(ctx, users[0].id, first);
      await addFaces(ctx, users[0].id, second);
      await sut.setFavorite(users[1].id, second, true);

      const mine = await listFor(sut, familyId, users[0].id);
      const theirs = await listFor(sut, familyId, users[1].id);

      expect(mine.map((item) => [item.name, item.isFavorite])).toEqual([
        ['Ann', false],
        ['Zed', false],
      ]);
      expect(theirs.map((item) => [item.name, item.isFavorite])).toEqual([
        ['Zed', true],
        ['Ann', false],
      ]);
      expect((await listFor(sut, familyId, users[1].id, { isFavorite: true })).map((item) => item.name)).toEqual([
        'Zed',
      ]);
      expect(await listFor(sut, familyId, users[0].id, { isFavorite: true })).toEqual([]);
    });

    it('finds people by name', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const amy = await sut.createPerson(familyId, { name: 'Amélie' });
      const bo = await sut.createPerson(familyId, { name: 'Bo' });
      await addFaces(ctx, users[0].id, amy);
      await addFaces(ctx, users[0].id, bo);

      const items = await listFor(sut, familyId, users[0].id, { name: 'amelie' });

      expect(items.map((item) => item.personGroupId)).toEqual([amy]);
    });
  });

  describe('getByGroupId', () => {
    it("shows the viewer's own star", async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const personGroupId = await sut.createPerson(familyId, { name: 'Amy' });
      await sut.setFavorite(users[0].id, personGroupId, true);

      expect((await sut.getByGroupId(personGroupId, users[0].id))?.isFavorite).toBe(true);
      expect((await sut.getByGroupId(personGroupId, users[1].id))?.isFavorite).toBe(false);

      await sut.setFavorite(users[0].id, personGroupId, false);
      expect((await sut.getByGroupId(personGroupId, users[0].id))?.isFavorite).toBe(false);
    });

    it('shows a birth date known only to the year or month as none', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const partial = await sut.createPerson(familyId, { name: 'Year only', birthDate: '1960' });
      const whole = await sut.createPerson(familyId, { name: 'Whole', birthDate: '1960-02-20' });

      expect((await sut.getByGroupId(partial, users[0].id))?.birthDate).toBeNull();
      expect((await sut.getByGroupId(whole, users[0].id))?.birthDate).toBe('1960-02-20');
    });
  });

  describe('getByName and getDistinctNames', () => {
    it('look in the family only, and keep hidden people out unless asked', async () => {
      const { ctx, sut } = setup();
      const [family, other] = [await newFamily(ctx), await newFamily(ctx)];
      const visible = await sut.createPerson(family.familyId, { name: 'Amy' });
      await sut.createPerson(family.familyId, { name: 'Amy Hidden', isHidden: true });
      await sut.createPerson(other.familyId, { name: 'Amy Elsewhere' });

      const found = await sut.getByName(family.familyId, family.users[0].id, 'amy', { withHidden: false });
      expect(found.map((person) => person.personGroupId)).toEqual([visible]);
      const all = await sut.getByName(family.familyId, family.users[0].id, 'amy', { withHidden: true });
      expect(all).toHaveLength(2);
      const names = await sut.getDistinctNames(family.familyId, { withHidden: true });
      expect(names.map((item) => item.name).sort()).toEqual(['Amy', 'Amy Hidden']);
    });
  });

  describe('getAllWithoutFaces', () => {
    it('finds the people nobody wrote anything down about, and keeps named people and family tree members', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const nobody = await sut.createPerson(familyId, {});
      const named = await sut.createPerson(familyId, { name: 'Amy' });
      const dated = await sut.createPerson(familyId, { birthDate: '1960' });
      const related = await sut.createPerson(familyId, {});
      const withFace = await sut.createPerson(familyId, {});
      await ctx.database
        .insertInto('family_relation')
        .values({
          familyId,
          personGroupId: related,
          relatedPersonGroupId: named,
          type: 'friend',
          createdById: users[0].id,
        })
        .execute();
      await addFaces(ctx, users[0].id, withFace);

      const found = await sut.getAllWithoutFaces();

      expect(found.map((person) => person.personGroupId)).toEqual([nobody]);
      expect([named, dated, related, withFace]).not.toContain(nobody);
    });
  });

  describe('delete', () => {
    it('deletes the person group with the person, and returns their thumbnail path', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const personGroupId = await sut.createPerson(familyId, { name: 'Amy' });
      await sut.update(personGroupId, { thumbnailPath: '/data/thumbs/people/am/y.jpeg' });
      await sut.setFavorite(users[0].id, personGroupId, true);

      await expect(sut.delete([personGroupId])).resolves.toEqual([
        { personGroupId, thumbnailPath: '/data/thumbs/people/am/y.jpeg' },
      ]);

      expect(
        await ctx.database.selectFrom('person_group').select('id').where('id', '=', personGroupId).execute(),
      ).toEqual([]);
      expect(
        await ctx.database
          .selectFrom('family_person')
          .select('personGroupId')
          .where('personGroupId', '=', personGroupId)
          .execute(),
      ).toEqual([]);
      expect(
        await ctx.database
          .selectFrom('family_person_favorite')
          .select('userId')
          .where('personGroupId', '=', personGroupId)
          .execute(),
      ).toEqual([]);
    });
  });

  describe('getFaceForFacialRecognitionJob', () => {
    it("gives the photo's family, also for a removed member's photo", async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      await ctx.database
        .updateTable('family_member')
        .set({ removedAt: new Date() })
        .where('userId', '=', users[1].id)
        .execute();
      const { asset } = await ctx.newAsset({ ownerId: users[1].id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, sourceType: SourceType.MachineLearning });

      const face = await sut.getFaceForFacialRecognitionJob(assetFace.id);

      expect(face?.asset).toEqual(expect.objectContaining({ ownerId: users[1].id, familyId }));
    });
  });

  describe('unassignFace and assignRecognizedFace', () => {
    it("keeps the face, takes the name off, and face matching can't put it back", async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const person = await named(ctx, familyId, users[0].id, 'Amy');
      const [faceId] = await addFaces(ctx, users[0].id, person.personGroupId);

      await expect(sut.unassignFace(faceId)).resolves.toEqual({ personGroupId: person.personGroupId });
      await expect(faceRow(ctx, faceId)).resolves.toEqual({
        personGroupId: null,
        recognitionSkipped: true,
        deletedAt: null,
      });

      await expect(sut.assignRecognizedFace(faceId, person.personGroupId)).resolves.toBe(false);
      await expect(faceRow(ctx, faceId)).resolves.toEqual(expect.objectContaining({ personGroupId: null }));
      const queued = [];
      for await (const face of sut.getAllFaces({ personGroupId: null, recognitionSkipped: false })) {
        queued.push(face.id);
      }
      expect(queued).not.toContain(faceId);
    });

    it('lets face matching take part again once the face is named by hand', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const person = await named(ctx, familyId, users[0].id, 'Amy');
      const [faceId] = await addFaces(ctx, users[0].id, person.personGroupId);
      await sut.unassignFace(faceId);

      await sut.reassignFace(faceId, person.personGroupId);

      await expect(faceRow(ctx, faceId)).resolves.toEqual(
        expect.objectContaining({ personGroupId: person.personGroupId, recognitionSkipped: false }),
      );
    });

    it('does not change a face someone named while face matching ran', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const [amy, ben] = [
        await named(ctx, familyId, users[0].id, 'Amy'),
        await named(ctx, familyId, users[0].id, 'Ben'),
      ];
      const [faceId] = await addFaces(ctx, users[0].id, amy.personGroupId);

      await expect(sut.assignRecognizedFace(faceId, ben.personGroupId)).resolves.toBe(false);
      await expect(faceRow(ctx, faceId)).resolves.toEqual(
        expect.objectContaining({ personGroupId: amy.personGroupId }),
      );
    });

    it('names an unnamed face face matching found a person for', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const person = await named(ctx, familyId, users[0].id, 'Amy');
      const { asset } = await ctx.newAsset({ ownerId: users[0].id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, sourceType: SourceType.MachineLearning });

      await expect(sut.assignRecognizedFace(assetFace.id, person.personGroupId)).resolves.toBe(true);
      await expect(faceRow(ctx, assetFace.id)).resolves.toEqual(
        expect.objectContaining({ personGroupId: person.personGroupId }),
      );
    });

    it('returns nothing for a face that does not exist', async () => {
      const { sut } = setup();
      await expect(sut.unassignFace('00000000-0000-4000-8000-000000000000')).resolves.toBeUndefined();
    });
  });

  describe('getDataForThumbnailGenerationJob', () => {
    it('does not return the edited preview path', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const { asset } = await ctx.newAsset({ ownerId: users[0].id });
      const { person } = await ctx.newPerson({ familyId, name: 'Amy' });
      const { assetFace } = await ctx.newAssetFace({
        assetId: asset.id,
        personGroupId: person.personGroupId,
        boundingBoxX1: 10,
        boundingBoxY1: 10,
        boundingBoxX2: 90,
        boundingBoxY2: 90,
      });
      await sut.update(person.personGroupId, { faceAssetId: assetFace.id });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        path: 'preview_edited.jpg',
        isEdited: true,
      });
      await ctx.newAssetFile({
        assetId: asset.id,
        type: AssetFileType.Preview,
        path: 'preview_unedited.jpg',
        isEdited: false,
      });

      const result = await sut.getDataForThumbnailGenerationJob(person.personGroupId);

      expect(result).toEqual(expect.objectContaining({ previewPath: 'preview_unedited.jpg', familyId }));
    });

    it.each([
      ['a Locked photo', { visibility: AssetVisibility.Locked }],
      ['a Hidden photo', { visibility: AssetVisibility.Hidden }],
      ['a photo in the trash', { deletedAt: new Date() }],
    ])('gives nothing for a cover on %s', async (_, assetValues) => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const { asset } = await ctx.newAsset({ ownerId: users[0].id, ...assetValues });
      const { person } = await ctx.newPerson({ familyId, name: 'Amy' });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      await sut.update(person.personGroupId, { faceAssetId: assetFace.id });

      await expect(sut.getDataForThumbnailGenerationJob(person.personGroupId)).resolves.toBeUndefined();
    });

    it("gives the face on an Archive photo, and on a removed member's photo", async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      await ctx.database
        .updateTable('family_member')
        .set({ removedAt: new Date() })
        .where('userId', '=', users[1].id)
        .execute();
      const { person } = await ctx.newPerson({ familyId, name: 'Amy' });
      const { asset } = await ctx.newAsset({ ownerId: users[1].id, visibility: AssetVisibility.Archive });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      await sut.update(person.personGroupId, { faceAssetId: assetFace.id });

      await expect(sut.getDataForThumbnailGenerationJob(person.personGroupId)).resolves.toBeDefined();
    });

    it('gives nothing for a cover on a photo of someone outside the family', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const { user: stranger } = await ctx.newUser();
      const { person } = await ctx.newPerson({ familyId, name: 'Amy' });
      const { asset } = await ctx.newAsset({ ownerId: stranger.id });
      const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
      await sut.update(person.personGroupId, { faceAssetId: assetFace.id });

      await expect(sut.getDataForThumbnailGenerationJob(person.personGroupId)).resolves.toBeUndefined();
    });
  });

  describe('forBirthdayMemories', () => {
    const target = { year: 2025, month: 6, day: 13 };

    it('returns people with a birthday on the given day', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const { person } = await ctx.newPerson({ familyId, name: 'Alice', birthDate: '1990-06-13' });
      await ctx.newPerson({ familyId, name: 'Bob', birthDate: '1990-06-14' });

      await expect(sut.forBirthdayMemories(familyId, target)).resolves.toEqual([
        { personGroupId: person.personGroupId, name: 'Alice', birthDate: { year: 1990, month: 6, day: 13 } },
      ]);
    });

    it('does not return hidden people, unnamed people, people without a birth date, or one known only to the year or month', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      await ctx.newPerson({ familyId, name: 'Alice', birthDate: '1990-06-13', isHidden: true });
      await ctx.newPerson({ familyId, name: '', birthDate: '1990-06-13' });
      await ctx.newPerson({ familyId, name: 'Carol', birthDate: null });
      await ctx.newPerson({ familyId, name: 'Dan', birthDate: '1990-06' as never });
      await ctx.newPerson({ familyId, name: 'Eve', birthDate: '1990' as never });

      await expect(sut.forBirthdayMemories(familyId, target)).resolves.toEqual([]);
    });

    it("does not return another family's people", async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const other = await ctx.database
        .insertInto('family')
        .values({ clusterGroupId: (await ctx.newUser()).user.clusterGroupId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await ctx.newPerson({ familyId: other.id, name: 'Alice', birthDate: '1990-06-13' });

      await expect(sut.forBirthdayMemories(familyId, target)).resolves.toEqual([]);
    });

    it('does not return people born in the target year', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      await ctx.newPerson({ familyId, name: 'Alice', birthDate: '2025-06-13' });

      await expect(sut.forBirthdayMemories(familyId, target)).resolves.toEqual([]);
    });

    it('includes leap-day birthdays on february 28th of non-leap years', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const { person } = await ctx.newPerson({ familyId, name: 'Alice', birthDate: '1992-02-29' });

      const people = await sut.forBirthdayMemories(familyId, { year: 2025, month: 2, day: 28 });

      expect(people.map(({ personGroupId }) => personGroupId)).toEqual([person.personGroupId]);
    });

    it('includes people born on february 28th on february 28th of non-leap years', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const { person } = await ctx.newPerson({ familyId, name: 'Alice', birthDate: '1991-02-28' });

      const people = await sut.forBirthdayMemories(familyId, { year: 2025, month: 2, day: 28 });

      expect(people.map(({ personGroupId }) => personGroupId)).toEqual([person.personGroupId]);
    });

    it('does not include leap-day birthdays on february 28th of leap years', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      await ctx.newPerson({ familyId, name: 'Alice', birthDate: '1992-02-29' });

      await expect(sut.forBirthdayMemories(familyId, { year: 2024, month: 2, day: 28 })).resolves.toEqual([]);
    });

    it('includes leap-day birthdays on february 29th of leap years', async () => {
      const { ctx, sut } = setup();
      const { familyId } = await newFamily(ctx);
      const { person } = await ctx.newPerson({ familyId, name: 'Alice', birthDate: '1992-02-29' });

      const people = await sut.forBirthdayMemories(familyId, { year: 2024, month: 2, day: 29 });

      expect(people.map(({ personGroupId }) => personGroupId)).toEqual([person.personGroupId]);
    });
  });

  describe('getForFeatureFaceUpdate', () => {
    it('ignores soft deleted faces', async () => {
      const { ctx, sut } = setup();
      const { familyId, users } = await newFamily(ctx);
      const { asset } = await ctx.newAsset({ ownerId: users[0].id });
      const { person } = await ctx.newPerson({ familyId });
      await ctx.newAssetFace({ assetId: asset.id, deletedAt: new Date(), personGroupId: person.personGroupId });

      await expect(
        sut.getForFeatureFaceUpdate({ personGroupId: person.personGroupId, assetId: asset.id }),
      ).resolves.toBeUndefined();
    });
  });

  describe('getAllForFamily, paging, order and counts', () => {
    it('pages through people who tie on every other sort key in a stable order', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { familyId, users } = await newFamily(ctx);
      const ids: string[] = [];
      for (let index = 0; index < 6; index++) {
        ids.push((await named(ctx, familyId, users[0].id, 'Twin')).personGroupId);
      }
      await ctx.database
        .updateTable('family_person')
        .set({ createdAt: new Date('2024-01-01') })
        .where('familyId', '=', familyId)
        .execute();

      const pages: string[] = [];
      for (let skip = 0; skip < 6; skip += 2) {
        const { items } = await sut.getAllForFamily({ take: 2, skip }, users[0].id, { familyId, withHidden: false });
        pages.push(...items.map(({ personGroupId }) => personGroupId));
      }
      expect(pages).toEqual(ids.toSorted());
    });

    it('orders people by similarity to the closest person', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { familyId, users } = await newFamily(ctx);
      // alphabetical order is the reverse of the order by similarity to Zed
      const axes = { Zed: [1, 0], Mid: [1, 1], Abe: [0, 1] };
      const people: Record<string, string> = {};
      for (const [name, [x, y]] of Object.entries(axes)) {
        const { person } = await ctx.newPerson({ familyId, name });
        const { asset } = await ctx.newAsset({ ownerId: users[0].id });
        const { assetFace } = await ctx.newAssetFace({ assetId: asset.id, personGroupId: person.personGroupId });
        const embedding = `[${[x, y, ...Array.from({ length: 510 }, () => 0)]}]`;
        await ctx.database.insertInto('face_search').values({ faceId: assetFace.id, embedding }).execute();
        await sut.update(person.personGroupId, { faceAssetId: assetFace.id });
        people[name] = person.personGroupId;
      }
      const { person: faceless } = await ctx.newPerson({ familyId, name: 'Faceless' });
      const names = async (closestPersonId?: string) => {
        const { items } = await sut.getAllForFamily({ take: 10, skip: 0 }, users[0].id, {
          familyId,
          withHidden: false,
          closestPersonId,
        });
        return items.map(({ name }) => name);
      };

      await expect(names()).resolves.toEqual(['Abe', 'Mid', 'Zed']);
      await expect(names(people.Zed)).resolves.toEqual(['Zed', 'Mid', 'Abe']);
      // a person without a face has nothing to compare against, so the default order applies
      await expect(names(faceless.personGroupId)).resolves.toEqual(['Abe', 'Mid', 'Zed']);
    });

    it('counts everyone who matches the filters, hidden people included, even on an empty page', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { familyId, users } = await newFamily(ctx);
      await named(ctx, familyId, users[0].id, 'Alice');
      await named(ctx, familyId, users[0].id, 'Bob');
      const hidden = await named(ctx, familyId, users[0].id, 'Carol');
      await sut.update(hidden.personGroupId, { isHidden: true });
      const count = async (options?: Partial<PersonSearchOptions>) => {
        const { total, hidden: hiddenCount } = await sut.getAllForFamily({ take: 100, skip: 0 }, users[0].id, {
          familyId,
          withHidden: false,
          ...options,
        });
        return { total, hidden: hiddenCount };
      };

      await expect(listFor(sut, familyId, users[0].id)).resolves.toHaveLength(2);
      await expect(count()).resolves.toEqual({ total: 3, hidden: 1 });
      await expect(count({ name: 'alice' })).resolves.toEqual({ total: 1, hidden: 0 });
      await expect(count({ isFavorite: true })).resolves.toEqual({ total: 0, hidden: 0 });
      const { items, total } = await sut.getAllForFamily({ take: 10, skip: 10 }, users[0].id, {
        familyId,
        withHidden: false,
      });
      expect({ items, total }).toEqual({ items: [], total: 3 });
    });

    it('counts people with the same rules as the list (unnamed people need enough faces)', async () => {
      const { ctx, sut } = setup(await getKyselyDB());
      const { familyId, users } = await newFamily(ctx);
      const alice = await named(ctx, familyId, users[0].id, 'Alice');
      await sut.update(alice.personGroupId, { isHidden: true });
      await ctx.newPerson({ familyId, name: '' });
      const { person: seenOften } = await ctx.newPerson({ familyId, name: '' });
      await addFaces(ctx, users[1].id, seenOften.personGroupId, 3);

      const { total, hidden } = await sut.getAllForFamily({ take: 100, skip: 0 }, users[0].id, {
        familyId,
        withHidden: false,
      });

      expect({ total, hidden }).toEqual({ total: 2, hidden: 1 });
    });
  });
});
