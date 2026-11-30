import { authenticate } from '#lib/utils/auth.ts';
import {
  getFamilyPeople,
  getFamilyPerson,
  getFamilyRelations,
  getFamilyRelatives,
  searchAssets,
  type AssetResponseDto,
} from '@immich/sdk';
import type { PageLoad } from './$types';

/** How many photos the strip on a person's page shows. */
const PHOTO_STRIP = 12;

// family fork: one person's details, relations and relatives
export const load = (async ({ url, params }) => {
  await authenticate(url);
  const [person, people, relations, relatives] = await Promise.all([
    getFamilyPerson({ id: params.id }),
    getFamilyPeople(),
    getFamilyRelations(),
    getFamilyRelatives({ id: params.id }),
  ]);
  // their newest photos, for the strip under their name (one more than shown tells whether there are more)
  let photos: AssetResponseDto[] = [];
  if (person.faceCount > 0) {
    photos = await searchAssets({
      metadataSearchDto: { personIds: [person.id], size: PHOTO_STRIP + 1, withExif: false },
    })
      .then(({ assets }) => assets.items)
      .catch(() => []);
  }
  return { person, people, relations, relatives, photos, meta: { title: person.name || 'Unnamed person' } };
}) satisfies PageLoad;
