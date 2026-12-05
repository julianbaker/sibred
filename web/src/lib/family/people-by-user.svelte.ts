// family fork: each account's family person (the person marked as that account), for faces beside posts and
// comments (B199). Loaded once per page load and shared.
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { getFamilyPeople, type FamilyPersonResponseDto } from '@immich/sdk';

class PeopleByUser {
  map = $state(new Map<string | null, FamilyPersonResponseDto>());
  #loading?: Promise<void>;

  constructor() {
    // another account may sign in on this tab, maybe in another family (B230)
    eventManager.on({
      AuthLogout: () => {
        this.map = new Map();
        this.#loading = undefined;
      },
    });
  }

  /** Uses people already loaded by the page, or loads them once. */
  load(people?: FamilyPersonResponseDto[] | null) {
    if (people) {
      this.set(people);
      return Promise.resolve();
    }
    this.#loading ??= getFamilyPeople()
      .then((loaded) => this.set(loaded))
      .catch(() => {
        this.#loading = undefined;
      });
    return this.#loading;
  }

  private set(people: FamilyPersonResponseDto[]) {
    this.map = new Map(people.filter((person) => person.linkedUserId).map((person) => [person.linkedUserId, person]));
  }
}

export const peopleByUser = new PeopleByUser();
