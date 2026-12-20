<script lang="ts">
  // family fork: a member's account details, edited from Members, the one place users are managed (P174)
  import { executeMutation, queryClient } from '#lib/queries/client.ts';
  import { getStorageQuery } from '#lib/queries/server-info.query.ts';
  import { getUserAdminQuery, updateUserAdminMutation } from '#lib/queries/user-admin.query.ts';
  import { ByteUnit, convertFromBytes, convertToBytes } from '#lib/utils/byte-units.ts';
  import type { UserAdminResponseDto } from '@immich/sdk';
  import { Field, FormModal, HelperText, Input, LoadingSpinner, NumberInput, Stack } from '@immich/ui';
  import { mdiAccountEditOutline } from '@mdi/js';
  import { createQuery } from '@tanstack/svelte-query';
  import { t } from 'svelte-i18n';

  type Props = { userId: string; onClose: (changed?: boolean) => void };
  let { userId, onClose }: Props = $props();

  // a dialog is mounted outside the page's query provider, so it names the client
  const queries = {
    user: createQuery(
      () => ({ ...getUserAdminQuery(userId), staleTime: 0 }),
      () => queryClient,
    ),
    storage: createQuery(getStorageQuery, () => queryClient),
  };
  const user = $derived(queries.user.data);

  let email = $state('');
  let name = $state('');
  let quotaSize = $state<number | undefined>();
  let loaded: UserAdminResponseDto | undefined;

  $effect(() => {
    if (user && loaded?.id !== user.id) {
      loaded = user;
      email = user.email;
      name = user.name;
      quotaSize =
        typeof user.quotaSizeInBytes === 'number' ? convertFromBytes(user.quotaSizeInBytes, ByteUnit.GiB) : undefined;
    }
  });

  const quotaSizeBytes = $derived(typeof quotaSize === 'number' ? convertToBytes(quotaSize, ByteUnit.GiB) : null);
  const quotaTooBig = $derived(
    !!quotaSizeBytes &&
      quotaSizeBytes !== user?.quotaSizeInBytes &&
      !!queries.storage.data &&
      quotaSizeBytes > queries.storage.data.diskSizeRaw,
  );

  const onSubmit = async (event: Event) => {
    event.preventDefault();
    if (!user) {
      return;
    }
    await executeMutation(
      updateUserAdminMutation,
      [{ id: user.id, userAdminUpdateDto: { email, name, quotaSizeInBytes: quotaSizeBytes } }],
      { onSuccess: () => onClose(true) },
    );
  };
</script>

<FormModal
  title="Edit Account"
  size="small"
  icon={mdiAccountEditOutline}
  disabled={!user}
  onClose={() => onClose()}
  {onSubmit}
>
  {#if user}
    <Stack gap={4}>
      <Field label={$t('name')} required>
        <Input bind:value={name} />
      </Field>
      <Field label={$t('email')} required>
        <Input type="email" bind:value={email} />
      </Field>
      <Field label={$t('admin.quota_size_gib')}>
        <NumberInput bind:value={quotaSize} min="0" step="1" placeholder={$t('unlimited')} />
        {#if quotaTooBig}
          <HelperText color="danger">{$t('errors.quota_higher_than_disk_size')}</HelperText>
        {/if}
      </Field>
    </Stack>
  {:else}
    <LoadingSpinner />
  {/if}
</FormModal>
