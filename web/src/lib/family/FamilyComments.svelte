<script lang="ts" module>
  import { SvelteMap as DraftMap } from 'svelte/reactivity';

  // what's typed and not sent yet, per photo, so a draft stays with its photo and survives closing the panel (B228)
  const drafts = new DraftMap<string, string>();
</script>

<script lang="ts">
  // family fork: a photo's family comments and the field to add one, in the look of Immich's own album comments
  // (ActivityViewer): each comment a gray bubble beside the writer's picture, the time under it, and a rounded
  // field to write in. In a panel (`pinned`) the list scrolls and the field stays at the bottom; in the viewer's
  // Info panel they sit in the flow. Both read the same list (asset-social.svelte.ts), shown in the viewer's Info
  // panel and in Activity's comments panel (P147 part 2).
  import PosterAvatar from '#lib/family/activity/PosterAvatar.svelte';
  import { feedTime } from '#lib/family/activity/feed.ts';
  import { assetSocial } from '#lib/family/asset-social.svelte.ts';
  import { peopleByUser } from '#lib/family/people-by-user.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import type { FamilyCommentResponseDto } from '@immich/sdk';
  import { IconButton, LoadingSpinner, Text, Textarea } from '@immich/ui';
  import { mdiDeleteOutline, mdiSend } from '@mdi/js';
  import { tick } from 'svelte';

  type Props = {
    assetId: string;
    /** In a panel: the list scrolls, the field stays at the bottom. */
    pinned?: boolean;
  };
  let { assetId, pinned = false }: Props = $props();

  const personOf = $derived(peopleByUser.map);
  $effect(() => {
    void peopleByUser.load();
  });

  const comments = $derived(assetSocial.comments[assetId] ?? []);
  const text = $derived(drafts.get(assetId) ?? '');
  const setText = (value: string) => {
    if (value) {
      drafts.set(assetId, value);
    } else {
      drafts.delete(assetId);
    }
  };
  let sending = $state(false);
  let list = $state<HTMLElement>();

  $effect(() => {
    void assetSocial.loadComments(assetId);
  });

  // in a panel, open on the newest comment, at the bottom by the field, as a conversation does
  let scrolledFor = '';
  $effect(() => {
    if (pinned && list && comments.length > 0 && scrolledFor !== assetId) {
      scrolledFor = assetId;
      void tick().then(() => list?.scrollTo({ top: list.scrollHeight }));
    }
  });

  const send = async () => {
    // the photo and text at the moment of sending, even if another photo opens while it sends (B228)
    const id = assetId;
    const body = text.trim();
    if (!body || sending) {
      return;
    }
    sending = true;
    try {
      await assetSocial.addComment(id, body);
      if (drafts.get(id)?.trim() === body) {
        drafts.delete(id);
      }
      await tick();
      list?.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    } catch (error) {
      handleError(error, 'Could not add the comment');
    } finally {
      sending = false;
    }
  };

  const onsubmit = (event: Event) => {
    event.preventDefault();
    void send();
  };

  // Enter sends; Shift-Enter starts a new line
  const onkeydown = (event: KeyboardEvent) => {
    // Escape with something typed leaves the field and keeps the draft, rather than closing what's around it (B228)
    if (event.key === 'Escape' && text) {
      event.preventDefault();
      event.stopPropagation();
      const field = event.currentTarget as HTMLElement;
      // focus stays in the comments panel, if there is one, rather than falling to the page
      const panel = field.closest<HTMLElement>('aside[tabindex]');
      if (panel) {
        panel.focus();
      } else {
        field.blur();
      }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const onDelete = async (comment: FamilyCommentResponseDto) => {
    try {
      await assetSocial.deleteComment(assetId, comment.id);
    } catch (error) {
      handleError(error, 'Could not delete the comment');
    }
  };

  const fullDate = (date: string) =>
    new Date(date).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
</script>

<div class={pinned ? 'flex min-h-0 grow flex-col' : 'flex flex-col'}>
  <div bind:this={list} class={pinned ? 'min-h-0 grow immich-scrollbar overflow-y-auto px-4 pt-3' : ''}>
    {#if comments.length === 0}
      <Text size="small" color="muted" class={pinned ? 'py-2' : ''}>No comments yet.</Text>
    {/if}
    <ul class="flex flex-col gap-3 {pinned ? 'pb-3' : ''}">
      {#each comments as comment (comment.id)}
        <li class="group flex items-start gap-2.5">
          <PosterAvatar
            userId={comment.userId}
            name={comment.userName ?? 'Former member'}
            person={comment.userId ? personOf.get(comment.userId) : undefined}
            size="small"
          />
          <div class="flex min-w-0 grow flex-col gap-1">
            <div class="rounded-2xl rounded-tl-md bg-gray-200 px-3 py-2 dark:bg-gray-800">
              <p class="text-xs font-semibold">{comment.userName ?? 'Former member'}</p>
              <p class="text-sm wrap-break-word whitespace-pre-wrap">{comment.text}</p>
            </div>
            <time
              datetime={comment.createdAt}
              title={fullDate(comment.createdAt)}
              class="ps-3 text-xs text-gray-500 dark:text-gray-400">{feedTime(comment.createdAt)}</time
            >
          </div>
          {#if comment.canDelete}
            <div
              class="opacity-100 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
            >
              <IconButton
                icon={mdiDeleteOutline}
                aria-label="Delete Comment"
                size="small"
                shape="round"
                color="secondary"
                variant="ghost"
                onclick={() => onDelete(comment)}
              />
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  </div>

  <!-- viewers may comment too (owner 2026-11-25) -->
  <form {onsubmit} class={pinned ? 'border-t border-subtle p-3' : 'mt-4'}>
    <div class="flex items-end gap-2 rounded-3xl bg-gray-200 py-1 ps-4 pe-1 dark:bg-gray-800">
      <Textarea
        bind:value={() => text, setText}
        rows={1}
        grow
        {onkeydown}
        aria-label="Add a Comment"
        placeholder="Add a comment: who, where, when…"
        class="max-h-40 grow resize-none border-0 bg-transparent py-2 text-sm ring-0! outline-none dark:bg-transparent"
      />
      <div class="flex size-10 shrink-0 items-center justify-center">
        {#if sending}
          <LoadingSpinner />
        {:else}
          <IconButton
            type="submit"
            icon={mdiSend}
            aria-label="Send"
            shape="round"
            variant="ghost"
            color={text.trim() ? 'primary' : 'secondary'}
            disabled={!text.trim()}
          />
        {/if}
      </div>
    </div>
  </form>
</div>
