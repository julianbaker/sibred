<script lang="ts">
  import FormatMessage from '#lib/elements/FormatMessage.svelte';
  import { createPreloadedQuery, executeMutation } from '#lib/queries/client.ts';
  import { getUserConfigQuery } from '#lib/queries/config-user.query.ts';
  import { deleteUserAdminMutation } from '#lib/queries/user-admin.query.ts';
  import { getMyFamily, type UserAdminResponseDto } from '@immich/sdk';
  import { Alert, Checkbox, ConfirmModal, Field, Input, Label, Text } from '@immich/ui';
  import { mdiTrashCanOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import { t } from 'svelte-i18n';

  const query = createPreloadedQuery(getUserConfigQuery);
  const config = $derived(query.data);

  type Props = {
    user: UserAdminResponseDto;
    onClose: () => void;
  };

  let { user, onClose }: Props = $props();

  // family fork: a family member's photos stay with the family when the account is deleted (it is closed, not
  // purged); anyone else is deleted the stock way, and the text says so. Removed members are listed for family
  // admins only, so a server admin who is not one sees the stock text for them.
  let inFamily = $state(false);
  onMount(async () => {
    try {
      const family = await getMyFamily();
      inFamily = [...family.members, ...family.removedMembers].some((member) => member.userId === user.id);
    } catch {
      inFamily = false;
    }
  });

  let force = $state(false);
  let email = $state('');
  let disabled = $derived(force && email !== user.email);

  const handleClose = async (confirmed?: boolean) => {
    if (!confirmed) {
      onClose();
      return;
    }

    await executeMutation(deleteUserAdminMutation, [{ id: user.id, userAdminDeleteDto: { force } }], {
      onSuccess: onClose,
    });
  };
</script>

<ConfirmModal
  icon={mdiTrashCanOutline}
  title={$t('delete_user')}
  confirmText={force ? $t('permanently_delete') : $t('delete')}
  onClose={handleClose}
  {disabled}
>
  {#snippet prompt()}
    <div class="flex flex-col gap-4">
      <Text>
        {#if force}
          <FormatMessage
            key={inFamily ? 'admin.family_user_delete_immediately' : 'admin.user_delete_immediately'}
            values={{ user: user.name }}
          >
            {#snippet children({ message })}
              <b>{message}</b>
            {/snippet}
          </FormatMessage>
        {:else}
          <FormatMessage
            key={inFamily ? 'admin.family_user_delete_delay' : 'admin.user_delete_delay'}
            values={{ user: user.name, delay: config.user.deleteDelay }}
          >
            {#snippet children({ message })}
              <b>{message}</b>
            {/snippet}
          </FormatMessage>
        {/if}
      </Text>

      <div class="flex items-center gap-2">
        <Checkbox id="queue-user-deletion-checkbox" color="secondary" bind:checked={force} />
        <Label
          label={$t(
            inFamily ? 'admin.family_user_delete_immediately_checkbox' : 'admin.user_delete_immediately_checkbox',
          )}
          for="queue-user-deletion-checkbox"
        />
      </div>

      {#if force}
        <Alert color="danger" icon={false}>
          {$t(inFamily ? 'admin.family_force_delete_user_warning' : 'admin.force_delete_user_warning')}
        </Alert>

        <Field label={$t('admin.confirm_email_below', { values: { email: user.email } })}>
          <Input bind:value={email} />
        </Field>
      {/if}
    </div>
  {/snippet}
</ConfirmModal>
