<script lang="ts">
  // family fork: the family's comments on a photo. Who is in it is shown once, in the People section above
  // (DetailPanelPeople), from familyAssetPeople, which this loads. The viewer's Comments button scrolls here
  // (#family-comments, P147 part 2).
  import FamilyComments from '#lib/family/FamilyComments.svelte';
  import FamilyEditHistory from '#lib/family/FamilyEditHistory.svelte';
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import type { AssetResponseDto } from '@immich/sdk';
  import { Icon, Text } from '@immich/ui';
  import { mdiCommentOutline } from '@mdi/js';

  type Props = { asset: AssetResponseDto };
  let { asset }: Props = $props();

  const load = async (assetId: string) => {
    await familyState.load();
    if (!familyState.inFamily) {
      familyAssetPeople.clear();
      return;
    }
    void familyAssetPeople.load(assetId);
  };

  $effect(() => {
    void load(asset.id);
  });
</script>

{#if familyState.inFamily}
  <FamilyEditHistory {asset} />
  <section id="family-comments" class="scroll-mt-4 p-4">
    <div class="flex items-center gap-2 pb-2">
      <Icon icon={mdiCommentOutline} size="20" />
      <Text size="small" fontWeight="semi-bold">Comments</Text>
    </div>
    <FamilyComments assetId={asset.id} />
  </section>
{/if}
