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
| REST: statistics | `asset.repository.getStatistics`, people/person statistics | Asset stats: scoped by service (personal lists own); person counts use `visibleFaces` (live, Timeline). |
| REST: people / face counts | `person.repository`, family people | Faces of live Timeline photos only. |
| REST: tags | `tag` services | Own tags; tagged-photo lists go through the timeline rules. |
| REST: activity (comments, likes, counts) | `activity.repository` | Round 9: reads and counts apply `albumReadable` for the viewer; album-level comments stay; writing on a photo needs `AssetRead`. |
| REST: shared links | link services | Public links are refused in a family (`familyRefuseSharedLinks`). |
| Downloads | `download.repository` | Album manifests `familyReadablePhoto`; motion id and size masked per downloader (round 9). |
| Sync: assets | `AssetSync` | Own rows; motion id masked (round 9). |
| Sync: asset exif, edits, metadata, OCR | respective classes | Own. |
| Sync: asset faces V2 | `AssetFaceSync` | Own. |
| Sync: asset faces V3 | `AssetFaceSync` | Round 9 gap fixed: cluster-group faces now pass `albumReadable`. Deletes carry only the face id. |
| Sync: albums, album users | `AlbumSync`, `AlbumUserSync` | Member rows; cover id only for a live Timeline/Archive photo. |
| Sync: album assets, exif, to-asset upserts | `AlbumAsset*`, `AlbumToAssetSync` | `albumReadable`; motion id masked. |
| Sync: album-to-asset deletes | `AlbumToAssetSync.getDeletes` | Round 9 gap fixed: only ids of photos the member can read. |
| Sync: memories, memory-to-asset (upserts V1/V2, deletes) | `MemorySync`, `MemoryToAssetSync` | Live Timeline photos only (upserts and deletes). |
| Sync: stacks | `StackSync` | Own stacks. |
| Sync: people, person groups | `PersonSync` | Own people. `faceAssetId` is a face id, not an asset id. |
| Websocket: `on_upload_success`, `AssetUploadReadyV2` | `job.service` | Round 9: one final read (`getForUploadEvent`): live and listed only, metadata as it is now, motion id readable only. The motion file's uploader is a recipient too and gets the same payload. |
| Websocket: `AssetEditReadyV2` | `job.service` | Sent to the photo's uploader; motion id masked unless the same uploader's. |
| Websocket: `on_asset_update` | `asset.service`, `notification.service` | Favorites overlay and motion mask. |
| Websocket: trash, delete, restore, hidden, stack, album update | `notification.service` | Ids go to the acting owner or to album audiences; no metadata. |
| Notifications / emails | `notification.service` | Authorization and the cover are resolved at send time; versioned album mail, older queued album mail discarded; removed members dropped. |

## Known limits

- Album sync rows are not re-sent when a motion file changes state later (no update id bump).
- The upload event cannot give the motion file's uploader a different payload from the other recipients.
