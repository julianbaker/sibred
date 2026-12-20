import {
  FamilyGraph,
  Gender,
  RelationQualifier,
  RelationType,
  StoredRelation,
  bloodRelationship,
  planMergedRelations,
  relationsBlockingPet,
  validateRelation,
} from 'src/family/family-relations.js';

// An invented family, four generations:
//
//   greatGran(F)
//       |
//   gran(F) = grandad(M)              otherGran(F)
//       |          |                       |
//   mum(F) = dad(M)   aunt(F) = auntsHusband(M)   ...
//       |                 |
//   me(M), sister(F)   cousin(F) = cousinsWife... (cousin's child: cousinsKid(M))
//
const people: Array<[string, Gender]> = [
  ['greatGran', 'female'],
  ['gran', 'female'],
  ['grandad', 'male'],
  ['mum', 'female'],
  ['dad', 'male'],
  ['aunt', 'female'],
  ['auntsHusband', 'male'],
  ['me', 'male'],
  ['sister', 'female'],
  ['cousin', 'female'],
  ['cousinsKid', 'male'],
  ['wife', 'female'],
  ['wifesMum', 'female'],
  ['wifesBrother', 'male'],
  ['son', 'male'],
  ['sonsWife', 'female'],
  ['halfBrother', 'male'],
  ['stepMum', 'female'],
  ['stepSister', 'female'],
  ['godmother', 'female'],
  ['friend', null],
  ['neighbour', null],
  ['adoptedKid', null],
  ['unrelated', null],
];

let counter = 0;
const rel = (
  personId: string,
  type: RelationType,
  relatedPersonId: string,
  qualifier: RelationQualifier | null = null,
  label: string | null = null,
): StoredRelation => ({ id: `r${counter++}`, personId, relatedPersonId, type, qualifier, label });

const parent = (p: string, child: string, qualifier: RelationQualifier | null = null) =>
  rel(p, RelationType.Parent, child, qualifier);

const relations: StoredRelation[] = [
  parent('greatGran', 'gran'),
  rel('gran', RelationType.Spouse, 'grandad'),
  parent('gran', 'mum'),
  parent('grandad', 'mum'),
  parent('gran', 'aunt'),
  parent('grandad', 'aunt'),
  rel('mum', RelationType.Spouse, 'dad', RelationQualifier.Former),
  parent('mum', 'me'),
  parent('dad', 'me'),
  parent('mum', 'sister'),
  parent('dad', 'sister'),
  rel('aunt', RelationType.Spouse, 'auntsHusband'),
  parent('aunt', 'cousin'),
  parent('cousin', 'cousinsKid'),
  rel('me', RelationType.Spouse, 'wife'),
  parent('wifesMum', 'wife'),
  rel('wife', RelationType.Sibling, 'wifesBrother'),
  parent('me', 'son'),
  rel('son', RelationType.Spouse, 'sonsWife'),
  // dad remarried: stepMum is dad's current spouse; stepSister is her daughter
  rel('dad', RelationType.Spouse, 'stepMum'),
  parent('stepMum', 'stepSister'),
  // dad's son with someone else
  parent('dad', 'halfBrother'),
  parent('otherMum', 'halfBrother'),
  rel('godmother', RelationType.Godparent, 'me'),
  rel('me', RelationType.Friend, 'friend'),
  rel('neighbour', RelationType.Custom, 'me', null, 'best man'),
  parent('me', 'adoptedKid', RelationQualifier.Adopted),
];

const graph = new FamilyGraph(
  [...people, ['otherMum', 'female'] as [string, Gender]].map(([id, gender]) => ({ id, gender })),
  relations,
);
const label = (from: string, to: string) => graph.relationship(from, to)?.label ?? null;

