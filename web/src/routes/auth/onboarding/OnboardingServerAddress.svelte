<script lang="ts">
  // family fork: the optional External Domain, used for invite links. Empty saves nothing.
  import { isHttpUrl } from '#lib/family/server-address.ts';
  import { createPreloadedQuery, executeMutation } from '#lib/queries/client.ts';
  import { getAdminConfigQuery, updateAdminConfigMutation } from '#lib/queries/config-admin.query.ts';
  import { Field, HelperText, Input } from '@immich/ui';
  import { t } from 'svelte-i18n';

  const query = createPreloadedQuery(getAdminConfigQuery);

  let address = $state('');
  let showInvalid = $state(false);
  const trimmed = $derived(address.trim());
  const invalid = $derived(trimmed.length > 0 && !isHttpUrl(trimmed));

  /**
  Called by the onboarding page before it leaves this step. Waits for the save, so the next step's own save
  starts from the saved config. Returns false to stay: the address is invalid, or it could not be saved.
  */
  export const beforeLeave = async () => {
    if (trimmed.length === 0) {
      return true;
    }
    if (invalid) {
      showInvalid = true;
      return false;
    }

    // success also covers the address already being the saved one (nothing to write); a failed save shows its own toast
    let saved = false;
    await executeMutation(
      updateAdminConfigMutation,
      { server: { ...query.data.server, externalDomain: trimmed } },
      {
        onSuccess: () => {
          saved = true;
        },
      },
    );
    return saved;
  };
</script>

<div class="flex flex-col gap-4">
  <p>
    {$t('onboarding_server_address_description')}
  </p>

  <Field label={$t('server_address')} invalid={showInvalid && invalid}>
    <Input bind:value={address} placeholder={location.origin} type="url" autocomplete="off" />
    {#if showInvalid && invalid}
      <HelperText color="danger">{$t('onboarding_server_address_invalid')}</HelperText>
    {/if}
  </Field>
</div>
