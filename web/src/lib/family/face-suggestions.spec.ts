import { suggestForFace } from '#lib/family/face-suggestions.ts';
import { buildGraph, type TreeRelation } from '#lib/family/tree/layout.ts';

const people = (...ids: string[]) => ids.map((id) => ({ id, name: `${id} Winters`, gender: null, birthDate: null }));
let next = 0;
const relation = (type: string, personId: string, relatedPersonId: string): TreeRelation => ({
  id: `r${next++}`,
  personId,
  relatedPersonId,
  type,
  qualifier: null,
});

describe('face suggestions', () => {
  const everyone = ['Carl', 'Erin', 'Hal', 'Gus', 'Ada', 'Stranger'];
  const graph = buildGraph(people(...everyone), [
    relation('spouse', 'Carl', 'Erin'),
    relation('parent', 'Carl', 'Hal'),
    relation('parent', 'Erin', 'Hal'),
    relation('parent', 'Carl', 'Gus'),
    relation('parent', 'Ada', 'Carl'),
  ]);

  it('offers the close family of whoever is named in the photo, with why', () => {
    const suggestions = suggestForFace(graph, ['Carl'], everyone);
    expect(suggestions.map(({ id }) => id)).toEqual(['Erin', 'Ada', 'Gus', 'Hal']);
    expect(suggestions[0].reason).toBe('Carl’s partner');
    expect(suggestions.find(({ id }) => id === 'Ada')?.reason).toBe('Carl’s parent');
  });

  it('ranks someone linked to two people in the photo first, and never offers those already in it', () => {
    const suggestions = suggestForFace(graph, ['Carl', 'Erin'], everyone);
    expect(suggestions[0].id).toBe('Hal');
    expect(suggestions.map(({ id }) => id)).not.toContain('Carl');
    expect(suggestions.map(({ id }) => id)).not.toContain('Erin');
  });

  it('offers nobody without a link, and only people who may be offered', () => {
    expect(suggestForFace(graph, ['Stranger'], everyone)).toEqual([]);
    expect(suggestForFace(graph, ['Carl'], ['Hal']).map(({ id }) => id)).toEqual(['Hal']);
    // a sibling alone is a weak hint
    expect(suggestForFace(graph, ['Hal'], ['Gus'])).toEqual([]);
  });
});