describe(bloodRelationship.name, () => {
  it.each([
    [1, 0, 'parent'],
    [2, 0, 'grandparent'],
    [4, 0, 'great-great-grandparent'],
    [0, 1, 'child'],
    [0, 3, 'great-grandchild'],
    [1, 1, 'sibling'],
    [2, 1, 'aunt or uncle'],
    [3, 1, 'great-aunt or uncle'],
    [1, 2, 'niece or nephew'],
    [2, 2, 'first cousin'],
    [2, 3, 'first cousin once removed'],
    [3, 3, 'second cousin'],
    [3, 5, 'second cousin twice removed'],
  ])('up %i, down %i is a %s', (up, down, expected) => {
    expect(bloodRelationship(up, down, null)?.label).toBe(expected);
  });
});

describe(FamilyGraph.name, () => {
  describe('blood relations', () => {
    it.each([
      ['me', 'mum', 'mother'],
      ['me', 'dad', 'father'],
      ['me', 'gran', 'grandmother'],
      ['me', 'greatGran', 'great-grandmother'],
      ['gran', 'me', 'grandson'],
      ['greatGran', 'me', 'great-grandson'],
      ['me', 'sister', 'sister'],
      ['me', 'aunt', 'aunt'],
      ['cousin', 'me', 'first cousin'],
      ['me', 'cousinsKid', 'first cousin once removed'],
      ['aunt', 'sister', 'niece'],
      ['me', 'halfBrother', 'half-brother'],
      ['me', 'adoptedKid', 'adopted child'],
      ['adoptedKid', 'me', 'adoptive father'],
      ['adoptedKid', 'mum', 'grandmother'],
    ])('%s → %s is %s', (from, to, expected) => {
      expect(label(from, to)).toBe(expected);
    });

    it('links explicit siblings even without recorded parents', () => {
      // wife and wifesBrother are siblings with no shared parent recorded
      expect(label('wife', 'wifesBrother')).toBe('brother');
    });
  });

  describe('marriage', () => {
    it.each([
      ['me', 'wife', 'wife'],
      ['dad', 'mum', 'former wife'],
      ['me', 'wifesMum', 'mother-in-law'],
      ['me', 'wifesBrother', 'brother-in-law'],
      ['wifesBrother', 'me', 'brother-in-law'],
      ['me', 'sonsWife', 'daughter-in-law'],
      ['me', 'auntsHusband', 'uncle by marriage'],
      // a partner's niece is a niece, not a "niece-in-law"
      ['auntsHusband', 'sister', 'niece'],
    ])('%s → %s is %s', (from, to, expected) => {
      expect(label(from, to)).toBe(expected);
    });
  });

  describe('step relations', () => {
    it('makes a parent’s current spouse a step-parent, not a former one', () => {
      expect(label('me', 'stepMum')).toBe('stepmother');
      expect(label('stepMum', 'me')).toBe('stepson');
    });

    it('makes a step-parent’s child a step-sibling', () => {
      expect(label('me', 'stepSister')).toBe('stepsister');
    });

    describe('across generations', () => {
      // great-grandma Jess married Hugh (not my blood); Hugh's own daughter Hope; my son
      const stepPeople: Array<[string, Gender]> = [
        ['jess', 'female'],
        ['hugh', 'male'],
        ['hope', 'female'],
        ['granny', 'female'],
        ['mother', 'female'],
        ['me', 'male'],
        ['kid', 'male'],
      ];
      const steps = new FamilyGraph(
        stepPeople.map(([id, gender]) => ({ id, gender })),
        [
          parent('jess', 'granny'),
          parent('granny', 'mother'),
          parent('mother', 'me'),
          parent('me', 'kid'),
          rel('jess', RelationType.Spouse, 'hugh'),
          parent('hugh', 'hope'),
        ],
      );
      const stepLabel = (from: string, to: string) => steps.relationship(from, to);

      it('makes a grandparent’s spouse a step-grandparent, grouped with grandparents', () => {
        expect(stepLabel('me', 'hugh')).toEqual({ key: 'great-grandparent', label: 'step-great-grandfather' });
        expect(stepLabel('mother', 'hugh')).toEqual({ key: 'grandparent', label: 'step-grandfather' });
        expect(stepLabel('granny', 'hugh')?.label).toBe('stepfather');
      });

      it('makes a spouse’s grandchildren step-grandchildren', () => {
        expect(stepLabel('hugh', 'mother')).toEqual({ key: 'grandchild', label: 'step-granddaughter' });
        expect(stepLabel('hugh', 'me')).toEqual({ key: 'great-grandchild', label: 'step-great-grandson' });
      });

      it('makes a sibling’s or sister-in-law’s stepchild a step-niece or nephew', () => {
        const inLaws = new FamilyGraph(
          [
            ['me', 'male'],
            ['wife', 'female'],
            ['wifesSister', 'female'],
            ['herHusband', 'male'],
            ['hisSon', 'male'],
            ['herDaughter', 'female'],
          ].map(([id, gender]) => ({ id: id!, gender: gender as Gender })),
          [
            rel('me', RelationType.Spouse, 'wife'),
            rel('wife', RelationType.Sibling, 'wifesSister'),
            rel('wifesSister', RelationType.Spouse, 'herHusband'),
            parent('herHusband', 'hisSon'),
            parent('wifesSister', 'herDaughter'),
          ],
        );
        expect(inLaws.relationship('me', 'herDaughter')).toEqual({ key: 'niece-nephew', label: 'niece' });
        expect(inLaws.relationship('me', 'hisSon')).toEqual({ key: 'niece-nephew', label: 'step-nephew' });
        expect(inLaws.relationship('wife', 'hisSon')).toEqual({ key: 'niece-nephew', label: 'step-nephew' });
      });

      it('makes a step-grandparent’s own child a step-aunt, and the reverse a step-niece or nephew', () => {
        expect(stepLabel('mother', 'hope')).toEqual({ key: 'aunt-uncle', label: 'step-aunt' });
        expect(stepLabel('me', 'hope')).toEqual({ key: 'great-aunt-uncle', label: 'step-great-aunt' });
        expect(stepLabel('hope', 'mother')).toEqual({ key: 'niece-nephew', label: 'step-niece' });
        expect(stepLabel('granny', 'hope')?.label).toBe('stepsister');
      });
    });
  });

  describe('other relations', () => {
    it.each([
      ['me', 'godmother', 'godmother'],
      ['godmother', 'me', 'godson'],
      ['me', 'friend', 'friend'],
      ['me', 'neighbour', 'best man'],
    ])('%s → %s is %s', (from, to, expected) => {
      expect(label(from, to)).toBe(expected);
    });

    it('uses neutral words when the gender isn’t recorded', () => {
      expect(label('adoptedKid', 'me')).toBe('adoptive father');
      expect(label('me', 'adoptedKid')).toBe('adopted child');
    });

    it('finds nothing between unrelated people', () => {
      expect(graph.relationship('me', 'unrelated')).toBeNull();
    });
  });

  describe('relativesByKey', () => {
    it('finds all of someone’s grandchildren', () => {
      expect(graph.relativesByKey('gran', ['grandchild']).toSorted()).toEqual(['cousin', 'me', 'sister']);
    });

    it('finds all of someone’s children', () => {
      expect(graph.relativesByKey('dad', ['child']).toSorted()).toEqual(['halfBrother', 'me', 'sister']);
    });
  });
});

