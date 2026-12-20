import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { JobName } from 'src/enum.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const row = (id: string) => ({ personGroupId: id, name: id, gender: null, kind: null, hasPetFaces: false }) as never;
const relation = (personGroupId: string, relatedPersonGroupId: string) =>
  ({ id: newUuid(), personGroupId, relatedPersonGroupId, type: 'parent', qualifier: null, label: null }) as never;

describe(FamilyPeopleService.name, () => {
  let sut: FamilyPeopleService;
  let mocks: ServiceMocks;
  const auth = AuthFactory.create();
  const familyId = newUuid();

  beforeEach(() => {
    ({ sut, mocks } = newTestService(FamilyPeopleService));
    mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Admin });
  });

  it('should look the photo up among the family shared photos only', async () => {
    const assetId = newUuid();
    mocks.family.getFamilyAssetIds.mockResolvedValue(new Set());

    await expect(sut.getComments(auth, assetId)).rejects.toBeInstanceOf(BadRequestException);
    await expect(sut.getAssetPeople(auth, assetId)).rejects.toBeInstanceOf(BadRequestException);
    expect(mocks.family.getFamilyAssetIds).toHaveBeenCalledWith(familyId, [assetId]);
    expect(mocks.family.getComments).not.toHaveBeenCalled();
  });

  describe('comments by a viewer', () => {
    const commentId = newUuid();
    const own = { id: commentId, userId: auth.user.id, assetId: newUuid(), text: 'hello' };

    it('lets a viewer delete their own comment (comments are the one thing viewers write)', async () => {
      mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Viewer });
      mocks.family.getComment.mockResolvedValue(own as never);

      await sut.deleteComment(auth, commentId);
      expect(mocks.family.deleteComment).toHaveBeenCalledWith(commentId);
    });

    it("refuses a viewer deleting someone else's comment", async () => {
      mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Viewer });
      mocks.family.getComment.mockResolvedValue({ ...own, userId: newUuid() } as never);

      await expect(sut.deleteComment(auth, commentId)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('offers a viewer the delete button on their own comment', async () => {
      mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Viewer });
      mocks.family.getFamilyAssetIds.mockResolvedValue(new Set([own.assetId]));
      mocks.family.getComments.mockResolvedValue([{ ...own, userName: 'A', createdAt: new Date() }] as never);

      const [comment] = await sut.getComments(auth, own.assetId);
      expect(comment.canDelete).toBe(true);
    });

    it('lets a member delete their own comment', async () => {
      mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Member });
      mocks.family.getComment.mockResolvedValue(own as never);

      await sut.deleteComment(auth, commentId);
      expect(mocks.family.deleteComment).toHaveBeenCalledWith(commentId);
    });

    it('lets a viewer post a comment', async () => {
      mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Viewer });
      mocks.family.getFamilyAssetIds.mockResolvedValue(new Set([own.assetId]));
      mocks.family.createComment.mockResolvedValue({ id: commentId, text: 'hi', createdAt: new Date() } as never);

      await expect(sut.createComment(auth, own.assetId, { text: 'hi' })).resolves.toMatchObject({ text: 'hi' });
    });
  });

  describe('repairCovers', () => {
    it('forgets a cover whose photo went private, even when there is no replacement, and deletes its crop', async () => {
      mocks.family.clearPrivateCovers.mockResolvedValue(['/thumbs/a/b.jpeg']);
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

      await sut.repairCovers(familyId);

      expect(mocks.family.clearPrivateCovers).toHaveBeenCalledWith(familyId, undefined);
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.FileDelete, data: { files: ['/thumbs/a/b.jpeg'] } });
      expect(mocks.family.setPersonCover).not.toHaveBeenCalled();
    });

    it('clears before choosing a replacement', async () => {
      const order: string[] = [];
      mocks.family.clearPrivateCovers.mockImplementation(() => {
        order.push('clear');
        return Promise.resolve([]);
      });
      mocks.family.getPeopleWithoutCover.mockImplementation(() => {
        order.push('find');
        return Promise.resolve([]);
      });

      await sut.repairCovers(familyId);
      expect(order).toEqual(['clear', 'find']);
    });
  });

  describe('photos leaving the family view', () => {
    it('repairs the covers of the actor family when photos are trashed or deleted', async () => {
      mocks.family.clearPrivateCovers.mockResolvedValue([]);
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

      await sut.onAssetTrashAll({ assetIds: ['a'], userId: auth.user.id });
      await sut.onAssetDeleteAll({ assetIds: ['a'], userId: auth.user.id });
      await sut.onAssetRestoreAll({ assetIds: ['a'], userId: auth.user.id });

      expect(mocks.family.clearPrivateCovers).toHaveBeenCalledTimes(3);
      expect(mocks.family.getPeopleWithoutCover).toHaveBeenCalledTimes(3);
    });
  });

  describe('requireInvitablePerson', () => {
    const personId = newUuid();
    const person = (values: Record<string, unknown> = {}) => ({
      personGroupId: personId,
      name: 'Ann Smith',
      kind: null,
      hasPetFaces: false,
      linkedUserId: null,
      ...values,
    });

    it('accepts an unlinked person in the family', async () => {
      mocks.family.getFamilyPeople.mockResolvedValue([person()] as never);
      await expect(sut.requireInvitablePerson(familyId, personId)).resolves.toEqual(
        expect.objectContaining({ personGroupId: personId }),
      );
      expect(mocks.family.getFamilyPeople).toHaveBeenCalledWith(familyId);
    });

    it('refuses someone not in the family', async () => {
      mocks.family.getFamilyPeople.mockResolvedValue([] as never);
      await expect(sut.requireInvitablePerson(familyId, personId)).rejects.toThrow('Person not found in the family');
    });

    it('refuses a pet, set by hand or found by pet recognition', async () => {
      mocks.family.getFamilyPeople.mockResolvedValue([person({ kind: 'pet' })] as never);
      await expect(sut.requireInvitablePerson(familyId, personId)).rejects.toBeInstanceOf(BadRequestException);

      mocks.family.getFamilyPeople.mockResolvedValue([person({ hasPetFaces: true })] as never);
      await expect(sut.requireInvitablePerson(familyId, personId)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts a person marked as a person even with pet faces', async () => {
      mocks.family.getFamilyPeople.mockResolvedValue([person({ kind: 'person', hasPetFaces: true })] as never);
      await expect(sut.requireInvitablePerson(familyId, personId)).resolves.toBeDefined();
    });

    it('refuses a person already linked to an account', async () => {
      mocks.family.getFamilyPeople.mockResolvedValue([person({ linkedUserId: newUuid() })] as never);
      await expect(sut.requireInvitablePerson(familyId, personId)).rejects.toThrow(
        'Ann Smith is already linked to an account',
      );
    });
  });

  describe('linkInvitedMember', () => {
    const membership = { familyId, clusterGroupId: newUuid(), role: FamilyRole.Member };
    const personId = newUuid();
    const userId = newUuid();

    it('links the person and records it in the history', async () => {
      mocks.family.linkUnlinkedFamilyPerson.mockResolvedValue({ personGroupId: personId } as never);

      await expect(sut.linkInvitedMember(membership, personId, userId)).resolves.toBe(true);

      expect(mocks.family.linkUnlinkedFamilyPerson).toHaveBeenCalledWith(familyId, personId, userId);
      expect(mocks.family.addHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          familyId,
          userId,
          entityType: 'person',
          entityId: personId,
          before: { linkedUserId: null },
          after: { linkedUserId: userId },
        }),
      );
    });

    it('leaves a person someone else was linked to alone', async () => {
      mocks.family.linkUnlinkedFamilyPerson.mockResolvedValue(void 0);

      await expect(sut.linkInvitedMember(membership, personId, userId)).resolves.toBe(false);
      expect(mocks.family.addHistory).not.toHaveBeenCalled();
    });
  });

  describe('relations under the graph lock', () => {
    const [a, b, c, child] = [newUuid(), newUuid(), newUuid(), newUuid()];

    beforeEach(() => {
      mocks.family.getFamilyPerson.mockImplementation((_, id) => Promise.resolve(row(id)));
      // runs the plan on a state read "inside the lock", like the repository does
      mocks.family.addRelationsLocked.mockImplementation((_family, plan) =>
        Promise.resolve({
          newId: null,
          relations: plan([row(a), row(b), row(c), row(child)], [relation(a, child), relation(b, child)]).relations.map(
            (item) => ({ ...item, id: newUuid() }),
          ),
        } as never),
      );
    });

    it('refuses a third parent: the check runs against the relations read under the lock', async () => {
      await expect(
        sut.createRelation(auth, { personId: c, relatedPersonId: child, type: 'parent' } as never),
      ).rejects.toThrow('already has two parents');
      expect(mocks.family.addRelationsLocked).toHaveBeenCalledTimes(1);
    });

    it('addRelative checks under the lock too', async () => {
      await expect(sut.addRelative(auth, child, { kind: 'parent', existingId: c } as never)).rejects.toThrow(
        'already has two parents',
      );
      expect(mocks.family.addRelationsLocked).toHaveBeenCalledTimes(1);
    });

    it('writes an accepted relation through the same locked call', async () => {
      await expect(
        sut.createRelation(auth, { personId: c, relatedPersonId: a, type: 'friend' } as never),
      ).resolves.toEqual(expect.objectContaining({ type: 'friend' }));
    });
  });

  describe('changing a person into a pet', () => {
    const [ann, bob, kid] = [newUuid(), newUuid(), newUuid()];

    beforeEach(() => {
      mocks.family.getFamilyPerson.mockResolvedValue({ personGroupId: ann, name: 'Ann', kind: null } as never);
      mocks.family.getFamilyPeople.mockResolvedValue([row(ann), row(bob), row(kid)]);
      mocks.family.getRelations.mockResolvedValue([]);
      mocks.family.updateFamilyPersonChecked.mockImplementation((_f, _id, _values, check) => {
        check([row(ann), row(bob), row(kid)], [relation(ann, kid), relation(bob, ann)]);
        return Promise.resolve({} as never);
      });
    });

    it('returns the relations a pet cannot keep and does not save', async () => {
      const error = await sut.update(auth, ann, { kind: 'pet' } as never).catch((error_) => error_);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse().conflicts).toEqual([
        expect.objectContaining({ personId: ann, relatedPersonId: kid, type: 'parent' }),
      ]);
    });
  });

  describe('merging people', () => {
    const [target, source] = [newUuid(), newUuid()];

    beforeEach(() => {
      mocks.family.getFamilyPerson.mockImplementation((_, id) =>
        Promise.resolve({ personGroupId: id, name: id } as never),
      );
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);
      mocks.family.clearPrivateCovers.mockResolvedValue([]);
    });

    it('refuses a merge that would make a cycle, before anything is written', async () => {
      // target is the grandchild of source
      const mid = newUuid();
      mocks.family.mergeFamilyPeople.mockImplementation((_family, targetId, ids, build) => {
        build([row(target), row(source), row(mid)], [relation(source, mid), relation(mid, target)], ids);
        return Promise.resolve({ mergedIds: [], files: [] });
      });
      await expect(sut.merge(auth, target, [source])).rejects.toThrow('cannot be merged');
      expect(mocks.family.addHistory).not.toHaveBeenCalled();
    });

    it('inherits from the sources in the order they were asked for, not in the family list order', async () => {
      const [amy, zoe] = [newUuid(), newUuid()];
      const people = [
        { ...(row(target) as object), name: '' },
        { ...(row(amy) as object), name: 'Amy' },
        { ...(row(zoe) as object), name: 'Zoe' },
      ] as never[];
      let values: unknown;
      mocks.family.mergeFamilyPeople.mockImplementation((_family, _target, _sources, build) => {
        // the family list is in name order, the database returns the merged ids in any order
        values = build(people as never, [], [amy, zoe]).values;
        return Promise.resolve({ mergedIds: [amy, zoe], files: [] });
      });

      await sut.merge(auth, target, [zoe, amy]);

      expect(values).toEqual(expect.objectContaining({ name: 'Zoe' }));
    });

    it("keeps a color only a source has: the first in request order, and never over the target's own", async () => {
      const [amy, zoe] = [newUuid(), newUuid()];
      const run = async (targetColor: string | null) => {
        const people = [
          { ...(row(target) as object), name: 'T', color: targetColor },
          { ...(row(amy) as object), name: 'Amy', color: '#111111' },
          { ...(row(zoe) as object), name: 'Zoe', color: '#222222' },
        ] as never[];
        let values: unknown;
        mocks.family.mergeFamilyPeople.mockImplementationOnce((_family, _target, _sources, build) => {
          values = build(people as never, [], [amy, zoe]).values;
          return Promise.resolve({ mergedIds: [amy, zoe], files: [] });
        });
        await sut.merge(auth, target, [zoe, amy]);
        return values;
      };

      expect(await run(null)).toEqual(expect.objectContaining({ color: '#222222' }));
      expect(await run('#abcdef')).not.toHaveProperty('color');
    });

    it('refuses to merge two people who are each linked to an account, before anything is written', async () => {
      const people = [
        { ...(row(target) as object), name: 'Amy', linkedUserId: newUuid() },
        { ...(row(source) as object), name: 'Ben', linkedUserId: newUuid() },
      ] as never[];
      mocks.family.mergeFamilyPeople.mockImplementation((_family, _target, ids, build) => {
        build(people as never, [], ids);
        return Promise.resolve({ mergedIds: [], files: [] });
      });

      await expect(sut.merge(auth, target, [source])).rejects.toThrow(
        "Amy and Ben are each linked to an account, so they can't be merged",
      );
      expect(mocks.family.addHistory).not.toHaveBeenCalled();
    });

    it('merges one linked person with unlinked ones, keeping the account link', async () => {
      const userId = newUuid();
      const people = [
        { ...(row(target) as object), name: 'Amy', linkedUserId: null },
        { ...(row(source) as object), name: 'Amy', linkedUserId: userId },
      ] as never[];
      let values: unknown;
      mocks.family.mergeFamilyPeople.mockImplementation((_family, _target, ids, build) => {
        values = build(people as never, [], ids).values;
        return Promise.resolve({ mergedIds: [source], files: [] });
      });

      await expect(sut.merge(auth, target, [source])).resolves.toEqual([source]);
      expect(values).toEqual(expect.objectContaining({ linkedUserId: userId }));
    });

    it('records no merge when no source merged', async () => {
      mocks.family.mergeFamilyPeople.mockResolvedValue({ mergedIds: [], files: [] });
      await expect(sut.merge(auth, target, [source])).resolves.toEqual([]);
      expect(mocks.family.addHistory).not.toHaveBeenCalled();
    });

    it('records the merge, deletes the merged pictures and repairs the covers once a source has merged', async () => {
      let history: unknown;
      mocks.family.mergeFamilyPeople.mockImplementation((_family, _target, _sources, _build, record) => {
        history = record?.();
        return Promise.resolve({ mergedIds: [source], files: ['/thumbs/source.jpeg'] });
      });
      await expect(sut.merge(auth, target, [source])).resolves.toEqual([source]);
      // the history is written by the merge's own transaction, not afterwards
      expect(history).toEqual(expect.objectContaining({ entityId: target }));
      expect(mocks.family.addHistory).not.toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.FileDelete,
        data: { files: ['/thumbs/source.jpeg'] },
      });
      expect(mocks.family.getPeopleWithoutCover).toHaveBeenCalled();
    });
  });
});
