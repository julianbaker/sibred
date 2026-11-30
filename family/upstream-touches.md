# Upstream files touched by the fork

Every upstream file the fork changes, and why. Check these first when merging an upstream release.

| File | Change | Why |
|---|---|---|
| `.gitignore` | added `.family-build/` and `internal/` | local build logs; private planning repo |
| `AGENTS.md`, `CLAUDE.md` (new at root) | agent rules for the fork | upstream has none at v3.4.2; may conflict if upstream adds one |
| `docker/docker-compose.family-dev.yml` (new) | local dev overrides: stock ML image, ports on localhost only | the fork does not change ML; keeps the dev DB off the network |
| `server/src/schema/index.ts` | registers `FamilyTable`, `FamilyMemberTable`, `FamilyHistoryTable` (tables list + `DB` interface) | sql-tools and Kysely only see registered tables |
| `server/src/schema/migrations/ORDER` | appends `1795451404365-FamilyAddTables` | migration order file; merge conflicts here are resolved by keeping both lines in timestamp order |
| `server/src/services/base.service.ts` | `FamilyRepository` appended to `BASE_SERVICE_DEPENDENCIES`, the constructor and `BaseService.create` | services get repositories positionally; kept last to avoid conflicts |
| `server/src/repositories/index.ts` | registers `FamilyRepository` | Nest providers |
| `server/src/repositories/access.repository.ts` | adds `family: FamilyAccess` | family grants are checked next to the stock ones |
| `server/src/utils/access.ts` | a Viewer's writes (`VIEWER_BLOCKED_PERMISSIONS`: asset update/delete/upload/copy/edit, faces, people create/reassign/delete/merge, stacks, tags) are refused before any stock owner grant, and `requireFamilyWriter` for the service-level checks; `AssetRead`, `AssetView`, `AssetDownload` and `AssetEditGet` add the family read grant (timeline and archive, live; the stock partner check misses archived photos); `AssetUpdate` and `AssetDelete` (trashing) add the family grant only when a caller sets `familyGrant`; `AssetEditCreate` and `AssetEditDelete` stay owner-only; `PersonCreate`, `PersonReassign`, `FaceDelete` add the family face grant; `AssetShare` stays stock (any member may add family photos to albums) | members read, edit and identify people on any family photo; stacks, tags, asset metadata, jobs, memories, image edits and the trash stay owner-only; Viewers change nothing but may comment (owner 2026-11-25) |
| `server/src/repositories/event.repository.ts` | adds the `AlbumCreate` event | there is no stock event for new albums |
| `server/src/services/album.service.ts` | emits `AlbumCreate` after creating an album, only when the family feature is on | new albums are shared with every member |
| `server/src/enum.ts`, `server/src/constants.ts` | `ApiTag.Family` and its description | OpenAPI tag for `/family` |
| `server/src/services/index.ts`, `server/src/controllers/index.ts` | registers `FamilyService`, `FamilyController` | Nest providers and routes |
| `server/test/utils.ts`, `server/test/medium.factory.ts`, `server/test/repositories/access.repository.mock.ts` | `FamilyRepository` and `FamilyAccess` in the test factories and mocks | tests construct services with every repository |
| `open-api/immich-openapi-specs.json` | generated: `/family` endpoints and DTOs (additions only) | regenerated from the server |
| `server/src/queries/family.repository.sql` (new) | generated SQL for the family repository | upstream CI checks generated query files |
| `server/src/enum.ts` | `SourceType.Pet` (`pet`) | pet faces found by sibred's pet recognition (`server/src/family/pets/`) |
| `server/src/repositories/search.repository.ts` | `searchFaces` takes `pets`; pet faces only match pet faces, human faces never match pets | the two kinds of embedding share `face_search` but must never mix |
| `server/src/services/person.service.ts` | `handleDetectFaces` ignores pet faces when matching new detections | a person's face must never take over a pet's box |
| `server/src/services/index.ts` | registers `FamilyPetService` | Nest providers |
| `server/Dockerfile` | `pet-models` stage (models pinned by revision and sha256) copied to `/usr/src/app/sibred-models` | pet recognition runs in the server, no ML image change |
| `server/package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` | `onnxruntime-node` dependency; its CUDA-download install script disabled | runs the pet models; the CPU runtime ships in the package |
| `server/src/queries/search.repository.sql` | regenerated for the `searchFaces` pet filter | upstream CI checks generated query files |
| `.gitignore` | `sibred-models` | local copies of the models for development |

