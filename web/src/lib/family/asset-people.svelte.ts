// family fork: who the family says is in the photo on screen (their family page, and how they're related to
// you), keyed by face, so the photo's one People section can show it beside Immich's face tools
import { getFamilyAssetPeople, type FamilyAssetPersonResponseDto } from '@immich/sdk';
import { SvelteMap } from 'svelte/reactivity';

class FamilyAssetPeople {
  byFaceId = new SvelteMap<string, FamilyAssetPersonResponseDto>();
  #assetId = '';

  /** Loads the people of `assetId`; an answer for a photo that is no longer on screen is dropped. */
  async load(assetId: string) {
    this.#assetId = assetId;
    this.byFaceId.clear();
    const people = await getFamilyAssetPeople({ id: assetId }).catch(() => []);
    if (this.#assetId !== assetId) {
      return;
    }
    for (const person of people) {
      this.byFaceId.set(person.faceId, person);
    }
  }

  clear() {
    this.#assetId = '';
    this.byFaceId.clear();
  }
}

export const familyAssetPeople = new FamilyAssetPeople();
