<script lang="ts">
  // family fork: faces nobody has named yet, most photographed first, as the mobile app's Unidentified page.
  // Hidden people are a page below, from the row at the bottom.
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import FamilyPageLink from '#lib/family/FamilyPageLink.svelte';
  import FamilyPeopleGrid from '#lib/family/FamilyPeopleGrid.svelte';
  import { unidentifiedPeople } from '#lib/family/people-order.ts';
  import { Route } from '#lib/route.ts';
  import { Alert, Button, Text } from '@immich/ui';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  const unidentified = $derived(unidentifiedPeople(data.people ?? []));
  const hiddenCount = $derived((data.people ?? []).filter((person) => person.isHidden).length);
</script>

<UserPageLayout title={data.meta.title}>
  {#snippet buttons()}
    <Button href={Route.familyPeople()} variant="ghost" shape="round" size="small">People</Button>
  {/snippet}
  <div class="mx-auto flex max-w-5xl flex-col gap-6 px-2 pt-2 pb-16">
    {#if !data.people}
      <Alert color="secondary" title="You're not in a family library yet." />
    {:else}
      {#if unidentified.length > 0}
        <Text color="muted">Choose a face to name them, or to say who they already are.</Text>
        <FamilyPeopleGrid people={unidentified} />
      {:else}
        <Text color="muted">No unidentified faces found.</Text>
      {/if}
      {#if hiddenCount > 0}
        <!-- no count: hidden people are out of the way on purpose -->
        <FamilyPageLink href={Route.familyHidden()} label="Hidden" />
      {/if}
    {/if}
  </div>
</UserPageLayout>
