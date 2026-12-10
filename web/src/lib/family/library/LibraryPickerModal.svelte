<script lang="ts">
  // family fork: the Filters menu's People…, Country… and City… pickers. People are chosen several at a time; a
  // country or a city, one at a time (a new country replaces the last and its city; tapping the chosen one takes it
  // off). Each choice is a tag in the bar, as if it had been typed.
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import { library } from '#lib/family/library/library-state.svelte.ts';
  import {
    cityPlaces,
    matchScore,
    placeScore,
    placeTarget,
    type Place,
    type SearchTarget,
  } from '#lib/family/library/search.ts';
  import { Button, Input, Modal, ModalBody, ModalFooter, Text } from '@immich/ui';
  import { mdiCheck } from '@mdi/js';

  type Props = { kind: 'person' | 'country' | 'city'; onClose: () => void };
  let { kind, onClose }: Props = $props();

  const title = kind === 'person' ? 'People' : kind === 'country' ? 'Country' : 'City';
  let search = $state('');

  const country = library.terms.find((term) => term.kind === 'country');
  let chosenPeople = $state(library.terms.filter((term) => term.kind === 'person').map((term) => term.value));

  const matches = <T extends { name: string }>(items: T[], score = (item: T) => matchScore(item.name, search)) =>
    search.trim()
      ? items
          .map((item) => ({ item, score: score(item) }))
          .filter(({ score }) => score > 0)
          .sort((a, b) => b.score - a.score)
          .map(({ item }) => item)
      : items;

  const people = $derived(matches(library.people));
  const countries = $derived(
    matches(library.places.filter((place) => place.kind === 'country').sort((a, b) => a.name.localeCompare(b.name))),
  );
  // a city is picked within the country chosen
  const cities = $derived(
    matches(
      // labeled within the list shown: inside one country, Laugar needs no ", United States"
      cityPlaces(
        library.places
          .filter((place) => place.kind === 'city' && (!country || place.place?.country === country.value))
          .map((place) => place.place!),
      ).sort((a, b) => a.name.localeCompare(b.name)),
      (place) => placeScore(place, search),
    ),
  );

  const chosenPlace = (place: Place) => {
    const { kind: placeKind, value } = placeTarget(place);
    return library.terms.some((term) => term.kind === placeKind && term.value === value);
  };

  const togglePerson = (id: string) =>
    (chosenPeople = chosenPeople.includes(id) ? chosenPeople.filter((other) => other !== id) : [...chosenPeople, id]);

  const choosePlace = (place: Place) => {
    library.setPlace(place.kind, chosenPlace(place) ? null : placeTarget(place));
    onClose();
  };

  const applyPeople = () => {
    const byId = new Map(library.people.map((person) => [person.id, person]));
    const targets: SearchTarget[] = chosenPeople.flatMap((id) => {
      const person = byId.get(id);
      return person ? { kind: 'person' as const, value: id, title: person.name } : [];
    });
    library.setPeople(targets);
    onClose();
  };
</script>

<Modal {title} {onClose} size="small">
  <ModalBody>
    <div class="flex flex-col gap-3">
      <Input bind:value={search} placeholder="Search" aria-label="Search {title}" type="search" />
      <ul class="flex max-h-96 flex-col overflow-y-auto" aria-label={title}>
        {#if kind === 'person'}
          {#each people as person (person.id)}
            {const on = $derived(chosenPeople.includes(person.id))}
            <li>
              <button
                type="button"
                class="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-start hover:bg-gray-100 dark:hover:bg-gray-700"
                aria-pressed={on}
                onclick={() => togglePerson(person.id)}
              >
                <FamilyFace
                  id={person.id}
                  name={person.name}
                  hasPhotos={person.faceCount > 0}
                  class="size-9"
                  textClass="text-sm"
                />
                <span class="grow truncate">{person.name}</span>
                {#if on}
                  <svg class="size-5 text-primary" viewBox="0 0 24 24" aria-hidden="true">
                    <path d={mdiCheck} fill="currentColor" />
                  </svg>
                {/if}
              </button>
            </li>
          {:else}
            <li><Text color="muted">No one found.</Text></li>
          {/each}
        {:else}
          {#each kind === 'country' ? countries : cities as place (placeTarget(place).value)}
            {const on = $derived(chosenPlace(place))}
            <li>
              <button
                type="button"
                class="flex w-full items-center gap-3 rounded-lg p-2 text-start hover:bg-gray-100 dark:hover:bg-gray-700"
                aria-pressed={on}
                onclick={() => choosePlace(place)}
              >
                <span class="grow truncate">{place.name}</span>
                {#if on}
                  <svg class="size-5 text-primary" viewBox="0 0 24 24" aria-hidden="true">
                    <path d={mdiCheck} fill="currentColor" />
                  </svg>
                {/if}
              </button>
            </li>
          {:else}
            <li><Text color="muted">No places found.</Text></li>
          {/each}
        {/if}
      </ul>
    </div>
  </ModalBody>
  {#if kind === 'person'}
    <ModalFooter>
      <Button shape="round" color="secondary" onclick={onClose}>Cancel</Button>
      <Button shape="round" onclick={applyPeople}>Done</Button>
    </ModalFooter>
  {/if}
</Modal>