## Rules for merging upstream
- Keep every `// family fork` line. In positional lists (`BASE_SERVICE_DEPENDENCIES`, the `BaseService` constructor, `BaseService.create`, `test/utils.ts`) the family entries stay **last**.
- After merging, run `pnpm check`, the unit tests, `pnpm test:medium --run test/medium/specs/family`, and regenerate the OpenAPI spec and `server/src/queries`.
- `migrations:generate` prints spurious `DROP TYPE`/`CREATE TYPE` pairs for upstream enums (it compares enum values in a different order). Delete those lines from generated fork migrations, and write `down` with the overrides first and the tables last.
| `server/src/services/asset.service.ts` | `update` and `updateAll` call `familyBeforeAssetUpdate` | favourites, archive/hidden/locked, ratings, Live Photo links and duplicate choices stay with the owner; family edits are recorded in the history |
| `server/src/services/partner.service.ts` | `search` leaves out family members; `remove` and `update` refuse family pairs | the partner rows between members are managed by the server and never exposed |
| `server/src/repositories/websocket.repository.ts` | `clientSend` accepts a list of rooms | one send reaches every family member |
| `server/src/services/job.service.ts` | upload-ready events go to `getUploadRecipients(...)` (the owner, plus family members when the feature is on) | members see each other's new photos live |
| `server/src/dtos/config.dto.ts` | default `map.lightStyle`/`darkStyle` go through `familyMapStyles(...)` | OpenFreeMap instead of tiles.immich.cloud when the family feature is on |
| `server/src/services/map.service.ts` | map markers always include the user's family members | relatives don't have to switch on "include partners" for the map |
| `packages/sdk/src/fetch-client.ts` | regenerated with oazapfts from the spec (additions only) | web uses the `/family` endpoints |
| `server/helmet.json` | `connect-src` allows `https://tiles.openfreemap.org` | otherwise the browser blocks the OpenFreeMap tiles and the map is blank |
| `server/src/constants.ts` | `excludePaths` adds `/.well-known/apple-app-site-association` | served at the site root so iPhones open invite links in the app |
| `server/src/schema/migrations/ORDER` | appends `1795452946998-FamilyAddInvites` | invite tables |
| `web/src/lib/route.ts` | adds `Route.family()` | link to the Family page |
| `web/src/lib/components/shared-components/side-bar/UserSidebar.svelte` | "Family" item, shown only to family members (`familyState`) | navigation to members, invites and requests |
| `web/src/routes/invite/[token]/` (new), `web/src/routes/(user)/family/` (new), `web/src/lib/family/` (new) | public invite sign-up page; Family page | fork-only pages, in plain English (no i18n keys, to avoid conflicts in `i18n/en.json`) |
| `server/src/services/person.service.ts` | after a name or birth date update, calls `FamilyPeopleService.onStockPersonUpdate` | names and birth dates are shared family-wide, whichever screen changed them |
| `server/src/schema/migrations/ORDER` | appends `1795454307226-FamilyAddPeople` | people, relations, comments tables |
| `web/src/lib/components/asset-viewer/DetailPanel.svelte` | family members can edit captions, places and faces (`canEdit`); adds `FamilyAssetPanel` (people with ages, comments) | the server already allows these edits |
| `web/src/lib/components/asset-viewer/DetailPanelDate.svelte` | family members can edit dates | same |
| `web/src/routes/(user)/family/people/`, `.../tree/`, `.../browse/`, `web/src/lib/family/` (new) | people, person page, tree, browse by relation, bio renderer | fork-only |
| `server/src/commands/index.ts` | registers `FamilySetupCommand` (`immich-admin family-setup`) | creates the family on an existing server during cutover and prints counts to check |
| `family/rehearsal/` (new), `family/cutover.md` (new) | migration rehearsal (compose, seed, script) and the cutover plan with rollback | fork-only tooling |
| `server/src/repositories/database.repository.ts` | `allowUnorderedMigrations` is on in dev and whenever the installed migration history (`kysely_migrations`) contains a fork (`Family…`) migration; never decided by the family setting | a release can bring upstream migrations that sort before the fork's already-applied ones; without this the server refuses to start after an upgrade |
| `family/upgrade/upgrade.sh`, `family/upgrade.md`, `family/UPSTREAM_BASE` (new) | upgrade routine and checklist; the upstream release the fork is based on | fork-only |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `patches/@immich__sql-tools@0.7.0.patch` (new) | patches `@immich/sql-tools` to read enum values `ORDER BY enumsortorder` | without it, Postgres may return enum labels alphabetically once the catalog changes (it does after the family migrations), and schema-check reports false drift on six stock enums. Drop the patch once upstream fixes it |
| `server/Dockerfile` | `COPY patches ./patches` next to the lockfile | pnpm needs the patch files to install with the patched `@immich/sql-tools` |
| `server/src/services/person.service.ts` | `mergePeople` calls `FamilyPeopleService.beforeStockMerge` / `afterStockMerge`, and skips the "don't overwrite other users' names" check when the merge is family-wide | every member has a named copy of each person (a mirror of the family's record), so the stock check stopped a merge at the merging user's own copy and the family kept both people. Family-wide merges fold the merged person's details and relations into the kept one first |
| `server/src/services/person.service.ts` | `getThumbnail` falls back to `FamilyPeopleService.getThumbnailFallback` | members' mirrored copies of a person have no face crop, so the stock lookup returned 404 (broken images on the website tree and the app's People grid) for people whose faces are in another member's photos |
| `web/src/lib/components/shared-components/side-bar/UserSidebar.svelte` | in a family, People goes to the family's People page and is always shown; adds Family Tree, and Family Settings for admins only (replaces the single Family item) | the family's people, tree and admin tasks are separate jobs (owner, 2026-11-23) |
| `server/src/schema/migrations/ORDER` | appends `1795478073751-FamilyAddWordmark` | the website wordmark column |
| `README.md` | a short sibred introduction and "built on Immich" credit above Immich's README | the product name, with clear credit (AGPL) |
| `web/src/routes/+layout.svelte` | page titles end with the wordmark instead of "Immich"; loads the branding | sibred branding |
| `web/src/app.html`, `web/static/manifest.json`, `web/static/icon.svg`, `favicon.ico`, `apple-icon-180.png`, `manifest-icon-*.png` | "sibred" name and placeholder icons | sibred branding (replace the icons when there is a logo) |
| `NavigationBar.svelte`, `AuthPageLayout.svelte`, `SharedLinkPage.svelte`, `IndividualSharedViewer.svelte`, `AlbumViewer.svelte`, `ErrorLayout.svelte`, `OnboardingHello.svelte`, `DragAndDropUploadOverlay.svelte` | the Immich `<Logo>` is replaced by `<Wordmark>` (text set in Family Settings); the sign-in backdrop is a colour wash instead of the Immich logo | sibred branding; the "support Immich" purchase badges keep Immich's logo |
| `web/src/lib/components/shared-components/side-bar/BottomInfo.svelte`, `AuthPageLayout.svelte` | "Built on Immich" credit line | credit where it's due (AGPL) |
| `server/src/services/person.service.ts` | `handlePersonCleanup` skips person groups that are family people (`FamilyPeopleService.getPeopleToKeep`) | the nightly cleanup deletes every person without faces, which deleted the family's ancestors and relatives added by name, and their relations with them |
| `server/src/services/asset.service.ts`, `server/src/services/person.service.ts` | `familyGrant: true` on the `AssetUpdate` check in `update`, `updateAll` and `createFace` | the only stock `AssetUpdate` checks that take the family grant |
| `server/src/services/shared-link.service.ts`, `server/src/services/auth.service.ts` | `familyRefuseSharedLinks()` in `create`, `addAssets`, and before a share key or slug is validated | public sharing is off in a family archive; photos leave by download (owner 2026-11-25) |
| `server/src/schema/index.ts` | registers `FamilyAppLoginCodeTable` (tables list + `DB` interface) | one-time codes that open the iOS app signed in |
| `server/src/schema/migrations/ORDER` | appends `1795600000000-FamilyAppLoginCodes` and `1795610000000-FamilyInvitePerson` | sign-in codes table; invites tied to a family person |
| `server/src/services/index.ts`, `server/src/controllers/index.ts` | registers `FamilyAppLoginService`, `FamilyAppLoginController` | `POST /family/app-login-codes` and `/redeem` |
| `web/src/routes/app-login/` (new) | public page a one-time sign-in link opens in a browser | offers the app through its `sibred://` link; fork-only |
| `docker/example.env` | `IMMICH_VERSION=v3.4.2` instead of `v3` | the machine-learning image must match the Immich version sibred is built on |
| `server/src/services/asset.service.ts` | `update`/`updateAll` record the family history after the change succeeded (`familyBeforeAssetUpdate` returns the recorder) and, when a photo goes Locked or Hidden, call `FamilyPeopleService.onAssetsLeftFamilyView`; `deleteAll` sets `familyGrant: true` for an admin's trashing | a failed edit leaves no history; private photos' metadata never reaches it; covers cut from a photo that left the family's view are forgotten |
| `server/src/services/trash.service.ts` | `restore` and `empty` refuse Viewers (`requireFamilyWriter`) | Viewers change nothing, emptying the trash deletes for good |
| `server/src/services/person.service.ts` | `create`, `reassignFaces`, `reassignFacesById` and name/birth date updates refuse Viewers | the family's names come from `family_person`; a Viewer's own copy would otherwise rename a person for themselves only |
| `server/src/services/album.service.ts` | `create`, `addUsers` and `updateUser` cut a family Viewer's album role back to Viewer (`capFamilyViewers`) | viewers are viewers in albums; the family reconciliation does the same |
| `server/src/repositories/person.repository.ts` | `deleteEmptyGroups` skips person groups that have a `family_person` record | the stock cleanup must never delete a family person's group: its relations would cascade away |
| `server/src/services/person.service.ts` | `handlePersonCleanup` asks `getPeopleToKeep` (no longer tied to the flag); `mergePeople` takes the plan from `beforeStockMerge` and calls `afterStockMerge` *before* `deleteEmptyGroups` | merges validate the merged tree first and undo their relation changes for sources that did not merge |
| `server/src/services/person.service.spec.ts` | `getFamilyPersonGroupIds` mocked in `beforeEach`; one cleanup test for family people | the cleanup always asks which people are family people |
| `server/src/services/cluster-group.service.ts` | `createRequest`, `acceptRequest` and `leave` call `requireNoFamilyClusterChange` | members stay in the family's cluster group, and nobody joins it except through the family |
| `server/src/commands/index.ts` | registers `FamilyReleaseSharingCommand` | `immich-admin family-release-sharing` restores sharing the family wrote |
| `server/src/schema/index.ts`, `server/src/schema/migrations/ORDER` | registers `FamilyPartnerGrantTable`, `FamilyAlbumGrantTable`; appends `1795620000000-FamilySharingGrants` | remembers the partner and album-user rows the family wrote, to restore them when a member leaves |
| `server/src/repositories/database.repository.ts` | `allowUnorderedMigrations` when the installed migration history has a `Family` migration (`hasForkMigrations`) | decided from the database, not from a runtime setting |
| `web/src/routes/+layout.svelte`, `web/src/lib/components/shared-components/side-bar/BottomInfo.svelte`, `web/static/stock/` (new) | stock manifest and icons used when the server answers the branding request with an empty wordmark | stock branding if the family features are ever off; the static page still starts with sibred's icons until the script runs |
| `web/src/lib/components/shared-components/side-bar/UserSidebar.svelte` | in a family the menu is Photos, People, Family Tree, Map; then Favourites, Albums, Memories, Tags, Utilities, Archive, Locked Folder, Trash; then Family Settings for admins. Immich's own menu is kept for a server with no family | a family library's menu (owner 2026-11-29): Explore, Sharing, Shared Links, Folders and Recently Added are not offered |
| `web/src/routes/(user)/explore`, `sharing`, `shared-links/(list)`, `partners/[userId]`, `folders`, `workflows`, `workflows/[workflowId]`, `buy` (`+page.ts` / `+layout.ts`), `web/src/lib/family/retired-pages.ts` (new) | `leaveRetiredPage()` after `authenticate`: in a family these pages go to Photos | Immich pages a family library doesn't use |
| `web/src/routes/(user)/+layout.ts`, `+layout.svelte` | the family and role are loaded before any page draws; no drop-or-paste upload for a family's viewers | the menu never starts as Immich's; viewers add nothing |
| `web/src/lib/services/asset.service.ts`, `web/src/lib/services/album.service.ts` | the share-link actions (`Share`, `CreateSharedLink`) and an album's `Share` are hidden in a family (`$if`) | public links are off, and a family's albums are shared with every member already |
| `web/src/lib/components/shared-components/navigation-bar/NavigationBar.svelte` | no Upload button for a family's viewers | viewers add nothing |
| `web/src/lib/components/shared-components/side-bar/BottomInfo.svelte` | Immich's buy and supporter prompt only with stock branding | it belongs to Immich's own app |
| `web/src/routes/(user)/user-settings/UserSettingsList.svelte` | in a family: usage statistics, API Keys and Features only for the server's admin; purchase and partner-sharing settings hidden; "The iPhone app" added for every member | members see the settings that are about them |
| `web/src/lib/components/asset-viewer/DetailPanelPeople.svelte` | in a family, each person in a photo links to their family page and shows how they're related to you (`familyAssetPeople`, matched by face) | one People section in the photo's info panel instead of Immich's plus a second family list |
| `web/src/lib/route.ts` | adds `Route.familyUnidentified()` and `Route.familyHidden()` | the People page's Unidentified and Hidden pages |
| `web/src/lib/components/shared-components/side-bar/UserSidebar.svelte` | "Family" in the menu for every member; Utilities and the server box (disk space, status, version) only for the server's admin, with the "Built on Immich" credit kept for everyone | the family's page is for the whole family; Immich's tools and server details are for whoever runs it (owner 2026-11-30) |
| `web/src/routes/(user)/utilities/**/+page.ts`, `web/src/lib/family/retired-pages.ts` | `leaveServerAdminPage()`: in a family, Utilities pages send anyone but the server's admin to Photos | as above |
| `web/src/lib/components/shared-components/navigation-bar/AccountInfoPanel.svelte` | Immich's "Support & Feedback" link only for the server's admin | it leads to Immich's support pages |
| `web/src/routes/(user)/+layout.ts`, `web/src/routes/(user)/family/setup/` (new), `web/src/lib/family/setup.ts` (new), `web/src/lib/route.ts` (`Route.familySetup()`) | a server admin who is in no family is taken to "Set up your family" (name it, become its admin), unless they chose Not now in that browser | setting up a family in the web app instead of with `immich-admin family-setup` (owner 2026-11-30) |
| `web/src/lib/components/asset-viewer/PhotoViewer.svelte` | in a family, `FamilyFaceNames` draws a name (or "+") under every face; a click opens `FamilyFaceModal` (their page, Someone Else…, Remove Name From Photo, or "Who is this?" with the family's suggestions) | saying who is in a photo works as in the mobile app (owner 2026-11-30) |
| `web/src/lib/components/asset-viewer/DetailPanelPeople.svelte` | in a family, Immich's "+" and pencil are replaced by one "Tag Someone" button (marks a face the photo missed) | names are added and corrected on the faces themselves |