const check = (personId: string, type: RelationType, relatedPersonId: string) =>
  validateRelation(graph, { personId, relatedPersonId, type, qualifier: null, label: null });

describe(validateRelation.name, () => {
  it('refuses a cycle', () => {
    expect(check('me', RelationType.Parent, 'gran')).toMatch('own ancestor');
  });

  it('refuses a third parent', () => {
    expect(check('wifesMum', RelationType.Parent, 'me')).toMatch('already has two parents');
  });

  it('allows a step-parent beyond two parents', () => {
    expect(
      validateRelation(graph, {
        personId: 'wifesMum',
        relatedPersonId: 'me',
        type: RelationType.Parent,
        qualifier: RelationQualifier.Step,
        label: null,
      }),
    ).toBeNull();
  });

  it('accepts a partner or sibling who is also an ancestor', () => {
    expect(check('me', RelationType.Spouse, 'gran')).toBeNull();
    expect(check('mum', RelationType.Sibling, 'me')).toBeNull();
  });

  it('still refuses making someone their own ancestor', () => {
    expect(check('me', RelationType.Parent, 'gran')).toMatch('own ancestor');
  });

  // the family records what is true, so siblings of any kind may also be partners (owner 2026-12-20)
  it('accepts partners who are siblings of any kind, and siblings who are partners', () => {
    expect(check('me', RelationType.Spouse, 'sister')).toBeNull();
    expect(check('me', RelationType.Spouse, 'halfBrother')).toBeNull();
    expect(check('me', RelationType.Spouse, 'stepSister')).toBeNull();
    expect(check('wife', RelationType.Sibling, 'me')).toBeNull();
  });

  it('names someone who is both a sibling and a partner as the partner', () => {
    const both = new FamilyGraph(
      [
        { id: 'mum', gender: 'female' as Gender },
        { id: 'a', gender: 'male' as Gender },
        { id: 'b', gender: 'female' as Gender },
      ],
      [parent('mum', 'a'), parent('mum', 'b'), rel('a', RelationType.Spouse, 'b')],
    );
    expect(both.relationship('a', 'b')).toEqual({ key: 'spouse', label: 'wife' });
  });

  it('refuses a self relation and a custom relation without a label', () => {
    expect(check('me', RelationType.Friend, 'me')).toMatch('themselves');
    expect(check('me', RelationType.Custom, 'friend')).toMatch('needs a label');
  });

  it('accepts a normal new parent', () => {
    expect(check('otherMum', RelationType.Parent, 'stepSister')).toBeNull();
  });
});

