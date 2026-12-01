<script lang="ts">
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { getKeyboardActions } from '#lib/services/keyboard.service.ts';
  import { Container } from '@immich/ui';
  import { t } from 'svelte-i18n';
  import type { PageData } from './$types';
  import FamilySettings from './FamilySettings.svelte';
  import UserSettingsList from './UserSettingsList.svelte';

  type Props = {
    data: PageData;
  };

  let { data }: Props = $props();

  const { KeyboardShortcuts } = $derived(getKeyboardActions($t));
</script>

<UserPageLayout title={data.meta.title} actions={[KeyboardShortcuts]}>
  <!-- family fork: a family gets its own Settings page (rows that open a panel); Immich's list otherwise -->
  {#if familyState.inFamily}
    <FamilySettings />
  {:else}
    <Container size="medium" center>
      <UserSettingsList />
    </Container>
  {/if}
</UserPageLayout>
