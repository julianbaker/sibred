// family fork: choosing a person's key photo (the face shown for them everywhere).
import { me } from '#lib/family/me.svelte.ts';
import { getFamilyPerson, setFamilyPersonCover } from '@immich/sdk';

export type FaceBox = { x1: number; y1: number; x2: number; y2: number; imageWidth: number; imageHeight: number };

/**
How to place a whole photo inside a square of `size` so the face fills it the way a profile picture does:
the face's box, widened to give the head some room, centered, and kept inside the photo.
Returns the photo's drawn width and height and its offset, all in the square's units.
*/
export const faceCrop = (box: FaceBox, size: number) => {
  const width = box.x2 - box.x1;
  const height = box.y2 - box.y1;
  const side = Math.min(Math.max(width, height) * 1.8, box.imageWidth, box.imageHeight);
  const left = Math.min(Math.max((box.x1 + box.x2) / 2 - side / 2, 0), box.imageWidth - side);
  const top = Math.min(Math.max((box.y1 + box.y2) / 2 - side / 2, 0), box.imageHeight - side);
  const scale = size / side;
  return {
    width: box.imageWidth * scale,
    height: box.imageHeight * scale,
    // ("|| 0": no negative zero)
    left: -left * scale || 0,
    top: -top * scale || 0,
  };
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
Sets the key photo and waits until the new picture exists. The server answers at once and makes the picture in
the background; the person's `updatedAt` changes again when it is ready, and that value is what every face on
the page uses to fetch the picture. Returning early showed the old face until a reload (owner 2026-12-01).
*/
export const setKeyPhoto = async (personId: string, assetId: string) => {
  const queued = await setFamilyPersonCover({ id: personId, familyPersonCoverDto: { assetId } });
  for (let attempt = 0; attempt < 20; attempt++) {
    await wait(600);
    const person = await getFamilyPerson({ id: personId }).catch(() => null);
    if (person && person.updatedAt !== queued.updatedAt) {
      break;
    }
  }
  // the signed-in user's own face (top bar, Settings) follows when it was theirs
  await me.refresh();
};