describe('pets', () => {
  // gran and grandad's dog Rex, my dog Bo, and Bo's owner's son
  const petPeople = [
    { id: 'gran', gender: 'female' as Gender },
    { id: 'grandad', gender: 'male' as Gender },
    { id: 'mum', gender: 'female' as Gender },
    { id: 'me', gender: 'male' as Gender },
    { id: 'son', gender: 'male' as Gender },
    { id: 'rex', gender: 'male' as Gender, pet: true },
    { id: 'bo', gender: 'male' as Gender, pet: true },
  ];
  let n = 0;
  const rel = (personId: string, relatedPersonId: string, type = RelationType.Parent): StoredRelation => ({
    id: `p${n++}`,
    personId,
    relatedPersonId,
    type,
    qualifier: null,
    label: null,
  });
  const graph = new FamilyGraph(petPeople, [
    rel('gran', 'mum'),
    rel('grandad', 'mum'),
    rel('mum', 'me'),
    rel('me', 'son'),
    rel('gran', 'grandad', RelationType.Spouse),
    // the dogs are recorded as their owners' children
    rel('gran', 'rex'),
    rel('grandad', 'rex'),
    rel('me', 'bo'),
    // and a sibling link to a dog, which must not make anyone related through it
    rel('bo', 'son', RelationType.Sibling),
  ]);

  it('calls a pet "pet" to its owner, and names it through the owners to everyone else', () => {
    expect(graph.relationship('me', 'bo')).toEqual({ key: 'pet', label: 'pet' });
    expect(graph.relationship('me', 'rex')).toEqual({ key: 'pet', label: "grandparents' pet" });
    expect(graph.relationship('mum', 'rex')).toEqual({ key: 'pet', label: "parents' pet" });
    expect(graph.relationship('son', 'bo')).toEqual({ key: 'pet', label: "father's pet" });
    // plurals are words, not a bare s: two owners who are both your children
    const kids = new FamilyGraph(
      [
        { id: 'mum', gender: 'female' },
        { id: 'a', gender: null },
        { id: 'b', gender: null },
        { id: 'cat', gender: null, pet: true },
      ],
      [rel('mum', 'a'), rel('mum', 'b'), rel('a', 'cat'), rel('b', 'cat')],
    );
    expect(kids.relationship('mum', 'cat')).toEqual({ key: 'pet', label: "children's pet" });
  });

  it('never gives a pet a person word like uncle or brother', () => {
    for (const relative of [...graph.relatives('me'), ...graph.relatives('son')]) {
      if (relative.personId === 'rex' || relative.personId === 'bo') {
        expect(relative.key).toBe('pet');
      }
    }
  });

  it('shows its companions and their family from a pet’s page', () => {
    expect(graph.relationship('bo', 'me')).toEqual({ key: 'owner', label: 'companion' });
    expect(graph.relationship('bo', 'son')).toEqual({ key: 'owner-relative', label: "companion's son" });
    expect(graph.relationship('rex', 'mum')).toEqual({ key: 'owner-relative', label: "companion's daughter" });
  });

  it('only counts a pet through close family: not a great-grandparent’s dog', () => {
    // Rex belongs to my son's great-grandparents
    expect(graph.relationship('son', 'rex')).toBeNull();
    expect(graph.relatives('son').some((relative) => relative.personId === 'rex')).toBe(false);
    // and from Rex's page, his owners' great-grandson isn't listed
    expect(graph.relationship('rex', 'son')).toBeNull();
    // a grandparent's dog still is
    expect(graph.relationship('me', 'rex')).toEqual({ key: 'pet', label: "grandparents' pet" });
  });

  it('never links people together through a pet', () => {
    const lonely = new FamilyGraph(petPeople, [
      rel('me', 'bo'),
      rel('gran', 'bo'),
      rel('bo', 'son', RelationType.Sibling),
    ]);
    expect(lonely.relationship('me', 'gran')).toBeNull();
    expect(lonely.relationship('me', 'son')).toBeNull();
  });

  const v = (personId: string, type: RelationType, relatedPersonId: string) =>
    validateRelation(graph, { personId, relatedPersonId, type, qualifier: null, label: null });

  describe('validation', () => {
    it('allows an owner, but not a third one', () => {
      expect(v('son', RelationType.Parent, 'rex')).toMatch('already has two companions');
      expect(v('son', RelationType.Parent, 'bo')).toBeNull();
    });

    it('refuses anything but ownership for a pet', () => {
      for (const type of [RelationType.Godparent, RelationType.Spouse, RelationType.Sibling, RelationType.Friend]) {
        expect(v('me', type, 'bo')).toMatch('only have companions');
        expect(v('bo', type, 'me')).toMatch('only have companions');
      }
    });

    it('refuses a pet as a godparent, partner or sibling of another pet', () => {
      expect(v('rex', RelationType.Godparent, 'bo')).toMatch('only have companions');
      expect(v('rex', RelationType.Spouse, 'bo')).toMatch('only have companions');
      expect(v('rex', RelationType.Sibling, 'bo')).toMatch('only have companions');
    });

    it('refuses a pet as a parent', () => {
      expect(v('bo', RelationType.Parent, 'me')).toMatch('cannot be anyone');
      expect(v('bo', RelationType.Parent, 'rex')).toMatch('cannot be a companion to a pet');
    });
  });
});

