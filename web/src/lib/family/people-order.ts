// family fork: how the People page orders and groups people, the same way as the mobile app
// (immich-app src/lib/people-order.ts): relatives first, in the chosen order.
import { bySurname } from '#lib/family/format.ts';
import { FamilyPersonKind, type FamilyPersonResponseDto } from '@immich/sdk';
import { persisted } from 'svelte-persisted-store';

export type PeopleSort = 'closest' | 'name' | 'photos';
export type PeopleShown = 'all' | 'people' | 'pets';

/** Remembered in this browser between visits. */
export const peoplePrefs = persisted<{ sort: PeopleSort; withoutPhotos: boolean; shown: PeopleShown }>(
  'family-people-prefs',
  { sort: 'closest', withoutPhotos: false, shown: 'all' },
);

/** How People shows everyone: the family tree (the default), a grid of faces, or a list (owner 2026-12-04). */
export type PeopleView = 'tree' | 'grid' | 'list';
export const PEOPLE_VIEWS: PeopleView[] = ['tree', 'grid', 'list'];

/** People's view, and whether the tree shows pets (owner 2026-12-04: a show/hide pets switch); remembered here. */
export const peopleView = persisted<{ view: PeopleView; treePets: boolean }>('family-people-view', {
  view: 'tree',
  treePets: true,
});

const EXACT = new Map<string, number>(
  Object.entries({
    self: 0,
    spouse: 1,
    child: 2,
    'adopted-child': 2,
    'step-child': 2,
    parent: 3,
    'adoptive-parent': 3,
    'step-parent': 3,
    sibling: 4,
    'half-sibling': 4,
    'step-sibling': 4,
    grandchild: 5,
    grandparent: 6,
    'niece-nephew': 7,
    'aunt-uncle': 8,
    cousin: 9,
    'former-spouse': 11,
    godchild: 12,
    godparent: 12,
    pet: 13,
    owner: 13,
    'owner-relative': 13,
    friend: 14,
    custom: 14,
  }),
);

/**
How close someone is to you, from the server's relationship key (server/src/family/family-relations.ts):
you, your partner, children, parents, siblings, then grandchildren and grandparents, nieces and nephews,
aunts and uncles, cousins, the generations beyond, in-laws, godparents and godchildren, pets, friends.
*/
export const closeness = (key: string | undefined) => {
  if (!key) {
    return 99;
  }
  const exact = EXACT.get(key);
  if (exact !== undefined) {
    return exact;
  }
  if (key.startsWith('great-') || key.startsWith('grand')) {
    return 10;
  }
  if (key.endsWith('-in-law') || key.endsWith('-spouse')) {
    return 11;
  }
  return 14;
};

type Person = FamilyPersonResponseDto;

/** People in the chosen order; ties by surname. */
export const sortPeople = (people: Person[], order: PeopleSort): Person[] =>
  [...people].sort((a, b) => {
    if (order === 'closest') {
      return closeness(a.relationToMe?.key) - closeness(b.relationToMe?.key) || bySurname(a, b);
    }
    if (order === 'photos') {
      return b.faceCount - a.faceCount || bySurname(a, b);
    }
    return bySurname(a, b);
  });

const isPet = (person: Person) => person.kind === FamilyPersonKind.Pet;

/**
The People page's lists. Hidden people are left out (they have a page of their own); someone added by hand
with no photos is listed only when asked for; faces nobody has named are counted, not listed (the
Unidentified page lists them).
*/
export const groupPeople = (
  all: Person[],
  { sort, withoutPhotos, search = '' }: { sort: PeopleSort; withoutPhotos: boolean; search?: string },
) => {
  const wanted = search.trim().toLowerCase();
  const matches = (person: Person) => !wanted || person.name.toLowerCase().includes(wanted);
  const everyone = all.filter((person) => !person.isHidden);
  // a search finds people without photos too: you asked for them by name
  const named = everyone.filter(
    (person) => !isPet(person) && person.name && matches(person) && (withoutPhotos || !!wanted || person.faceCount > 0),
  );
  const pets = everyone
    // a pet added by hand, with no photos, is listed only when asked for, the same as a person (owner 2026-12-01)
    .filter(
      (person) =>
        isPet(person) && matches(person) && (person.faceCount > 0 || (!!person.name && (withoutPhotos || !!wanted))),
    )
    .sort((a, b) =>
      a.name && b.name ? a.name.localeCompare(b.name) : a.name ? -1 : b.name ? 1 : b.faceCount - a.faceCount,
    );
  return {
    relatives: sortPeople(
      named.filter((person) => person.relationToMe),
      sort,
    ),
    others: sortPeople(
      named.filter((person) => !person.relationToMe),
      sort,
    ),
    pets,
    unidentified: unidentifiedPeople(all),
    hiddenCount: all.length - everyone.length,
    withoutPhotosCount: everyone.filter((person) => person.name && person.faceCount === 0).length,
  };
};

/** Faces nobody has named yet, most photographed first. */
export const unidentifiedPeople = (all: Person[]) =>
  all
    .filter((person) => !person.isHidden && !isPet(person) && !person.name && person.faceCount > 0)
    .sort((a, b) => b.faceCount - a.faceCount);
