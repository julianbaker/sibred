import { closeness, groupPeople, sortPeople, unidentifiedPeople } from '#lib/family/people-order.ts';
import { FamilyPersonKind, type FamilyPersonResponseDto } from '@immich/sdk';

const person = (
  name: string,
  extra: Partial<FamilyPersonResponseDto> & { relation?: string } = {},
): FamilyPersonResponseDto => {
  const { relation, ...rest } = extra;
  return {
    id: name || Math.random().toString(),
    name,
    kind: FamilyPersonKind.Person,
    faceCount: 1,
    isHidden: false,
    birthDate: null,
    deathDate: null,
    relationToMe: relation ? { key: relation, label: relation } : undefined,
    ...rest,
  } as FamilyPersonResponseDto;
};

describe('people order', () => {
  it('ranks close family before distant family, in-laws and friends', () => {
    const keys = ['friend', 'cousin', 'parent', 'self', 'great-grandparent', 'sibling-in-law', 'spouse', 'child'];
    expect([...keys].sort((a, b) => closeness(a) - closeness(b))).toEqual([
      'self',
      'spouse',
      'child',
      'parent',
      'cousin',
      'great-grandparent',
      'sibling-in-law',
      'friend',
    ]);
  });

  it('sorts by closeness, name or photos, with surname breaking ties', () => {
    const ann = person('Ann Young', { relation: 'cousin', faceCount: 9 });
    const bo = person('Bo Adams', { relation: 'parent', faceCount: 2 });
    const cy = person('Cy Brook', { relation: 'parent', faceCount: 5 });
    expect(sortPeople([ann, cy, bo], 'closest').map((p) => p.name)).toEqual(['Bo Adams', 'Cy Brook', 'Ann Young']);
    expect(sortPeople([ann, cy, bo], 'name').map((p) => p.name)).toEqual(['Bo Adams', 'Cy Brook', 'Ann Young']);
    expect(sortPeople([bo, cy, ann], 'photos').map((p) => p.name)).toEqual(['Ann Young', 'Cy Brook', 'Bo Adams']);
  });

  it('groups relatives, others and pets, and leaves out hidden, unnamed and photo-less people', () => {
    const all = [
      person('Gran', { relation: 'grandparent' }),
      person('Neighbour'),
      person('Ancestor', { relation: 'great-grandparent', faceCount: 0 }),
      person('Stranger', { isHidden: true }),
      person('', { faceCount: 7 }),
      person('', { faceCount: 3 }),
      person('Rex', { kind: FamilyPersonKind.Pet }),
      person('Old Shep', { kind: FamilyPersonKind.Pet, faceCount: 0 }),
      person('', { kind: FamilyPersonKind.Pet, faceCount: 0 }),
    ];
    const groups = groupPeople(all, { sort: 'closest', withoutPhotos: false });
    expect(groups.relatives.map((p) => p.name)).toEqual(['Gran']);
    expect(groups.others.map((p) => p.name)).toEqual(['Neighbour']);
    expect(groups.pets.map((p) => p.name)).toEqual(['Rex']);
    expect(groups.unidentified.map((p) => p.faceCount)).toEqual([7, 3]);
    expect(groups.hiddenCount).toBe(1);
    // a pet with no photos is left out too, and counted
    expect(groups.withoutPhotosCount).toBe(2);

    expect(groupPeople(all, { sort: 'closest', withoutPhotos: true }).relatives.map((p) => p.name)).toEqual([
      'Gran',
      'Ancestor',
    ]);
    expect(groupPeople(all, { sort: 'closest', withoutPhotos: true }).pets.map((p) => p.name)).toEqual([
      'Old Shep',
      'Rex',
    ]);
    // asking for one by name finds it without the option
    expect(groupPeople(all, { sort: 'closest', withoutPhotos: false, search: 'shep' }).pets.map((p) => p.name)).toEqual(
      ['Old Shep'],
    );
  });

  it('a search finds someone without photos even when they are not listed', () => {
    const all = [person('Gran', { relation: 'grandparent' }), person('Ancestor Old', { faceCount: 0 })];
    const groups = groupPeople(all, { sort: 'name', withoutPhotos: false, search: 'ancest' });
    expect(groups.relatives).toEqual([]);
    expect(groups.others.map((p) => p.name)).toEqual(['Ancestor Old']);
  });

  it('lists unidentified faces most photographed first, never pets or hidden ones', () => {
    const all = [
      person('', { faceCount: 2 }),
      person('', { faceCount: 8 }),
      person('', { faceCount: 4, isHidden: true }),
      person('', { faceCount: 5, kind: FamilyPersonKind.Pet }),
      person('Named', { faceCount: 9 }),
    ];
    expect(unidentifiedPeople(all).map((p) => p.faceCount)).toEqual([8, 2]);
  });
});
