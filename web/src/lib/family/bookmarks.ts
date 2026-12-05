// family fork: in a family, Favorite is called Bookmark, with the bookmark symbol, so the heart can mean Like
// (owner 2026-12-04, P154, as the mobile app). The data is Immich's own isFavorite, private to each person.
import { familyState } from '#lib/family/family-state.svelte.ts';
import { mdiBookmark, mdiBookmarkMinusOutline, mdiBookmarkOutline } from '@mdi/js';

export const bookmarks = {
  get on() {
    return familyState.inFamily;
  },
  add: 'Bookmark',
  remove: 'Remove Bookmark',
  page: 'Bookmarks',
  added: 'Added to Bookmarks',
  removed: 'Removed from Bookmarks',
  addedCount: (count: number) =>
    count === 1 ? 'Added 1 photo to Bookmarks' : `Added ${count.toLocaleString()} photos to Bookmarks`,
  removedCount: (count: number) =>
    count === 1 ? 'Removed 1 photo from Bookmarks' : `Removed ${count.toLocaleString()} photos from Bookmarks`,
  icon: mdiBookmarkOutline,
  iconOn: mdiBookmark,
  iconRemove: mdiBookmarkMinusOutline,
};
