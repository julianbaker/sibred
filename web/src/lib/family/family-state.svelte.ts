// family fork: the signed-in user's family role, for showing family navigation and edit controls
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import { FamilyRole, getMyFamily, isHttpError } from '@immich/sdk';

export class FamilyState {
  inFamily = $state(false);
  role = $state<FamilyRole | null>(null);
  /** Members and admins can edit any family photo and the family's people; viewers only look. */
  canContribute = $derived(this.role === FamilyRole.Admin || this.role === FamilyRole.Member);
  isAdmin = $derived(this.role === FamilyRole.Admin);
  /** The server answered that this user is in no family (as opposed to the question failing): setting one up can be offered. */
  noFamily = $state(false);
  #loaded = false;
  #loading: Promise<void> | null = null;
  /** Bumped on every invalidation, so a request that was in flight at the time cannot store its answer. */
  #generation = 0;

  constructor() {
    // another user signing in, or this one signing out, never sees the previous membership
    eventManager.on({
      AuthLogout: () => this.invalidate(),
      AuthUserLoaded: () => this.invalidate(),
    });
  }

  /**
  Loads the membership once. A failed request is not kept: the next call asks again. Every caller while a
  request is in flight shares one promise, which resolves once the membership is known for the user as they
  are now: an answer dropped by an invalidation on the way is asked again for all of them, not only the
  first (B232: the second sharer used to get the bare request and read "not in a family").
  */
  load(): Promise<void> {
    if (this.#loaded) {
      return Promise.resolve();
    }
    this.#loading ??= this.#ask();
    return this.#loading;
  }

  #ask(): Promise<void> {
    const generation = this.#generation;
    const settled: Promise<void> = getMyFamily()
      .then((family) => {
        if (generation === this.#generation) {
          this.inFamily = true;
          this.role = family.role;
          this.noFamily = false;
          this.#loaded = true;
        }
      })
      .catch((error: unknown) => {
        // not in a family (or the request failed): show no family controls, and ask again next time
        if (generation === this.#generation) {
          this.inFamily = false;
          this.role = null;
          // a refusal from the server is an answer; anything else (offline, a server error) is not
          this.noFamily = isHttpError(error) && error.status >= 400 && error.status < 500 && error.status !== 401;
        }
      })
      .then(() => {
        if (this.#loading === settled) {
          this.#loading = null;
        }
        // forgotten while in flight (signing in announces the user more than once as a page loads): its answer
        // was dropped, so everyone waiting is answered by a fresh ask, never told "not in a family"
        return generation === this.#generation ? undefined : this.load();
      });
    return settled;
  }

  /** Forgets the membership: after signing in or out, or when a role may have changed. */
  invalidate() {
    this.#generation++;
    this.#loaded = false;
    this.#loading = null;
    this.inFamily = false;
    this.role = null;
    this.noFamily = false;
  }

  /** Forgets and asks again, e.g. after an admin changed a role or removed a member. */
  refresh(): Promise<void> {
    this.invalidate();
    return this.load();
  }
}

export const familyState = new FamilyState();
