# Family read rule: where an asset id or asset-derived data leaves the server

The rule: a member reads every live, non-Locked photo any member uploaded. Trashed, Locked and orphaned Hidden
(a Live Photo video whose still is gone or unreadable) photos are the uploader's alone. A still names its motion
file only while that file is live and not Locked, and its stack summary names the primary only while that is
readable. "Own" means the query is scoped to the caller's own rows, so the rule has nothing to hide.

Shared helpers: `familyReadablePhoto`, `albumReadable` (family-access.ts), `readableMotionId` (utils/database.ts),
`familyMaskMotionIds` and `familyMaskStackSummaries` (family-favorites.ts, run on every REST body by
`FamilyFavoritesInterceptor` and by services that emit mapped assets).

| Channel | Where | Rule applied |
| --- | --- | --- |
| REST: asset details, search (legacy, V3), random, explore, memories, stacks, album/people asset lists | `mapAsset` output | Access checks per id (`checkAccess`); motion id and stack summary masked once in the interceptor. Search/list queries apply the family visibility filters. |
| REST: timeline buckets | `asset.repository.getTimeBucket` | Uploader scoping and personal lists in `timeline.service`; motion id masked in SQL (`readableMotionId`). |
| REST: album detail/list | `album.repository` | Album read access; counts and dates from `getMetadataForIds` use Timeline/Archive and live photos only (stricter than the rule). Cover only a live Timeline/Archive photo. |
| REST: stacks | `stack.repository` | Children: live Timeline/Archive only. Stack read needs a readable primary (`checkStackReadAccess`); summary on a photo masked when the primary is unreadable. |
| REST: duplicates | `duplicate.repository` | Own (`ownerId = caller`). |
| REST: map markers | `map.repository` | Family visibility rule, album pins via `familyReadablePhoto`. |
| REST: search suggestions, cities (explore) | `search.repository` | Live Timeline photos only (stricter). |
| REST: statistics | `asset.repository.getStatistics`, `person.repository` | Asset stats: scoped by service (personal lists own). Person counts and lists use `familyFaces` (live, visible faces on live Timeline or Archive photos of family members, removed members included). |
| REST: people / face counts | `person.repository` (`familyFaces`), `family.repository.getFamilyPeople` | Faces of live Timeline or Archive photos of members only. |
| REST: tags | `tag` services | Own tags; tagged-photo lists go through the timeline rules. |
| REST: activity (comments, likes, counts) | `activity.repository` | Round 9: reads and counts apply `albumReadable` for the viewer; album-level comments stay; writing on a photo needs `AssetRead`. |
| REST: shared links | link services | Public links are refused in a family (`familyRefuseSharedLinks`). |
| Downloads | `download.repository` | Album manifests `familyReadablePhoto`; motion id and size masked per downloader (round 9). |
| Sync: assets | `AssetSync` | Own rows; motion id masked (round 9). |
| Sync: asset exif, edits, metadata, OCR | respective classes | Own. |
| Sync: asset faces (V2, V3), people, person groups | removed (step 2) | Nothing is sent: faces name a photo and where in it, and people are the family's, read over REST. Only the audit table cleanup (`AssetFaceAuditCleanup`) remains. Round 9's `albumReadable` filter on V3 went with the stream. |
| Sync: albums, album users | `AlbumSync`, `AlbumUserSync` | Member rows; cover id only for a live Timeline/Archive photo. |
| Sync: album assets, exif, to-asset upserts | `AlbumAsset*`, `AlbumToAssetSync` | `albumReadable`; motion id masked. |
| Sync: album-to-asset deletes | `AlbumToAssetSync.getDeletes` | Round 9 gap fixed: only ids of photos the member can read. |
| Sync: memories, memory-to-asset (upserts V1/V2, deletes) | `MemorySync`, `MemoryToAssetSync` | Upserts: live Timeline photos only. Deletes: the id of a photo that is gone for good, or of a live Timeline or Archive photo (not Timeline only). |
| Sync: stacks | `StackSync` | Own stacks. |
| HLS streaming (`hls.service.ts`) | `video_stream_session.userId` and `assetId` | Round 11: a session is bound to the viewer and the photo it was started for. Every playlist, segment (cached or generated) and end checks the session's own photo with `AssetView`, so an open session stops when its uploader makes the video private. |
| Websocket: `on_upload_success`, `AssetUploadReadyV2` | `job.service` | Round 9: one final read (`getForUploadEvent`): live and listed only, metadata as it is now, motion id readable only. The motion file's uploader is a recipient too and gets the same payload. Round 10: `isFavorite` is the uploader's own bookmark in the family, `false` for everyone else (and always `false` in `on_upload_success`). Round 11: the bookmark is selected inside the same `getForUploadEvent` statement as the visibility check, and the motion check is the canonical one. |
| Websocket: `AssetEditReadyV2` | `job.service` | Sent to the photo's uploader; motion id masked unless the same uploader's. Round 10: `isFavorite` is the uploader's bookmark. Round 11: the motion check is the canonical one (below). |
| Websocket: `on_asset_update` | `asset.service`, `notification.service` | Favorites overlay and motion mask. |
| Websocket: trash, delete, restore, hidden, stack, album update | `notification.service` | Ids go to the acting owner or to album audiences; no metadata. |
| Notifications / emails | `notification.service` | Authorization and the cover are resolved at send time; versioned album mail, older queued album mail discarded; removed members dropped. |
| Upload: duplicate response (`uploadAsset`, bulk upload check) | `asset-media.service`, `family.repository.insertUploadChecked`, `getFamilyUploadDuplicates` | A duplicate answer names an existing photo's id, so it is limited to what the rule lets the uploader read: their own copy first (trashed included), else a live Timeline or Archive photo of a current or removed member. Another member's trashed or Locked photo is never matched. Photo, size, metadata, sidecar, hidden video half and the uploader's favorite commit in the same transaction under the family and file lock, so the id never names an unfinished photo. |
| Account closure (Delete Account, Administration delete) | `family-account.service`, `family.repository.closeAccount` | The closed account's row stays as "Former member" (placeholder email, no profile picture served); its photos, tags and published albums stay with the family under the normal rule. Its Locked photos are deleted, its private albums deleted, and cleanup is retried from data. Nothing about the account is readable through photos beyond the name "Former member". |
| Pending file deletions | `family_pending_file_deletion`, `asset.repository.remove`, `storage.service.handleDeleteFiles` | Server-side only: paths of permanently deleted photos, never returned by any route or sync stream. Retried nightly; after ten failed attempts a row is kept and logged. |
| Tags | `tag.service`, `tag.repository`, `TagAccess` | A tag left by a former member is listed and usable by every current member to read and filter; renaming, deleting or tagging photos with any tag needs an Admin or Member (Viewers are refused, since it rewrites photos). |
| Shared Live Photo video (link, unlink, orphan) | `asset.repository.linkMotion`, `hideMotionForLink`, `releaseOrphanMotion`, `showOrphanMotion` | Changed only under the video's row lock with references counted again. An orphaned video of another member goes to its owner's trash (not shown to the other member) and a trashed video cannot be linked, so `readableMotionId` masking never meets a half-linked video. |

