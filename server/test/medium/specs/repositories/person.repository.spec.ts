/* eslint-disable unicorn/no-await-expression-member, unicorn/no-unnecessary-parameters */
import { Kysely } from 'kysely';
import { AssetVisibility, SourceType } from 'src/enum.js';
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
});