const half = (a: string, b: string) => rel(a, RelationType.Sibling, b, RelationQualifier.Half);

describe('half-siblings', () => {
  // Bea shares her father with Alex and her mother with Chris; Alex and Chris are not related
  const halfPeople = ['bea', 'alex', 'chris', 'alexKid', 'chrisKid', 'dad', 'mum', 'twin'].map((id) => ({
    id,
    gender: null as Gender,
  }));
  const graph = new FamilyGraph(halfPeople, [
    half('alex', 'bea'),
    half('bea', 'chris'),
    parent('alex', 'alexKid'),
    parent('chris', 'chrisKid'),
  ]);

  it('keeps each half-sibling link between its own two people', () => {
    expect(graph.relationship('bea', 'alex')?.key).toBe('half-sibling');
    expect(graph.relationship('bea', 'chris')?.key).toBe('half-sibling');
    expect(graph.relationship('alex', 'chris')).toBeNull();
    expect(graph.relationship('alexKid', 'chrisKid')).toBeNull();
  });

  it('still relates a half-sibling pair through its children', () => {
    expect(graph.relationship('bea', 'alexKid')?.key).toBe('niece-nephew');
  });

  it('still chains full siblings into one group', () => {
    const full = new FamilyGraph(halfPeople, [
      rel('alex', RelationType.Sibling, 'bea'),
      rel('bea', RelationType.Sibling, 'chris'),
    ]);
    expect(full.relationship('alex', 'chris')?.key).toBe('sibling');
  });

  it('lets a known common parent support the relationship', () => {
    const shared = new FamilyGraph(halfPeople, [parent('dad', 'alex'), parent('dad', 'bea'), half('alex', 'bea')]);
    expect(shared.relationship('alex', 'bea')?.key).toBe('half-sibling');
  });
});

