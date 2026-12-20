<script lang="ts">
  // family fork: Add Account on Members makes an account directly; it joins the family as a Member (P174)
  import { executeMutation, queryClient } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { getStorageQuery } from '#lib/queries/server-info.query.ts';
  import { createUserAdminMutation } from '#lib/queries/user-admin.query.ts';
  import { ByteUnit, convertToBytes } from '#lib/utils/byte-units.ts';
  import { Field, FormModal, HelperText, Input, NumberInput, PasswordInput, Stack, Switch } from '@immich/ui';
  import { mdiAccountPlusOutline } from '@mdi/js';
  import { createQuery } from '@tanstack/svelte-query';
  import { t } from 'svelte-i18n';

  type Props = { onClose: (created?: boolean) => void };
  let { onClose }: Props = $props();

  // a dialog is mounted outside the page's query provider, so it names the client
  const queries = {
    config: createQuery(getUserConfigQuery, () => queryClient),
    storage: createQuery(getStorageQuery, () => queryClient),
  };
  const config = $derived(queries.config.data);

  let name = $state('');
  let email = $state('');
  let password = $state('');
  let passwordConfirm = $state('');
  let shouldChangePassword = $state(true);
  let notify = $state(true);
  let quotaSize = $state<number | undefined>();
  let creating = $state(false);

  const quotaSizeInBytes = $derived(typeof quotaSize === 'number' ? convertToBytes(quotaSize, ByteUnit.GiB) : null);
  const quotaTooBig = $derived(
    !!quotaSizeInBytes && !!queries.storage.data && quotaSizeInBytes > queries.storage.data.diskSizeRaw,
  );
  const passwordMismatch = $derived(password !== passwordConfirm && passwordConfirm.length > 0);
  const valid = $derived(!passwordMismatch && !creating);

  const onSubmit = async (event: Event) => {
    event.preventDefault();
    if (!valid) {
      return;
    }
    creating = true;
    await executeMutation(
      createUserAdminMutation,
      [{ userAdminCreateDto: { email, password, shouldChangePassword, name, quotaSizeInBytes, notify } }],
      { onSuccess: () => onClose(true) },
    );
    creating = false;
  };
</script>

<FormModal
  title="Add Account"
  size="small"
  icon={mdiAccountPlusOutline}
  disabled={!valid}
  submitText="Add"
  onClose={() => onClose()}
  {onSubmit}
>
  <Stack gap={4}>
    <Field label={$t('name')} required>
      <Input bind:value={name} />
    </Field>
    <Field label={$t('email')} required>
      <Input bind:value={email} type="email" />
    </Field>
    <Field label={$t('password')} required={!config?.oauth.enabled}>
      <PasswordInput bind:value={password} autocomplete="new-password" />
    </Field>
    <Field label={$t('confirm_password')} required={!config?.oauth.enabled}>
      <PasswordInput bind:value={passwordConfirm} autocomplete="new-password" />
      {#if passwordMismatch}
        <HelperText color="danger">{$t('password_does_not_match')}</HelperText>
      {/if}
    </Field>
    <Field label={$t('admin.require_password_change_on_login')}>
      <Switch bind:checked={shouldChangePassword} />
    </Field>
    {#if config?.notifications.smtp.enabled}
      <Field label={$t('admin.send_welcome_email')}>
        <Switch bind:checked={notify} />
      </Field>
    {/if}
    <Field label={$t('admin.quota_size_gib')}>
      <NumberInput bind:value={quotaSize} min="0" step="1" placeholder={$t('unlimited')} />
      {#if quotaTooBig}
        <HelperText color="danger">{$t('errors.quota_higher_than_disk_size')}</HelperText>
      {/if}
    </Field>
  </Stack>
</FormModal>
