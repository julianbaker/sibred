<script lang="ts">
  // family fork: the first person on a new sibred server names the family and becomes its admin. One field, then
  // on to the Family page, where they can invite the others.
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { setupLater } from '#lib/family/setup.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { getServerErrorMessage } from '#lib/utils/handle-error.ts';
  import { createFamily } from '@immich/sdk';
  import { Alert, Button, Field, Heading, Input, Text } from '@immich/ui';
  import { goto } from '$app/navigation';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  let name = $state('');
  let creating = $state(false);
  let errorMessage = $state('');

  const onsubmit = async (event: Event) => {
    event.preventDefault();
    if (!name.trim()) {
      return;
    }
    creating = true;
    errorMessage = '';
    try {
      await createFamily({ familyCreateDto: { name: name.trim() } });
      setupLater.clear();
      await familyState.refresh();
      await goto(Route.family(), { invalidateAll: true });
    } catch (error) {
      errorMessage = getServerErrorMessage(error) || 'The family could not be set up. Please try again.';
      creating = false;
    }
  };

  const later = async () => {
    setupLater.set();
    await goto(Route.photos());
  };
</script>

<UserPageLayout title={data.meta.title}>
  <div class="mx-auto flex max-w-2xl flex-col gap-6 px-4 pt-6 pb-16">
    {#if !authManager.user.isAdmin}
      <Alert color="secondary" title="This server has no family yet.">
        Whoever runs it sets the family up. Ask them, then come back.
      </Alert>
    {:else}
      <div class="flex flex-col gap-2">
        <Heading size="medium">Name your family</Heading>
        <Text color="muted">
          Everyone you invite will share one library of photos, the people in them and a family tree. You'll be the
          family's first admin: you can invite the others next.
        </Text>
      </div>
      <form {onsubmit} class="flex flex-col gap-4">
        <Field label="Family name" description="Shown on invite links, for example “The Winters family”.">
          <Input bind:value={name} placeholder="The Winters family" maxlength={80} />
        </Field>
        {#if errorMessage}
          <Alert color="danger" title={errorMessage} />
        {/if}
        <div class="flex items-center gap-2">
          <Button type="submit" shape="round" loading={creating} disabled={!name.trim()}>Set up the family</Button>
          <Button variant="ghost" shape="round" onclick={later}>Not now</Button>
        </div>
      </form>
    {/if}
  </div>
</UserPageLayout>
