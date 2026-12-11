<script lang="ts">
  import { handleUpdatePerson } from '#lib/services/person.service.ts';
  import { type PersonResponseDto } from '@immich/sdk';
  import { DatePicker, Field, FormModal, HelperText, Input, Stack } from '@immich/ui';
  import { mdiPencilOutline } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { t } from 'svelte-i18n';

  type Props = {
    person: PersonResponseDto;
    onClose: () => void;
  };

  const { person, onClose }: Props = $props();

  let name = $state(person.name);
  let birthDate = $state(person.birthDate);

  const onSubmit = async () => {
    const response = await handleUpdatePerson({
      id: person.id,
      name,
      birthDate,
    });

    if (response) {
      onClose();
    }
  };
</script>

<FormModal
  title={$t('edit_person')}
  size="small"
  icon={mdiPencilOutline}
  {onClose}
  {onSubmit}
  submitText={$t('submit')}
>
  <Stack gap={6}>
    <Field label={$t('name')}>
      <Input bind:value={name} />
    </Field>

    <Field label={$t('date_of_birth')}>
      <DatePicker
        bind:value={
          () => (birthDate ? DateTime.fromISO(birthDate) : undefined), (value) => (birthDate = value?.toISO() ?? null)
        }
        maxDate={DateTime.now()}
      />
      <HelperText>{$t('birthdate_set_description')}</HelperText>
    </Field>
  </Stack>
</FormModal>
