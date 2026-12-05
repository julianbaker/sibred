<script lang="ts">
  // family fork: a photo's family comments and the field to add one. Shown in the viewer's Info panel and in
  // Activity's comments panel (P147 part 2); both read the same list (asset-social.svelte.ts).
  import { assetSocial } from '#lib/family/asset-social.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import type { FamilyCommentResponseDto } from '@immich/sdk';
  import { Button, IconButton, Text, Textarea } from '@immich/ui';
  import { mdiDeleteOutline } from '@mdi/js';

  type Props = { assetId: string };
  let { assetId }: Props = $props();

  const comments = $derived(assetSocial.comments[assetId] ?? []);
  let text = $state('');
  let sending = $state(false);

  $effect(() => {
    void assetSocial.loadComments(assetId);
  });

  const onsubmit = async (event: Event) => {
    event.preventDefault();
    if (!text.trim()) {
      return;
    }
    sending = true;
    try {
      await assetSocial.addComment(assetId, text.trim());
      text = '';
    } catch (error) {
      handleError(error, 'Could not add the comment');
    } finally {
      sending = false;
    }
  };

  const onDelete = async (comment: FamilyCommentResponseDto) => {
    try {
      await assetSocial.deleteComment(assetId, comment.id);
    } catch (error) {
      handleError(error, 'Could not delete the comment');
    }
  };

  const formatDate = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' });
</script>

{#if comments.length === 0}
  <Text size="small" color="muted">No comments yet.</Text>
{/if}
<ul class="flex flex-col gap-3">
  {#each comments as comment (comment.id)}
    <li class="flex items-start gap-2">
      <div class="min-w-0 flex-1">
        <Text size="small" class="wrap-break-word whitespace-pre-wrap">{comment.text}</Text>
        <Text size="tiny" color="muted">{comment.userName ?? 'Former member'} · {formatDate(comment.createdAt)}</Text>
      </div>
      {#if comment.canDelete}
        <IconButton
          icon={mdiDeleteOutline}
          aria-label="Delete comment"
          size="small"
          shape="round"
          color="secondary"
          variant="ghost"
          onclick={() => onDelete(comment)}
        />
      {/if}
    </li>
  {/each}
</ul>
<!-- viewers may comment too (owner 2026-11-25) -->
<form {onsubmit} class="mt-3 flex flex-col gap-2">
  <Textarea bind:value={text} placeholder="Add a comment: who, where, when…" />
  <div>
    <Button size="small" type="submit" loading={sending} disabled={!text.trim()}>Comment</Button>
  </div>
</form>