describe('merging people', () => {
  const ids = ['gran', 'mum', 'me', 'dad', 'other', 'rex', 'ann'].map((id) => ({
    id,
    gender: null as Gender,
    pet: id === 'rex',
  }));
  const stored = [parent('gran', 'mum'), parent('mum', 'me'), parent('dad', 'me'), parent('ann', 'rex')];

  it('re-points relations at the target and drops self relations', () => {
    const { added, error } = planMergedRelations(ids, stored, 'dad', ['other']);
    expect(error).toBeNull();
    expect(added).toEqual([]);
    const r = planMergedRelations(
      ids,
      [...stored, parent('other', 'me'), rel('other', RelationType.Spouse, 'mum')],
      'dad',
      ['other'],
    );
    expect(r.error).toBeNull();
    // the parent edge already exists for the target; the spouse edge is re-pointed (smaller id first)
    expect(r.added.map((x) => [x.personId, x.relatedPersonId, x.type])).toEqual([['dad', 'mum', 'spouse']]);
  });

  it('refuses merging a grandparent into a grandchild (a cycle)', () => {
    expect(planMergedRelations(ids, stored, 'me', ['gran']).error).toMatch('own ancestor');
  });

  it('refuses a merge that would give someone a third parent', () => {
    // two children with different parents become one person with four
    const r = planMergedRelations(ids, [...stored, parent('ann', 'other'), parent('gran', 'other')], 'me', ['other']);
    expect(r.error).toMatch('two parents');
  });

  it('refuses a merge that gives a pet a person-style relation', () => {
    const r = planMergedRelations(ids, [...stored, rel('other', RelationType.Spouse, 'rex')], 'dad', ['other']);
    expect(r.error).toMatch('pet');
  });
});

describe('relationsBlockingPet', () => {
  const ppl = ['ann', 'bob', 'kid', 'x'].map((id) => ({ id, gender: null as Gender }));
  it('lists relations a pet cannot have and keeps companions', () => {
    const relations = [parent('bob', 'ann'), parent('ann', 'kid'), rel('ann', RelationType.Spouse, 'x')];
    expect(
      relationsBlockingPet(ppl, relations, 'ann')
        .map((r) => r.type)
        .toSorted(),
    ).toEqual(['parent', 'spouse']);
    expect(relationsBlockingPet(ppl, [parent('bob', 'ann')], 'ann')).toEqual([]);
  });
});

// Julian (J) is married to Katherine (Wi). Wi's sister S is married to T. T's son Zane is from T's
// earlier marriage to Mo, now former.
const make = (extra: StoredRelation[] = [], formerSpouseT = RelationQualifier.Former as RelationQualifier | null) => {
  const ids: Array<[string, Gender]> = [
    ['J', 'male'],
    ['Wi', 'female'],
    ['S', 'female'],
    ['T', 'male'],
    ['Mo', 'female'],
    ['Zane', 'male'],
  ];
  return new FamilyGraph(
    ids.map(([id, gender]) => ({ id, gender })),
    [
      rel('J', RelationType.Spouse, 'Wi'),
      rel('Wi', RelationType.Sibling, 'S'),
      rel('S', RelationType.Spouse, 'T'),
      rel('T', RelationType.Spouse, 'Mo', formerSpouseT),
      parent('T', 'Zane'),
      parent('Mo', 'Zane'),
      ...extra,
    ],
  );
};
const seen = (g: FamilyGraph, from: string, to: string) => g.relationship(from, to)?.label ?? null;

