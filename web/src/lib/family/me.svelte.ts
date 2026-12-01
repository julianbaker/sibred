// family fork: who the signed-in user is in the family tree ("This is me"). Their picture everywhere is that
// person's face, never a separate account avatar (owner 2026-12-01).
import { authManager } from '#lib/managers/auth-manager.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { getFamilyPeople, type FamilyPersonResponseDto } from '@immich/sdk';

class Me {
  /** The family person linked to this account, or null when nobody is (or it isn't known yet). */
  person = $state<FamilyPersonResponseDto | null>(null);
  loaded = $state(false);
  #loading: Promise<void> | null = null;

  constructor() {
    // another account signing in must never see the last one's face
    eventManager.on({ AuthLogout: () => this.reset(), AuthUserLoaded: () => this.reset() });
  }

  load(): Promise<void> {
    this.#loading ??= this.refresh();
    return this.#loading;
  }

  /** Ask again: after "This is me", or after their picture changed. */
  async refresh(): Promise<void> {
    try {
      const people = await getFamilyPeople();
      this.person = people.find((person) => person.linkedUserId === authManager.user.id) ?? null;
      this.loaded = true;
    } catch {
      // not in a family, or offline: no face, and try again next time
      this.person = null;
      this.#loading = null;
    }
  }

  reset() {
    this.person = null;
    this.loaded = false;
    this.#loading = null;
  }
}

export const me = new Me();
