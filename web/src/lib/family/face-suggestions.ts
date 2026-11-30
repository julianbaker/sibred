// family fork: who an unnamed face most likely is, the same way as the mobile app
// (immich-app src/lib/family-tree/suggestions.ts): the close family of the people already named in the photo.
import { childrenOf, parentsOf, partnersOf, siblingsOf, type FamilyGraph } from '#lib/family/tree/layout.ts';

const MAX = 8;
/** A suggestion needs a real reason: a close link, or two weaker ones together. */
const MIN_SCORE = 3;

/** A suggested person, with a few words on why (shown under their face). */
export type FaceSuggestion = { id: string; reason: string };

const firstName = (graph: FamilyGraph, id: string) => graph.people.get(id)?.name.trim().split(/\s+/, 1)[0] || 'Unnamed';

/**
The likeliest people for a face, best first: partners, children, parents and siblings of whoever is already named
in the photo. `candidates` are the people who may be offered (never those already named in it).
*/
export const suggestForFace = (graph: FamilyGraph, namedInPhoto: string[], candidates: string[]): FaceSuggestion[] => {
  const allowed = new Set(candidates.filter((id) => !namedInPhoto.includes(id)));
  const tallies = new Map<string, { score: number; best: number; reason: string }>();
  const give = (id: string, points: number, reason: string) => {
    if (!allowed.has(id)) {
      return;
    }
    const tally = tallies.get(id) ?? { score: 0, best: 0, reason: '' };
    tally.score += points;
    if (points > tally.best) {
      tally.best = points;
      tally.reason = reason;
    }
    tallies.set(id, tally);
  };
  for (const person of namedInPhoto) {
    if (!graph.people.has(person)) {
      continue;
    }
    const name = firstName(graph, person);
    for (const id of partnersOf(graph, person)) {
      give(id, 4, `${name}’s partner`);
    }
    for (const id of childrenOf(graph, person)) {
      give(id, 3, `${name}’s child`);
    }
    for (const id of parentsOf(graph, person)) {
      give(id, 3, `${name}’s parent`);
    }
    for (const id of siblingsOf(graph, person)) {
      give(id, 2, `${name}’s sibling`);
    }
  }
  return [...tallies]
    .filter(([, tally]) => tally.score >= MIN_SCORE)
    .sort(
      ([a, ta], [b, tb]) =>
        tb.score - ta.score || (graph.people.get(a)?.name ?? '').localeCompare(graph.people.get(b)?.name ?? ''),
    )
    .slice(0, MAX)
    .map(([id, tally]) => ({ id, reason: tally.reason }));
};
