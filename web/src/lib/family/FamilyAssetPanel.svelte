<script lang="ts">
  // family fork: the family's comments on a photo. Who is in it is shown once, in the People section above
  // (DetailPanelPeople), from familyAssetPeople, which this loads
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import {
    createFamilyComment,
    deleteFamilyComment,
    getFamilyComments,
    type AssetResponseDto,
    type FamilyCommentResponseDto,
  } from '@immich/sdk';
  import { Button, Icon, IconButton, Text, Textarea } from '@immich/ui';
  import { mdiCommentTextOutline, mdiDeleteOutline } from '@mdi/js';

  type Props = { asset: AssetResponseDto };
  let { asset }: Props = $props();

  let comments = $state<FamilyCommentResponseDto[]>([]);
  let text = $state('');
  let sending = $state(false);

  const load = async (assetId: string) => {
    await familyState.load();
    if (!familyState.inFamily) {
      familyAssetPeople.clear();
      return;
    }
    void familyAssetPeople.load(assetId);
    comments = await getFamilyComments({ id: assetId }).catch(() => []);
  };

  $effect(() => {
    void load(asset.id);
  });

  const onsubmit = async (event: Event) => {
    event.preventDefault();
    if (!text.trim()) {
      return;
    }
    sending = true;
    try {
      const comment = await createFamilyComment({ id: asset.id, familyCommentCreateDto: { text: text.trim() } });
      comments = [...comments, comment];
      text = '';
    } catch (error) {
      handleError(error, 'Could not add the comment');
    } finally {
      sending = false;
    }
  };

  const onDelete = async (comment: FamilyCommentResponseDto) => {
    try {
      await deleteFamilyComment({ id: comment.id });
      comments = comments.filter(({ id }) => id !== comment.id);
    } catch (error) {
      handleError(error, 'Could not delete the comment');
    }
  };

  const formatDate = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' });
</script>

{#if familyState.inFamily}
  <section class="p-4">
    <div class="flex items-center gap-2 pb-2">
      <Icon icon={mdiCommentTextOutline} size="20" />
      <Text size="small" fontWeight="semi-bold">Family comments</Text>
    </div>
    {#if comments.length === 0}
      <Text size="small" color="muted">No comments yet.</Text>
    {/if}
    <ul class="flex flex-col gap-3">
      {#each comments as comment (comment.id)}
        <li class="flex items-start gap-2">
          <div class="min-w-0 flex-1">
            <Text size="small" class="wrap-break-word whitespace-pre-wrap">{comment.text}</Text>
            <Text size="tiny" color="muted"
              >{comment.userName ?? 'Former member'} · {formatDate(comment.createdAt)}</Text
            >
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
    {#if familyState.inFamily}
      <form {onsubmit} class="mt-3 flex flex-col gap-2">
        <Textarea bind:value={text} placeholder="Add a comment: who, where, when…" />
        <div>
          <Button size="small" type="submit" loading={sending} disabled={!text.trim()}>Comment</Button>
        </div>
      </form>
    {/if}
  </section>
{/if}
