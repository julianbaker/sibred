<script lang="ts">
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { updateMyUser } from '@immich/sdk';
  import { Button, Field, Input, toastManager } from '@immich/ui';
  import { cloneDeep } from 'lodash-es';
  import { t } from 'svelte-i18n';
  import { createBubbler, preventDefault } from 'svelte/legacy';
  import { fade } from 'svelte/transition';

  let editedUser = $state(cloneDeep(authManager.user));
  const bubble = createBubbler();
  const showInternals = $derived(!familyState.inFamily || authManager.user.isAdmin);

  const handleSaveProfile = async () => {
    try {
      const data = await updateMyUser({
        userUpdateMeDto: {
          email: editedUser.email,
          name: editedUser.name,
        },
      });

      Object.assign(editedUser, data);
      authManager.setUser(data);

      toastManager.primary($t('saved_profile'));
    } catch (error) {
      handleError(error, $t('errors.unable_to_save_profile'));
    }
  };
</script>

<section class="my-4">
  <div in:fade={{ duration: 500 }}>
    <form autocomplete="off" onsubmit={preventDefault(bubble('submit'))}>
      <div class="flex flex-col gap-4 sm:ms-8">
        <!-- family fork: Immich's internals are for whoever runs the server -->
        {#if showInternals}
          <Field label={$t('user_id')} disabled>
            <Input bind:value={editedUser.id} />
          </Field>
        {/if}

        <Field label={$t('email')} required>
          <Input type="email" bind:value={editedUser.email} />
        </Field>

        <Field label={$t('name')} required>
          <Input bind:value={editedUser.name} />
        </Field>

        {#if showInternals}
          <Field label={$t('storage_label')} disabled>
            <Input value={editedUser.storageLabel || ''} />
          </Field>
        {/if}

        <div class="flex justify-end">
          <Button shape="round" type="submit" size="small" onclick={() => handleSaveProfile()}>{$t('save')}</Button>
        </div>
      </div>
    </form>
  </div>
</section>