describe('blended families (the Zane chain)', () => {
  const zane = make();

  it('makes the step-nephew symmetric: Zane sees his step-aunt and step-uncle', () => {
    expect(seen(zane, 'J', 'Zane')).toBe('step-nephew');
    expect(seen(zane, 'Wi', 'Zane')).toBe('step-nephew');
    expect(seen(zane, 'Zane', 'Wi')).toBe('step-aunt');
    expect(seen(zane, 'Zane', 'J')).toBe('step-uncle');
    expect(zane.relationship('Zane', 'J')?.key).toBe('aunt-uncle');
    expect(seen(zane, 'S', 'Zane')).toBe('stepson');
    expect(seen(zane, 'Zane', 'S')).toBe('stepmother');
    expect(seen(zane, 'Zane', 'T')).toBe('father');
  });

  it('uses the neutral words when genders are unknown', () => {
    const neutral = new FamilyGraph(
      ['J', 'Wi', 'S', 'T', 'Zane'].map((id) => ({ id, gender: null })),
      [
        rel('J', RelationType.Spouse, 'Wi'),
        rel('Wi', RelationType.Sibling, 'S'),
        rel('S', RelationType.Spouse, 'T'),
        parent('T', 'Zane'),
      ],
    );
    expect(seen(neutral, 'Zane', 'J')).toBe('step-aunt or uncle');
    expect(seen(neutral, 'J', 'T')).toBe('sibling-in-law');
  });

  it('makes a sibling’s stepchild a step-niece or nephew, and back (a brother’s wife’s son)', () => {
    const g = new FamilyGraph(
      [
        ['me', 'female'],
        ['brother', 'male'],
        ['his wife', 'female'],
        ['her son', 'male'],
      ].map(([id, gender]) => ({ id: id!, gender: gender as Gender })),
      [
        rel('me', RelationType.Sibling, 'brother'),
        rel('brother', RelationType.Spouse, 'his wife'),
        parent('his wife', 'her son'),
      ],
    );
    expect(seen(g, 'me', 'her son')).toBe('step-nephew');
    expect(seen(g, 'her son', 'me')).toBe('step-aunt');
    expect(seen(g, 'her son', 'brother')).toBe('stepfather');
  });

  it('makes a spouse’s sibling’s spouse a brother-in-law or sister-in-law, both ways', () => {
    expect(seen(zane, 'J', 'T')).toBe('brother-in-law');
    expect(seen(zane, 'T', 'J')).toBe('brother-in-law');
    expect(seen(zane, 'Wi', 'T')).toBe('brother-in-law');
    expect(seen(zane, 'S', 'J')).toBe('brother-in-law');
    // a former spouse is not an in-law
    expect(seen(zane, 'J', 'Mo')).toBeNull();
    expect(seen(make([], null), 'J', 'Mo')).toBeNull();
  });

  it('counts an explicit step link with no marriage record', () => {
    const g = new FamilyGraph(
      ['J', 'sister', 'kid', 'dad', 'oldMan', 'hope'].map((id) => ({ id, gender: null })),
      [
        rel('J', RelationType.Sibling, 'sister'),
        parent('sister', 'kid', RelationQualifier.Step),
        parent('dad', 'J'),
        // oldMan is a step-parent of dad, with no marriage recorded; hope is his own child
        parent('oldMan', 'dad', RelationQualifier.Step),
        parent('oldMan', 'hope'),
      ],
    );
    expect(seen(g, 'J', 'kid')).toBe('step-niece or nephew');
    expect(seen(g, 'kid', 'J')).toBe('step-aunt or uncle');
    expect(seen(g, 'J', 'oldMan')).toBe('step-grandparent');
    expect(seen(g, 'dad', 'oldMan')).toBe('step-parent');
    expect(seen(g, 'dad', 'hope')).toBe('step-sibling');
    expect(seen(g, 'J', 'hope')).toBe('step-aunt or uncle');
    expect(seen(g, 'hope', 'J')).toBe('step-niece or nephew');
  });

  describe('when the step-parent’s marriage ends', () => {
    // S and T divorce; S and T never had children together
    const split = new FamilyGraph(
      ['J', 'Wi', 'S', 'T', 'Zane', 'Mo'].map((id) => ({
        id,
        gender: ['J', 'T', 'Zane'].includes(id) ? 'male' : 'female',
      })),
      [
        rel('J', RelationType.Spouse, 'Wi'),
        rel('Wi', RelationType.Sibling, 'S'),
        rel('S', RelationType.Spouse, 'T', RelationQualifier.Former),
        rel('T', RelationType.Spouse, 'Mo', RelationQualifier.Former),
        parent('T', 'Zane'),
        parent('Mo', 'Zane'),
      ],
    );

    it('keeps the step link, but not a current spouse', () => {
      expect(seen(split, 'Zane', 'S')).toBe('stepmother');
      expect(seen(split, 'S', 'Zane')).toBe('stepson');
      expect(seen(split, 'J', 'Zane')).toBe('step-nephew');
      expect(seen(split, 'Zane', 'J')).toBe('step-uncle');
      expect(seen(split, 'S', 'T')).toBe('former husband');
      // T is no longer J's brother-in-law
      expect(seen(split, 'J', 'T')).toBeNull();
    });

    it('does not make a parent’s ex a step-parent of a child they share a child with', () => {
      // T's new marriage to S gave him H; H is not Mo's stepchild (Mo is T's ex, mother of Zane)
      const g = new FamilyGraph(
        ['T', 'Mo', 'S', 'Zane', 'H'].map((id) => ({ id, gender: null })),
        [
          rel('T', RelationType.Spouse, 'Mo', RelationQualifier.Former),
          rel('T', RelationType.Spouse, 'S'),
          parent('T', 'Zane'),
          parent('Mo', 'Zane'),
          parent('T', 'H'),
          parent('S', 'H'),
        ],
      );
      expect(g.relationship('H', 'Mo')).toBeNull();
      expect(seen(g, 'Zane', 'S')).toBe('step-parent');
    });

    it('lets an explicit step link stand when the ex shares a child', () => {
      const g = new FamilyGraph(
        ['T', 'S', 'Zane', 'H'].map((id) => ({ id, gender: null })),
        [
          rel('T', RelationType.Spouse, 'S', RelationQualifier.Former),
          parent('T', 'Zane'),
          parent('T', 'H'),
          parent('S', 'H'),
          parent('S', 'Zane', RelationQualifier.Step),
        ],
      );
      expect(seen(g, 'Zane', 'S')).toBe('step-parent');
    });
  });

  describe('half-siblings with one recorded parent', () => {
    const kids = ['dad', 'mum', 'a', 'b'].map((id) => ({ id, gender: null as Gender }));
    const shared = [parent('dad', 'a'), parent('mum', 'a'), parent('dad', 'b')];

    it('shows plain siblings while the other parent is unknown (no guessing)', () => {
      expect(new FamilyGraph(kids, shared).relationship('a', 'b')?.key).toBe('sibling');
    });

    it('lets a manual half link override that', () => {
      const g = new FamilyGraph(kids, [...shared, half('a', 'b')]);
      expect(g.relationship('a', 'b')?.key).toBe('half-sibling');
      expect(g.relationship('b', 'a')?.key).toBe('half-sibling');
    });

    it('shows half-siblings when both have a different second parent', () => {
      const g = new FamilyGraph([...kids, { id: 'aunt', gender: null }], [...shared, parent('aunt', 'b')]);
      expect(g.relationship('a', 'b')?.key).toBe('half-sibling');
    });
  });
});
