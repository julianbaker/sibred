<script lang="ts">
  // family fork: one person's details, bio, relations and relatives
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import AddRelative, { type RelativeKind } from '#lib/family/AddRelative.svelte';
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import InvitePersonModal from '#lib/family/InvitePersonModal.svelte';
  import PartialDateInput from '#lib/family/PartialDateInput.svelte';
  import type { FamilyInviteRequestCreateWithPersonDto } from '#lib/family/app-login.ts';
  import { renderBio } from '#lib/family/bio.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { BROWSE_KEYS, RELATIVE_GROUPS, bySurname, formatDate } from '#lib/family/format.ts';
  import { me } from '#lib/family/me.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import {
    AssetMediaSize,
    FamilyGender,
    FamilyRelationQualifier,
    FamilyRelationType,
    createFamilyInviteRequest,
    createFamilyRelation,
    deleteFamilyRelation,
    mergePeople,
    setFamilyPersonCover,
    updateFamilyPerson,
    type FamilyRelationResponseDto,
  } from '@immich/sdk';
  import {
    Alert,
    Button,
    ContextMenuButton,
    Field,
    Heading,
    Icon,
    Input,
    Select,
    Text,
    Textarea,
    modalManager,
    toastManager,
    type MenuItems,
  } from '@immich/ui';
  import {
    mdiAccountBoxOutline,
    mdiAccountCheckOutline,
    mdiAccountMultipleOutline,
    mdiAccountOffOutline,
    mdiChevronRight,
    mdiEmailOutline,
    mdiEyeOffOutline,
    mdiEyeOutline,
    mdiFamilyTree,
  } from '@mdi/js';
  import { onMount } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  onMount(() => void familyState.load());

  const person = $derived(data.person);
  const names = $derived(new Map(data.people.map((item) => [item.id, item.name || 'Unnamed'])));
  const isMe = $derived(person.linkedUserId === authManager.user.id);
  const linkedElsewhere = $derived(
    data.people.some((item) => item.id !== person.id && item.linkedUserId === authManager.user.id),
  );

  // editing
  let editing = $state(false);
  let name = $state('');
  let birthDate = $state('');
  let deathDate = $state('');
  let gender = $state<'' | FamilyGender>('');
  let bio = $state('');
  let saving = $state(false);

  const startEditing = () => {
    name = person.name;
    birthDate = person.birthDate ?? '';
    deathDate = person.deathDate ?? '';
    gender = person.gender ?? '';
    bio = person.bio ?? '';
    editing = true;
  };

  const save = async (event: Event) => {
    event.preventDefault();
    saving = true;
    try {
      await updateFamilyPerson({
        id: person.id,
        familyPersonUpdateDto: {
          name: name.trim() || undefined,
          birthDate: birthDate || null,
          deathDate: deathDate || null,
          gender: gender || null,
          bio: bio.trim() || null,
        },
      });
      editing = false;
      await invalidateAll();
    } catch (error) {
      handleError(error, 'Could not save');
    } finally {
      saving = false;
    }
  };

  // merging: duplicates of the same person (same name, or chosen by hand). The person on this page
  // is kept; the other's faces, relations and missing details move onto them, for every member.
  const duplicates = $derived(
    person.name
      ? data.people.filter(
          (item) => item.id !== person.id && item.name.trim().toLowerCase() === person.name.trim().toLowerCase(),
        )
      : [],
  );
  let mergeId = $state('');
  let merging = $state(false);

  const merge = async (otherId: string) => {
    const other = data.people.find((item) => item.id === otherId);
    const label = other?.name || 'this person';
    if (
      !confirm(
        `Merge ${label} into ${person.name || 'this person'}? Their photos and relations move here, for everyone.`,
      )
    ) {
      return;
    }
    merging = true;
    try {
      await mergePeople({ mergePersonDto: { ids: [person.id, otherId] } });
      mergeId = '';
      await invalidateAll();
      await goto(Route.familyPerson({ id: person.id }), { invalidateAll: true });
    } catch (error) {
      handleError(error, 'Could not merge');
    } finally {
      merging = false;
    }
  };

  const setMe = async (linked: boolean) => {
    try {
      await updateFamilyPerson({
        id: person.id,
        familyPersonUpdateDto: { linkedUserId: linked ? authManager.user.id : null },
      });
      await Promise.all([invalidateAll(), me.refresh()]);
    } catch (error) {
      handleError(error, 'Could not update');
    }
  };

  // inviting this person: admins make the link; members ask an admin; viewers, pets and people who
  // already have an account don't get the option
  const canInvite = $derived(familyState.canContribute && person.kind !== 'pet' && !person.linkedUserId);
  let askingForInvite = $state(false);
  let askedForInvite = $state(false);

  const invite = () => modalManager.show(InvitePersonModal, { person: { id: person.id, name: person.name } });

  const askForInvite = async () => {
    askingForInvite = true;
    try {
      const dto: FamilyInviteRequestCreateWithPersonDto = {
        name: person.name || 'Unnamed person',
        personId: person.id,
      };
      await createFamilyInviteRequest({ familyInviteRequestCreateDto: dto });
      askedForInvite = true;
      toastManager.primary(`Asked an admin to invite ${person.name || 'them'}`);
    } catch (error) {
      handleError(error, 'Could not send the request');
    } finally {
      askingForInvite = false;
    }
  };

  const setHidden = async (isHidden: boolean) => {
    try {
      await updateFamilyPerson({ id: person.id, familyPersonUpdateDto: { isHidden } });
      await invalidateAll();
    } catch (error) {
      handleError(error, isHidden ? 'Could not hide them' : 'Could not show them again');
    }
  };

  // their photos, newest first: a strip under their name, and all of them from See All
  const STRIP = 12;
  const strip = $derived(data.photos.slice(0, STRIP));
  const byId = $derived(new Map(data.people.map((item) => [item.id, item])));

  // choosing their picture: "Change picture" turns the strip into a chooser (a tap or click on a photo sets it),
  // since a web page has no touch-and-hold menu to put Make Key Photo in
  // Settings' "Change Picture" lands here with ?picture=1, already choosing
  let choosingPicture = $state(false);
  $effect(() => {
    if (page.url.searchParams.has('picture') && familyState.canContribute) {
      choosingPicture = true;
    }
  });
  let settingPicture = $state<string | null>(null);
  const setPicture = async (assetId: string) => {
    settingPicture = assetId;
    try {
      await setFamilyPersonCover({ id: person.id, familyPersonCoverDto: { assetId } });
      choosingPicture = false;
      toastManager.primary('Picture changed. It can take a moment to show.');
      await Promise.all([invalidateAll(), me.refresh()]);
    } catch (error) {
      handleError(error, 'Could not change the picture');
    } finally {
      settingPicture = null;
    }
  };

  // everything that isn't the tree or Edit, under one More button (so a phone shows one tidy row of buttons)
  let mergeDetails = $state<HTMLDetailsElement>();
  const moreItems = $derived.by((): MenuItems => {
    const items: MenuItems = [];
    if (familyState.canContribute) {
      if (strip.length > 0) {
        items.push({ title: 'Change Picture', icon: mdiAccountBoxOutline, onAction: () => (choosingPicture = true) });
      }
      if (isMe) {
        items.push({ title: 'This Isn’t Me', icon: mdiAccountOffOutline, onAction: () => setMe(false) });
      } else if (!person.linkedUserId && !linkedElsewhere) {
        items.push({ title: 'This Is Me', icon: mdiAccountCheckOutline, onAction: () => setMe(true) });
      }
      items.push(
        {
          title: person.isHidden ? 'Show in People' : 'Hide from People',
          icon: person.isHidden ? mdiEyeOutline : mdiEyeOffOutline,
          onAction: () => setHidden(!person.isHidden),
        },
        {
          title: 'Same Person As…',
          icon: mdiAccountMultipleOutline,
          onAction: () => {
            if (mergeDetails) {
              mergeDetails.open = true;
              mergeDetails.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          },
        },
      );
    }
    if (canInvite) {
      items.push(
        familyState.isAdmin
          ? { title: 'Invite to sibred…', icon: mdiEmailOutline, onAction: invite }
          : {
              title: 'Ask an Admin to Invite Them',
              icon: mdiEmailOutline,
              $if: () => !askedForInvite && !askingForInvite,
              onAction: askForInvite,
            },
      );
    }
    return items;
  });

  // one place to add a relative (the mobile app's Add Relative): the everyday kinds as buttons, the rest in a form
  let addingRelative = $state(false);

  // quick add, like the tree: parent, partner, sibling, child
  let quickAdd = $state<RelativeKind | null>(null);
  const quickButtons: Array<{ kind: RelativeKind; label: string }> = [
    { kind: 'parent', label: 'Parent' },
    { kind: 'spouse', label: 'Partner' },
    { kind: 'sibling', label: 'Sibling' },
    { kind: 'child', label: 'Child' },
  ];

  // relations
  type Choice = 'parent' | 'child' | 'spouse' | 'sibling' | 'godparent' | 'godchild' | 'friend' | 'custom';
  const choices: Array<{ value: Choice; label: string }> = [
    { value: 'parent', label: 'Parent' },
    { value: 'child', label: 'Child' },
    { value: 'spouse', label: 'Spouse or partner' },
    { value: 'sibling', label: 'Brother or sister' },
    { value: 'godparent', label: 'Godparent' },
    { value: 'godchild', label: 'Godchild' },
    { value: 'friend', label: 'Friend' },
    { value: 'custom', label: 'Something else' },
  ];
  const qualifiers: Partial<Record<Choice, Array<{ value: string; label: string }>>> = {
    parent: [
      { value: '', label: 'Birth parent' },
      { value: FamilyRelationQualifier.Adopted, label: 'Adoptive parent' },
      { value: FamilyRelationQualifier.Step, label: 'Step-parent' },
    ],
    child: [
      { value: '', label: 'Birth child' },
      { value: FamilyRelationQualifier.Adopted, label: 'Adopted child' },
      { value: FamilyRelationQualifier.Step, label: 'Stepchild' },
    ],
    sibling: [
      { value: '', label: 'Full sibling' },
      { value: FamilyRelationQualifier.Half, label: 'Half-sibling' },
      { value: FamilyRelationQualifier.Step, label: 'Step-sibling' },
      { value: FamilyRelationQualifier.Adopted, label: 'Adopted sibling' },
    ],
    spouse: [
      { value: '', label: 'Current' },
      { value: FamilyRelationQualifier.Former, label: 'Former' },
    ],
  };

  let choice = $state<Choice>('parent');
  let qualifier = $state('');
  let otherId = $state('');
  let customLabel = $state('');
  let addingRelation = $state(false);

  const others = $derived(
    data.people
      .filter((item) => item.id !== person.id && item.name)
      .sort(bySurname)
      .map((item) => ({ value: item.id, label: item.name })),
  );

  const addRelation = async (event: Event) => {
    event.preventDefault();
    if (!otherId) {
      return;
    }
    // "otherId is the <choice> of this person"
    const forward: Record<Choice, { type: FamilyRelationType; otherFirst: boolean }> = {
      parent: { type: FamilyRelationType.Parent, otherFirst: true },
      child: { type: FamilyRelationType.Parent, otherFirst: false },
      spouse: { type: FamilyRelationType.Spouse, otherFirst: true },
      sibling: { type: FamilyRelationType.Sibling, otherFirst: true },
      godparent: { type: FamilyRelationType.Godparent, otherFirst: true },
      godchild: { type: FamilyRelationType.Godparent, otherFirst: false },
      friend: { type: FamilyRelationType.Friend, otherFirst: true },
      custom: { type: FamilyRelationType.Custom, otherFirst: true },
    };
    const { type, otherFirst } = forward[choice];
    addingRelation = true;
    try {
      await createFamilyRelation({
        familyRelationCreateDto: {
          personId: otherFirst ? otherId : person.id,
          relatedPersonId: otherFirst ? person.id : otherId,
          type,
          qualifier: (qualifier || null) as FamilyRelationQualifier | null,
          label: choice === 'custom' ? customLabel.trim() || null : null,
        },
      });
      otherId = '';
      customLabel = '';
      await invalidateAll();
    } catch (error) {
      handleError(error, 'Could not add the relation');
    } finally {
      addingRelation = false;
    }
  };

  const ownRelations = $derived(
    data.relations.filter((relation) => relation.personId === person.id || relation.relatedPersonId === person.id),
  );

  const describe = (relation: FamilyRelationResponseDto) => {
    const other = relation.personId === person.id ? relation.relatedPersonId : relation.personId;
    const otherName = names.get(other) ?? 'Someone';
    const q = relation.qualifier ? `${relation.qualifier} ` : '';
    switch (relation.type) {
      case FamilyRelationType.Parent: {
        return relation.personId === person.id ? `${q}parent of ${otherName}` : `${otherName} is their ${q}parent`;
      }
      case FamilyRelationType.Godparent: {
        return relation.personId === person.id ? `godparent of ${otherName}` : `${otherName} is their godparent`;
      }
      case FamilyRelationType.Custom: {
        return relation.personId === person.id
          ? `${relation.label} to ${otherName}`
          : `${otherName} is their ${relation.label}`;
      }
      default: {
        return `${q}${relation.type} of ${otherName}`;
      }
    }
  };

  const removeRelation = async (relation: FamilyRelationResponseDto) => {
    try {
      await deleteFamilyRelation({ id: relation.id });
      await invalidateAll();
    } catch (error) {
      handleError(error, 'Could not remove the relation');
    }
  };

  const groups = $derived(
    RELATIVE_GROUPS.map((group) => ({
      title: group.title,
      relatives: data.relatives.filter((relative) => group.match(relative.key)),
    })).filter((group) => group.relatives.length > 0),
  );

  const browseLinks = $derived(
    BROWSE_KEYS.map(({ title, keys }) => ({
      title: `Photos of ${person.name ? `${person.name.split(' ', 1)[0]}’s` : 'their'} ${title}`,
      ids: data.relatives.filter((relative) => keys.includes(relative.key)).map((relative) => relative.personId),
    })).filter((link) => link.ids.length > 0),
  );
</script>

<UserPageLayout title={data.meta.title}>
  <div class="mx-auto flex max-w-2xl flex-col gap-8 px-4 pt-6 pb-16">
    <!-- the person, left-aligned (owner 2026-11-30): face, then name, how they're related to you and dates, then
         what you can do: the tree, Edit, and everything else under More -->
    <header class="flex flex-col items-start gap-1">
      <div class="mb-3 flex items-center gap-5">
        <FamilyFace
          id={person.id}
          name={person.name}
          hasPhotos={person.faceCount > 0}
          version={person.updatedAt}
          class="size-28"
          textClass="text-4xl"
        />
        <div class="flex min-w-0 flex-col gap-0.5">
          <Heading size="large">{person.name || 'Unnamed person'}</Heading>
          {#if isMe}
            <Text color="muted">This is you</Text>
          {:else if person.relationToMe && person.relationToMe.key !== 'self'}
            <Text color="muted">Your {person.relationToMe.label}</Text>
          {/if}
          {#if person.birthDate}<Text size="small" color="muted">Born {formatDate(person.birthDate)}</Text>{/if}
          {#if person.deathDate}<Text size="small" color="muted">Died {formatDate(person.deathDate)}</Text>{/if}
        </div>
      </div>

      {#if !editing}
        <div class="flex items-center gap-2">
          <Button href={Route.familyTree({ focus: person.id })} shape="round" leadingIcon={mdiFamilyTree}>
            Family Tree
          </Button>
          {#if familyState.canContribute}
            <Button variant="outline" shape="round" onclick={startEditing}>Edit</Button>
          {/if}
          {#if moreItems.length > 0}
            <ContextMenuButton
              translations={{ open_menu: 'More' }}
              aria-label="More"
              variant="outline"
              shape="round"
              color="primary"
              items={moreItems}
            />
          {/if}
        </div>
      {/if}
    </header>

    {#if familyState.canContribute && duplicates.length > 0}
      <Alert
        color="warning"
        title={`There ${duplicates.length === 1 ? 'is another' : `are ${duplicates.length} others`} named ${person.name}.`}
      >
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <Text size="small" class="me-2">If they're the same person, merge them so everyone sees one.</Text>
          {#each duplicates as duplicate (duplicate.id)}
            <Button size="small" shape="round" loading={merging} onclick={() => merge(duplicate.id)}>
              Merge {duplicate.faceCount > 0 ? `(${duplicate.faceCount} photos)` : ''}
            </Button>
          {/each}
        </div>
      </Alert>
    {/if}

    {#if person.faceCount > 0 && !editing}
      <section class="flex flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <Heading size="small">Photos</Heading>
          <Button href={Route.viewPerson(person)} size="small" variant="ghost" shape="round">See All</Button>
        </div>
        {#if choosingPicture}
          <div class="flex items-center justify-between gap-3 rounded-xl bg-gray-100 px-4 py-2 dark:bg-gray-800">
            <Text size="small">
              Choose the photo to use as {isMe ? 'your' : person.name ? `${person.name}’s` : 'their'} picture.
            </Text>
            <Button size="small" variant="ghost" shape="round" onclick={() => (choosingPicture = false)}>Cancel</Button>
          </div>
        {/if}
        {#if strip.length === 0}
          <Text size="small" color="muted">Their photos couldn't be loaded. Try See All.</Text>
        {:else}
          <!-- one row that scrolls sideways, on a phone and on a computer -->
          <ul class="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
            {#each strip as asset (asset.id)}
              <li class="shrink-0">
                {#if choosingPicture}
                  <button
                    type="button"
                    class="block size-32 overflow-hidden rounded-xl bg-gray-100 ring-primary hover:ring-2 focus-visible:ring-2 dark:bg-gray-800"
                    aria-label="Use this photo as their picture"
                    disabled={settingPicture !== null}
                    onclick={() => setPicture(asset.id)}
                  >
                    <img
                      src={getAssetMediaUrl({
                        id: asset.id,
                        size: AssetMediaSize.Thumbnail,
                        cacheKey: asset.thumbhash,
                      })}
                      alt=""
                      class="size-full object-cover {settingPicture === asset.id ? 'opacity-50' : ''}"
                      loading="lazy"
                    />
                  </button>
                {:else}
                  <a
                    href={Route.viewAsset(asset)}
                    class="block size-32 overflow-hidden rounded-xl bg-gray-100 dark:bg-gray-800"
                    aria-label="Open photo"
                  >
                    <img
                      src={getAssetMediaUrl({
                        id: asset.id,
                        size: AssetMediaSize.Thumbnail,
                        cacheKey: asset.thumbhash,
                      })}
                      alt=""
                      class="size-full object-cover"
                      loading="lazy"
                    />
                  </a>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/if}

    {#if editing}
      <form onsubmit={save} class="flex flex-col gap-4 rounded-xl border p-4 dark:border-gray-700">
        <Field label="Name"><Input bind:value={name} /></Field>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <PartialDateInput label="Born" bind:value={birthDate} />
          <PartialDateInput label="Died" bind:value={deathDate} />
          <Field label="Gender" description="Only used for words like grandmother">
            <Select
              bind:value={gender}
              options={[
                { value: '', label: 'Not set' },
                { value: FamilyGender.Female, label: 'Female' },
                { value: FamilyGender.Male, label: 'Male' },
              ]}
            />
          </Field>
        </div>
        <Field
          label="About them"
          description="Their story: where they lived, what they did. Leave a blank line to start a new paragraph."
        >
          <Textarea bind:value={bio} rows={8} />
        </Field>
        <div class="flex gap-2">
          <Button type="submit" shape="round" loading={saving}>Save</Button>
          <Button variant="ghost" shape="round" onclick={() => (editing = false)}>Cancel</Button>
        </div>
      </form>
    {:else if person.bio}
      <section class="prose dark:prose-invert max-w-none [&_a]:underline [&_p]:mb-3">
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- renderBio escapes everything and only emits p, br, strong, em and http(s) links -->
        {@html renderBio(person.bio)}
      </section>
    {/if}

    <section>
      <Heading size="small" class="mb-4">Family</Heading>
      {#if groups.length === 0}
        <Text color="muted" class="mb-3">No relatives recorded yet.</Text>
      {/if}
      {#if groups.length > 0}
        <!-- each kind of relative as a card of rows, as a grouped list on a phone -->
        <div class="flex flex-col gap-5">
          {#each groups as group (group.title)}
            <div>
              <p class="mb-1.5 px-4 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                {group.title}
              </p>
              <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
                {#each group.relatives as relative, index (relative.personId)}
                  {const them = $derived(byId.get(relative.personId))}
                  <li>
                    <a
                      href={Route.familyPerson({ id: relative.personId })}
                      class="flex min-h-14 items-center gap-3 ps-4 transition-colors hover:bg-gray-200 dark:hover:bg-gray-700"
                    >
                      <FamilyFace
                        id={relative.personId}
                        name={relative.name}
                        hasPhotos={(them?.faceCount ?? 0) > 0}
                        version={them?.updatedAt}
                        class="size-10"
                        textClass="text-base"
                      />
                      <span
                        class="flex min-h-14 min-w-0 flex-1 items-center gap-3 pe-3 {index > 0
                          ? 'border-t border-gray-200 dark:border-gray-700'
                          : ''}"
                      >
                        <span class="flex min-w-0 flex-1 flex-col py-2">
                          <Text class="truncate">{relative.name || 'Unnamed'}</Text>
                          <Text size="small" color="muted" class="first-letter:uppercase">{relative.label}</Text>
                        </span>
                        <Icon icon={mdiChevronRight} size="1.25em" class="shrink-0 text-gray-400" />
                      </span>
                    </a>
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </div>
      {/if}
      {#if familyState.canContribute}
        <div class="mt-4">
          <Button
            variant="outline"
            shape="round"
            onclick={() => ((addingRelative = !addingRelative), (quickAdd = null))}
          >
            {addingRelative ? 'Done' : 'Add a relative'}
          </Button>
        </div>
        {#if addingRelative}
          <div class="mt-4 flex flex-col gap-4 rounded-xl border p-4 dark:border-gray-700">
            <div class="flex flex-wrap gap-2">
              {#each quickButtons as button (button.kind)}
                <Button size="small" variant="outline" shape="round" onclick={() => (quickAdd = button.kind)}>
                  + {button.label}
                </Button>
              {/each}
            </div>
            {#if quickAdd}
              <AddRelative
                {person}
                people={data.people}
                relations={data.relations}
                kind={quickAdd}
                onCancel={() => (quickAdd = null)}
                onDone={async () => {
                  quickAdd = null;
                  await invalidateAll();
                }}
              />
            {/if}
            <form onsubmit={addRelation} class="flex flex-col gap-3 border-t pt-4 dark:border-gray-700">
              <Text fontWeight="semi-bold">Another kind of relation</Text>
              <Text size="small" color="muted">Godparents, friends, step and adopted family, or anything else.</Text>
              {#if others.length === 0}
                <Alert color="secondary" title="Name some more people first." />
              {:else}
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="Who">
                    <Select bind:value={otherId} options={[{ value: '', label: 'Choose a person' }, ...others]} />
                  </Field>
                  <Field label={`is ${person.name || 'their'}'s`}>
                    <Select bind:value={choice} options={choices} onChange={() => (qualifier = '')} />
                  </Field>
                  {#if qualifiers[choice]}
                    <Field label="Kind">
                      <Select bind:value={qualifier} options={qualifiers[choice] ?? []} />
                    </Field>
                  {:else if choice === 'custom'}
                    <Field label="Relation"><Input bind:value={customLabel} placeholder="e.g. best man" /></Field>
                  {/if}
                </div>
                <div>
                  <Button type="submit" size="small" shape="round" loading={addingRelation} disabled={!otherId}>
                    Add relation
                  </Button>
                </div>
              {/if}
            </form>
          </div>
        {/if}
      {/if}
    </section>

    {#if browseLinks.length > 0}
      <section>
        <p class="mb-1.5 px-4 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">Browse</p>
        <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
          {#each browseLinks as link, index (link.title)}
            <li>
              <a
                href={Route.familyBrowse({ people: link.ids.join(','), mode: 'any', title: link.title })}
                class="flex min-h-13 items-center gap-3 px-4 transition-colors hover:bg-gray-200 dark:hover:bg-gray-700 {index >
                0
                  ? 'border-t border-gray-200 dark:border-gray-700'
                  : ''}"
              >
                <span class="flex-1 py-2"><Text>{link.title}</Text></span>
                <Icon icon={mdiChevronRight} size="1.25em" class="shrink-0 text-gray-400" />
              </a>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <!-- the less common jobs, folded away until wanted -->
    {#if ownRelations.length > 0}
      <details class="rounded-2xl bg-gray-100 px-4 py-3.5 dark:bg-gray-800">
        <summary class="cursor-pointer">Recorded relations ({ownRelations.length})</summary>
        <Text size="small" color="muted" class="mt-2">
          What has been recorded on {person.name || 'this person'}. The rest of their family is worked out from these.
        </Text>
        <ul class="mt-3 flex flex-col gap-2">
          {#each ownRelations as relation (relation.id)}
            <li class="flex min-h-9 items-center gap-3">
              <Text size="small" class="flex-1">{describe(relation)}</Text>
              {#if familyState.canContribute}
                <Button size="tiny" variant="ghost" color="danger" onclick={() => removeRelation(relation)}
                  >Remove</Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      </details>
    {/if}

    {#if familyState.canContribute && others.length > 0}
      <details bind:this={mergeDetails} class="rounded-2xl bg-gray-100 px-4 py-3.5 dark:bg-gray-800">
        <summary class="cursor-pointer">Same person as someone else?</summary>
        <Text size="small" color="muted" class="mt-2">
          Merge a duplicate into {person.name || 'this person'}: their photos and relations move here, for everyone.
        </Text>
        <div class="mt-3 flex flex-wrap items-end gap-2">
          <div class="min-w-60 flex-1">
            <Select bind:value={mergeId} options={[{ value: '', label: 'Choose the duplicate' }, ...others]} />
          </div>
          <Button size="small" shape="round" loading={merging} disabled={!mergeId} onclick={() => merge(mergeId)}>
            Merge
          </Button>
        </div>
      </details>
    {/if}
  </div>
</UserPageLayout>
