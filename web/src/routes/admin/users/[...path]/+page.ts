import { Route } from '#lib/route.ts';
import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// family fork: users are managed in Members, the one place for it (P174); old links land there
export const load = (() => redirect(307, Route.family())) satisfies PageLoad;