## Family endpoints

Every route and service under `server/src/family` that returns asset ids or data derived from a photo. "Readable" is the family rule: a live Timeline or Archive photo uploaded by a family member (removed members' photos stay). Line numbers are in `family.repository.ts` unless a file is named. Routes that return nothing derived from a photo (invites, members, roles, well-known, relations, people records without counts, pets scan, setup) are listed at the end.

| Route or service | Where | Rule applied |
| --- | --- | --- |
| `GET /family/feed`: photo groups | `getFeedPhotoGroups` 2165, filter 2181 | Live, `FAMILY_VISIBILITIES`, uploader is a family member. Asset ids, durations and counts come only from rows that pass. |
| `GET /family/feed/photos` (a group's photos) | `getFeedGroupPhotos` 2225, filter 2238 | Same filter; role check `family-feed.service.ts:65`. |
| Feed: comments | `getFeedComments` 2257, filter 2273 | Only comments on readable photos; text, commenters and the photo id come from the filtered CTE. |
| Feed: albums | `getFeedAlbums` 2309, filter 2331 | Published, undeleted albums; count and cover come only from readable photos (an album with none is left out). |
| `GET /family/library/places` | `family.service.ts:37`, `getLibraryPlaces` 116 | Uploaders of the viewer's family (`family-scope.ts:12`); live Timeline only (stricter than the rule). A removed viewer gets only their own. |
| Motion file rule (all channels) | `motionFileReadable` in `utils/database.ts` | Round 11: one predicate for sync, downloads (the motion row and its size are checked again when selected), the interceptor mask (`getUnreadableMotionFiles`), upload and edit events: live Timeline or Archive, or Hidden with a live Timeline or Archive still naming it, or the uploader's own. A Hidden video whose only still is private is the uploader's alone. |
| Family history motion ids | `family.service.ts` `getHistory` | Round 11: `livePhotoVideoId` in recorded before/after values is redacted on read when the reader can't read the file, so old rows are covered. |
| Albums filtered by photo, contributor counts | `album.repository` `getByAssetId`, `getByAssetIds`, `getContributorCounts` | Round 11: `albumReadable` is applied before matching and before counting. |
| `GET /family/history` (admin) | `getHistory` 1334 | Round 10 gap fixed: entries about or naming a photo (an asset edit, a deleted comment with its text and photo id, a new person cover's photo id) appear only while the photo is readable. Test: `family-asset-history.spec.ts`. |
| `GET /assets/:id/history` and revert | `family-asset-history.service.ts:91`, `getSharedAssetOwner` 1368 | Photo must be readable (live Timeline or Archive, family uploader); then admin or the photo's owner only. Entries are scoped to that photo (1382, 1406). Revert: Viewers refused (line 52). |
| `GET /assets/:id/people` | `family-people.service.ts:791`, `requireFamilyAsset` 1004, `getFamilyAssetIds` 1272 | Photo must be readable. |
| `GET/POST /assets/:id/comments` | `family-people.service.ts:809`, `:825` | Photo must be readable (`requireFamilyAsset`); current members only (`requireFamilyRole`, removed members fail). Viewers may write (owner decisions 2026-11-25). |
| `DELETE /comments/:id` | `family-people.service.ts:874` | Author or admin, current members only. Nothing about the photo is returned; the history entry it writes is filtered by `getHistory`. |
| `GET/PUT/DELETE /assets/:id/like(s)` | `family-people.service.ts:849`, `:855`, `:862` | Photo must be readable. A count and "liked by me", never who. |
| People list, person detail | `getFamilyPeople` 1779 | Face counts only from faces on readable photos (join on live Timeline/Archive photos of members). No asset ids. |
| Person crop (served) | `person.repository.getThumbnailPath` | The family has one crop per person, served only while its cover face passes `shareableFace` (live, visible, Timeline or Archive, uploaded by a member, of the person's kind). The per-owner crop methods (`canServeOwnThumbnail`, `getCoverSource`) no longer exist. |
| Set a person's cover | `family-people.service.ts:482`, `getShareableFaceInAsset` 2530 | The chosen photo must hold a shareable face of that person. |
| Cover repair and cleanup | `clearPrivateCovers` 2447, `getPeopleWithoutCover` 2474 | Crops and cover ids are dropped or replaced when their face leaves the readable set. |
| `GET /family/albums`, `GET /family/albums/:id` | `family-album.service.ts:17`, `:36` | Album ids and flags only. `AlbumRead` required; `removableAssetIds` is filtered by `AssetRead` (round 10 gap fixed: a photo you added and its uploader later locked or trashed is no longer listed). Test: `family-albums.spec.ts`. |
| Publish, make private, editors | `family-album.service.ts:42` to `:92` | Owner only, Contributor roles (Viewers refused); no photo data returned. |
| `POST /family/trash/delete` | `family-trash.service.ts:16` | Writers only; acts on the caller's own trashed photos (`emptyTrashAssets` 97). Returns a count. |
| Pet scan | `pets/family-pet.service.ts:231`, `getAssetForPetScan`, `getAssetsForPetScan`, `removePetFacesOnPrivatePhotos` | Background job; only live Timeline or Archive photos of members, and pet faces are removed from photos that leave that set. Returns nothing to a client. |
| `GET /faces?id=` (faces of a photo) | `person.service.getFacesById` | Current member; the photo must pass `AssetRead`; only visible faces. |
| Every person or face write: update (name, dates, hidden, color, cover), create, reassign faces, create or delete a face, merge, delete | `person.service`, `family-people.service` | An explicit Admin or Member check (`requireFamilyRole` with `CONTRIBUTOR_ROLES`) runs first, before anything changes; Viewers and removed members are refused. Only starring is open to a Viewer (it is their own). Then per-item access: `PersonCreate`, `FaceDelete`, `AssetUpdate` (`createFace`), `PersonMerge`, `PersonDelete`. A moved or deleted cover face is repaired through `repairCovers`. Test: a Viewer on their own photo in `family-people.spec.ts`. |
| Person statistics and a person's assets | `person.repository`, `family.repository` | Counts and lists only from `familyFaces` (Timeline and Archive, live, members' photos) and `getFamilyPeople`. |
| Cover pictures (served, chosen, repaired, cleaned up) | `getThumbnailPath`, `setPersonCover`, `clearPrivateCovers`, `deleteOrphanPictures` | The served crop and the cover are always a `shareableFace` (live, visible, on a Timeline or Archive photo of a member, of the person's kind); a changed cover clears its stored picture, orphan files are swept. A repair never replaces a cover a member just picked. |
| Imported face regions (XMP) | `metadata.service.applyTaggedFaces`, `family.repository.isSharedPhoto` | A name is made into a person, matched to one, or saved as a face only from a photo that is live, in the Timeline or Archive and uploaded by a member; a Locked, Hidden or trashed photo imports nothing. Re-reading a photo keeps each person's cover (the new face of the same person on that photo takes over) and repairs every person affected. |
| Face recognition (people and pets) | `person.service.handleRecognizeFaces`, `search.repository.searchFaces`, `getPetFaceForGrouping` | Inputs and candidates are only live, visible faces on live Timeline or Archive photos of family members (a removed member's photos stay in); a Locked, Hidden or trashed photo never decides who someone is. |
| Merge | `family-people.service.merge`, `family.repository.mergeFamilyPeople` | Writers only. Under the family graph lock, `family_person` rows then their `person_group` rows are locked in id order before faces and stars move, so a concurrent star or face assignment is carried over, not lost. No photo data returned. |
| Explicit delete | `person.service.deleteAll`, `person.repository.delete` (`notInTreeOf`) | Writers only. Refuses anyone in the family tree: checked early, then again under the graph lock and the row locks in the delete's own transaction, so a relation added meanwhile wins. |
| Cleanup of unneeded people (nightly, forced rebuild) | `person.repository.delete` (`onlyUnneeded`) | Locks `family_person` then `person_group` rows, then rechecks eligibility (no name, star, relation, face and so on) in a fresh statement before deleting. It does not look at the tree separately: a relation counts as a reason to keep. |
| Edit history writes | `family-owner-fields.ts:73` | Records an edit only for photos that stay readable. |
| Invites, members, roles, well-known, setup | `family-invite.*`, `family.service.ts`, `family-well-known.controller.ts` | No photo data. |
| Relations, person records | `family-people.service.ts` | No photo data (a relation never carries an asset id). |

## Exceptions by decision

- **Server-admin tools: integrity reports and downloads, job and queue inspection.** These belong to whoever runs the server, who can read the disk anyway (owner's rule: the admin owns security). They are reachable only by a server admin (`user.isAdmin`, `@Authenticated({ admin: true })` on every route of `integrity-admin.controller.ts`, `job.controller.ts` and `queue.controller.ts`). A family admin who is not also the server admin, and every family member, is refused. `src/controllers/admin-tools-access.spec.ts` fails if a route there stops requiring it.

## Known limits

- Album sync rows are not re-sent when a motion file changes state later (no update id bump).
- The upload event cannot give the motion file's uploader a different payload from the other recipients.
