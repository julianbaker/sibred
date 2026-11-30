<script lang="ts">
  // family fork: people hidden from People and search (strangers, say); members can show them again
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import FamilyPeopleGrid from '#lib/family/FamilyPeopleGrid.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { bySurname } from '#lib/family/format.ts';
  import { Route } from '#lib/route.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { updateFamilyPerson, type FamilyPersonResponseDto } from '@immich/sdk';
  import { Alert, Button, Text } from '@immich/ui';
  import { invalidateAll } from '$app/navigation';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  const hidden = $derived((data.people ?? []).filter((person) => person.isHidden).sort(bySurname));
  let showing = $state<string | null>(null);

  const show = async (person: FamilyPersonResponseDto) => {
    showing = person.id;
    try {
      await updateFamilyPerson({ id: person.id, familyPersonUpdateDto: { isHidden: false } });
      await invalidateAll();
    } catch (error) {
      handleError(error, 'Could not show them again');
    } finally {
      showing = null;
    }
  };
</script>

<UserPageLayout title={data.meta.title}>
  {#snippet buttons()}
    <Button href={Route.familyUnidentified()} variant="ghost" shape="round" size="small">Unidentified</Button>
  {/snippet}
  <div class="mx-auto flex max-w-5xl flex-col gap-6 px-2 pt-2 pb-16">
    {#if !data.people}
      <Alert color="secondary" title="You're not in a family library yet." />
    {:else if hidden.length === 0}
      <Text color="muted">No one is hidden.</Text>
    {:else}
      <Text color="muted">Not shown in People or search. Their names still show on photos.</Text>
      <FamilyPeopleGrid people={hidden}>
        {#snippet below(person)}
          {#if familyState.canContribute}
            <Button
              size="small"
              variant="outline"
              shape="round"
              loading={showing === person.id}
              onclick={() => show(person)}>Show in People</Button
            >
          {/if}
        {/snippet}
      </FamilyPeopleGrid>
    {/if}
  </div>
</UserPageLayout>
