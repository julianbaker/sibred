// family fork: a photo's likes and comments, kept once per photo, so the viewer's heart and Comments button, the
// Info panel's comments and Activity's comment posts show the same counts (P147 part 2, P153). Likes are anonymous
// (owner 2026-12-05): a count and whether you liked it, never who.
//
// Safe against overlapping requests (B230): a load that started before a like, comment or delete never overwrites
// it; the same photo is asked for once at a time and not again for a few seconds; likes and unlikes go to the
// server in order and the screen ends on the last one; a comment is never listed twice. Cleared on sign-out, so the
// next account on the tab never sees the last one's hearts or delete buttons.
import { eventManager } from '#lib/managers/event-manager.svelte.ts';
import {
  createFamilyComment,
  deleteFamilyComment,
  getFamilyComments,
  getFamilyLikes,
  likeFamilyAsset,
  unlikeFamilyAsset,
  type FamilyCommentResponseDto,
  type FamilyLikesResponseDto,
} from '@immich/sdk';

/** How long a photo's loaded likes or comments count as fresh, so posts and the viewer don't ask again at once. */
const FRESH_MS = 5000;

/** One kind of per-photo data: what's in flight, when it was loaded, and a version bumped by every change made here. */
class Loads {
  #inFlight = new Map<string, Promise<void>>();
  #loadedAt = new Map<string, number>();
  #version = new Map<string, number>();

  version(assetId: string) {
    return this.#version.get(assetId) ?? 0;
  }

  /** A change made here: loads already under way for this photo are stale. */
  changed(assetId: string) {
    this.#version.set(assetId, this.version(assetId) + 1);
    this.#loadedAt.set(assetId, Date.now());
  }

  load<T>(assetId: string, fetch: () => Promise<T>, apply: (value: T) => void, force = false) {
    const fresh = Date.now() - (this.#loadedAt.get(assetId) ?? 0) < FRESH_MS;
    if (!force && fresh) {
      return Promise.resolve();
    }
    const running = this.#inFlight.get(assetId);
    if (running) {
      return running;
    }
    const version = this.version(assetId);
    const request = fetch()
      .then((value) => {
        if (this.version(assetId) === version) {
          apply(value);
          this.#loadedAt.set(assetId, Date.now());
        }
      })
      .catch(() => {})
      .finally(() => this.#inFlight.delete(assetId));
    this.#inFlight.set(assetId, request);
    return request;
  }

  clear() {
    this.#inFlight.clear();
    this.#loadedAt.clear();
    // versions keep counting, so a load from before sign-out can't land afterwards
    for (const [key, version] of this.#version) {
      this.#version.set(key, version + 1);
    }
  }
}

export class AssetSocial {
  likes = $state<Record<string, FamilyLikesResponseDto>>({});
  comments = $state<Record<string, FamilyCommentResponseDto[]>>({});

  #likeLoads = new Loads();
  #commentLoads = new Loads();
  /** Each photo's likes and unlikes, sent one after another. */
  // bookkeeping, not shown: no need to be reactive
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  #likeQueue = new Map<string, Promise<unknown>>();

  constructor() {
    eventManager.on({ AuthLogout: () => this.clear() });
  }

  loadLikes(assetId: string, force = false) {
    return this.#likeLoads.load(
      assetId,
      () => getFamilyLikes({ id: assetId }),
      (likes) => (this.likes[assetId] = likes),
      force,
    );
  }

  loadComments(assetId: string, force = false) {
    return this.#commentLoads.load(
      assetId,
      () => getFamilyComments({ id: assetId }),
      (comments) => (this.comments[assetId] = comments),
      force,
    );
  }

  /** Likes or unlikes at once on screen; the server hears each click in order, and the last answer stays. */
  toggleLike(assetId: string) {
    const before = this.likes[assetId] ?? { count: 0, likedByMe: false };
    const liked = !before.likedByMe;
    this.likes[assetId] = { count: Math.max(0, before.count + (liked ? 1 : -1)), likedByMe: liked };
    this.#likeLoads.changed(assetId);
    const version = this.#likeLoads.version(assetId);

    const previous = this.#likeQueue.get(assetId) ?? Promise.resolve();
    const request = previous
      .catch(() => {})
      .then(() => (liked ? likeFamilyAsset({ id: assetId }) : unlikeFamilyAsset({ id: assetId })))
      .then((answer) => {
        if (this.#likeLoads.version(assetId) === version) {
          this.likes[assetId] = answer;
        }
      })
      .catch((error: unknown) => {
        // the server didn't take it: show what the server has
        this.#likeLoads.changed(assetId);
        void this.loadLikes(assetId, true);
        throw error;
      });
    this.#likeQueue.set(assetId, request);
    void request
      .finally(() => {
        if (this.#likeQueue.get(assetId) === request) {
          this.#likeQueue.delete(assetId);
        }
      })
      .catch(() => {});
    return request;
  }

  async addComment(assetId: string, text: string) {
    const comment = await createFamilyComment({ id: assetId, familyCommentCreateDto: { text } });
    this.#commentLoads.changed(assetId);
    const shown = this.comments[assetId] ?? [];
    if (shown.every(({ id }) => id !== comment.id)) {
      this.comments[assetId] = [...shown, comment];
    }
  }

  async deleteComment(assetId: string, commentId: string) {
    await deleteFamilyComment({ id: commentId });
    this.#commentLoads.changed(assetId);
    this.comments[assetId] = (this.comments[assetId] ?? []).filter(({ id }) => id !== commentId);
  }

  clear() {
    this.likes = {};
    this.comments = {};
    this.#likeLoads.clear();
    this.#commentLoads.clear();
    this.#likeQueue.clear();
  }
}

export const assetSocial = new AssetSocial();
