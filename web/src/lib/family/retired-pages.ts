// family fork: Immich pages a family library doesn't use (owner 2026-11-29). In a family they send you to Photos
// instead: Explore (People and Search cover it), Sharing, Shared Links and Partners (the family shares everything,
// and public links are off), Folders, Workflows and the buy-Immich page.
import { familyState } from '#lib/family/family-state.svelte.ts';
import { Route } from '#lib/route.ts';
import { redirect } from '@sveltejs/kit';

/** Call first in a retired page's `load`, after signing in is checked. Outside a family the page works as in Immich. */
export const leaveRetiredPage = async () => {
  await familyState.load();
  if (familyState.inFamily) {
    redirect(307, Route.photos());
  }
};
