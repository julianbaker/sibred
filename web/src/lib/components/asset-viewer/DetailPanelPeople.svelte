<script lang="ts">
  import ImageThumbnail from '#lib/components/assets/thumbnail/ImageThumbnail.svelte';
  import { familyAssetPeople } from '#lib/family/asset-people.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { assetViewerManager } from '#lib/managers/asset-viewer-manager.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { faceManager } from '#lib/stores/face.svelte.ts';
  import { locale } from '#lib/stores/preferences.store.ts';
  import { getPeopleThumbnailUrl } from '#lib/utils.ts';
  import { type AssetResponseDto } from '@immich/sdk';
  import { Button, IconButton, Text } from '@immich/ui';
  import { mdiEye, mdiEyeOff, mdiPencil, mdiPlus } from '@mdi/js';
  import { DateTime } from 'luxon';
  import { tick } from 'svelte';
  import { t } from 'svelte-i18n';

  type Props = {
    asset: AssetResponseDto;
    isOwner: boolean;
    previousRoute: string;
  };

  const { asset, isOwner, previousRoute }: Props = $props();

  const people = $derived(Array.from(faceManager.people));
  const visiblePeople = $derived(
    people
      .filter((p) => assetViewerManager.isShowingHiddenPeople || !p.isHidden)
      .map((person) => {
        if (!person.birthDate) {
          return { formattedBirthDate: undefined, formattedAge: undefined, ...person };
        }
        const personBirthDate = DateTime.fromISO(person.birthDate);
        const ageInYears = Math.floor(DateTime.fromISO(asset.localDateTime).diff(personBirthDate, 'years').years);
        const ageInMonths = Math.floor(DateTime.fromISO(asset.localDateTime).diff(personBirthDate, 'months').months);

        let formattedAge;
        if (ageInYears < 0) {
          return { formattedBirthDate: undefined, formattedAge: undefined, ...person };
        }
        if (ageInMonths < 12) {
          formattedAge = $t('age_months', { values: { months: ageInMonths } });
        } else if (ageInMonths > 12 && ageInMonths < 24) {
          formattedAge = $t('age_year_months', { values: { months: ageInMonths - 12 } });
        } else {
          formattedAge = $t('age_years', { values: { years: ageInYears } });
        }

        const formattedBirthDate = personBirthDate.toLocaleString(
          {
            month: 'long',
            day: 'numeric',
            year: 'numeric',
          },
          { locale: $locale },
        );
        return { formattedBirthDate, formattedAge, ...person };
      }),
  );

  // family fork: the family's record of someone in this photo (their family page, how they're related to you),
  // found through any of their faces here
  const familyOf = (personId: string) => {
    for (const face of faceManager.facesByPersonId.get(personId) ?? []) {
      const match = familyAssetPeople.byFaceId.get(face.id);
      if (match) {
        return match;
      }
    }
  };

  // family fork: on a phone the info panel covers the photo, so it steps aside for the box to be placed
  const tagSomeone = async () => {
    if (globalThis.matchMedia?.('(max-width: 767px)').matches) {
      assetViewerManager.closeDetailPanel();
      // let the photo take the freed space first: the box is placed from the photo's size at that moment
      await tick();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    assetViewerManager.toggleFaceEditMode();
  };
</script>

{#if !authManager.isSharedLink}
  <section class="px-4 pt-4 text-sm">
    {#if isOwner || visiblePeople.length > 0}
      <div class="flex h-10 w-full items-center justify-between">
        <Text size="small" color="muted">{$t('people')}</Text>
        <div class="flex items-center gap-2">
          {#if isOwner}
            {#if people.some((person) => person.isHidden)}
              <IconButton
                aria-label={$t('show_hidden_people')}
                icon={assetViewerManager.isShowingHiddenPeople ? mdiEyeOff : mdiEye}
                size="medium"
                shape="round"
                color="secondary"
                variant="ghost"
                onclick={() => assetViewerManager.toggleHiddenPeople()}
              />
            {/if}
            <!-- family fork: in a family, names are added and corrected on the faces in the photo
                 (FamilyFaceNames); what's left here is marking someone the photo missed, in words -->
            {#if familyState.inFamily}
              <Button size="small" variant="ghost" shape="round" onclick={tagSomeone}>Tag Someone</Button>
            {:else}
              <IconButton
                aria-label={$t('tag_people')}
                icon={mdiPlus}
                size="medium"
                shape="round"
                color="secondary"
                variant="ghost"
                onclick={() => assetViewerManager.toggleFaceEditMode()}
              />

              {#if faceManager.data.length > 0}
                <IconButton
                  aria-label={$t('edit_people')}
                  icon={mdiPencil}
                  size="medium"
                  shape="round"
                  color="secondary"
                  variant="ghost"
                  onclick={() => assetViewerManager.openEditFacesPanel()}
                />
              {/if}
            {/if}
          {/if}
        </div>
      </div>
    {/if}

    <div class="mt-2 grid {visiblePeople.length <= 6 ? 'grid-cols-3 gap-3' : 'grid-cols-4 gap-2'}">
      {#each visiblePeople as person (person.id)}
        {const personFaces = $derived(faceManager.facesByPersonId.get(person.id) ?? [])}
        {const isHighlighted = $derived(
          personFaces.some((f) => assetViewerManager.highlightedFaces.some((b) => b.id === f.id)),
        )}
        {const family = $derived(familyOf(person.id))}
        <a
          class="group outline-none"
          href={family ? Route.familyPerson({ id: family.personId }) : Route.viewPerson(person, { previousRoute })}
          onfocus={() => assetViewerManager.setHighlightedFaces(personFaces)}
          onblur={() => assetViewerManager.clearHighlightedFaces()}
          onpointerenter={() => assetViewerManager.setHighlightedFaces(personFaces)}
          onpointerleave={() => assetViewerManager.clearHighlightedFaces()}
        >
          <ImageThumbnail
            curve
            shadow
            url={getPeopleThumbnailUrl(person)}
            altText={person.name}
            title={person.name}
            widthStyle="100%"
            hidden={person.isHidden}
            highlighted={isHighlighted}
            class="outline-offset-2 outline-immich-primary group-focus-visible:outline-2 dark:outline-immich-dark-primary"
          />
          <p class="mt-1 truncate font-medium" title={person.name}>{person.name}</p>
          {#if person.birthDate && person.formattedAge}
            <p class="font-light {visiblePeople.length > 6 ? 'text-xs' : ''}" title={person.formattedBirthDate!}>
              {person.formattedAge}
            </p>
          {/if}
          <!-- family fork -->
          {#if family?.relationToMe}
            <p class="font-light text-gray-500 dark:text-gray-400 {visiblePeople.length > 6 ? 'text-xs' : ''}">
              {family.relationToMe.key === 'self' ? 'You' : `Your ${family.relationToMe.label}`}
            </p>
          {/if}
        </a>
      {/each}
    </div>
  </section>
{/if}
