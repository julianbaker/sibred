<script lang="ts">
  import type { PeopleFilter } from '#lib/types.ts';
  import { Button, Checkbox, FormModal, Label, Stack } from '@immich/ui';
  import { mdiTune } from '@mdi/js';
  import { untrack } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    filter: PeopleFilter;
    onClose: (filter?: PeopleFilter) => void;
  };

  let { filter, onClose }: Props = $props();

  let isFavorite = $state(untrack(() => filter.isFavorite));
  let isHidden = $state(untrack(() => filter.isHidden));

  const cycle = (value?: boolean) => {
    switch (value) {
      case undefined: {
        return true;
      }

      case true: {
        return false;
      }

      case false: {
        return undefined;
      }
    }
  };

  const onReset = () => {
    isFavorite = undefined;
    isHidden = undefined;
  };

  const onSubmit = () => {
    onClose({ isFavorite, isHidden });
  };
</script>

<FormModal title={$t('filters')} icon={mdiTune} {onClose} {onSubmit} size="small">
  <Stack gap={6}>
    <div class="flex items-center justify-between gap-2">
      <Label id="people-filter-favorite-label" for="people-filter-favorite">{$t('favorite')}</Label>
      <Checkbox
        id="people-filter-favorite"
        aria-labelledby="people-filter-favorite-label"
        bind:checked={() => isFavorite === true, () => (isFavorite = cycle(isFavorite))}
        indeterminate={isFavorite === undefined}
      />
    </div>
    <div class="flex items-center justify-between gap-2">
      <Label id="people-filter-hidden-label" for="people-filter-hidden">{$t('hidden')}</Label>
      <Checkbox
        id="people-filter-hidden"
        aria-labelledby="people-filter-hidden-label"
        bind:checked={() => isHidden === true, () => (isHidden = cycle(isHidden))}
        indeterminate={isHidden === undefined}
      />
    </div>
    <div class="flex justify-end">
      <Button size="small" variant="outline" color="secondary" shape="round" onclick={onReset}>{$t('reset')}</Button>
    </div>
  </Stack>
</FormModal>
