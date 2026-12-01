<script lang="ts">
  // family fork: the family's name and the website wordmark, members, invite links and invite requests
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import type { FamilyInviteRequestWithPersonDto, FamilyInviteWithPersonDto } from '#lib/family/app-login.ts';
  import { DEFAULT_WORDMARK, branding } from '#lib/family/branding.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { me } from '#lib/family/me.svelte.ts';
  import PersonPicker from '#lib/family/tree/PersonPicker.svelte';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { copyToClipboard } from '#lib/utils.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import {
    FamilyInviteRequestStatus,
    FamilyInviteStatus,
    FamilyPersonKind,
    FamilyRole,
    approveFamilyInviteRequest,
    createFamilyInvite,
    createFamilyInviteRequest,
    declineFamilyInviteRequest,
    getFamilyInviteRequests,
    getFamilyInvites,
    getFamilyPeople,
    getMyFamily,
    removeFamilyMember,
    revokeFamilyInvite,
    updateFamily,
    updateFamilyMember,
    updateFamilyPerson,
    type FamilyInviteRequestResponseDto,
    type FamilyInviteResponseDto,
    type FamilyMemberResponseDto,
    type FamilyPersonResponseDto,
    type FamilyResponseDto,
  } from '@immich/sdk';
  import {
    Alert,
    Badge,
    Button,
    Field,
    Heading,
    Input,
    Modal,
    ModalBody,
    Select,
    Stack,
    Text,
    Textarea,
  } from '@immich/ui';
  import { onMount } from 'svelte';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  let family = $state<FamilyResponseDto | null>(data.family);
  let invites = $state<FamilyInviteWithPersonDto[]>([]);
  let requests = $state<FamilyInviteRequestWithPersonDto[]>([]);
  let newLink = $state<string | null>(null);

  // new link form
  let linkRole = $state<FamilyRole>(FamilyRole.Member);
  let linkUses = $state<'one' | 'many'>('one');
  let linkDays = $state('7');
  let linkLabel = $state('');
  let creating = $state(false);

  // name and wordmark
  let familyName = $state(data.family?.name ?? '');
  let wordmark = $state(data.family?.wordmark ?? '');
  let savingBrand = $state(false);

  const saveBrand = async (event: Event) => {
    event.preventDefault();
    savingBrand = true;
    try {
      family = await updateFamily({
        familyUpdateDto: { name: familyName.trim() || undefined, wordmark: wordmark.trim() || null },
      });
      branding.set(family.wordmark);
    } catch (error) {
      handleError(error, 'Could not save');
    } finally {
      savingBrand = false;
    }
  };

  // request form
  let requestName = $state('');
  let requestNote = $state('');
  let requesting = $state(false);

  const isAdmin = $derived(family?.role === FamilyRole.Admin);
  const canRequest = $derived(family?.role === FamilyRole.Member);

  const roleOptions = [
    { value: FamilyRole.Member, label: 'Member: adds photos, names people' },
    { value: FamilyRole.Viewer, label: 'Viewer: looks and downloads' },
    { value: FamilyRole.Admin, label: 'Admin: also manages members and invites' },
  ];
  const roleLabel: Record<FamilyRole, string> = {
    [FamilyRole.Admin]: 'Admin',
    [FamilyRole.Member]: 'Member',
    [FamilyRole.Viewer]: 'Viewer',
  };
  const statusLabel: Record<FamilyInviteStatus, string> = {
    [FamilyInviteStatus.Active]: 'Active',
    [FamilyInviteStatus.UsedUp]: 'Used',
    [FamilyInviteStatus.Expired]: 'Expired',
    [FamilyInviteStatus.Revoked]: 'Turned off',
  };
  const requestLabel: Record<FamilyInviteRequestStatus, string> = {
    [FamilyInviteRequestStatus.Pending]: 'Waiting for an admin',
    [FamilyInviteRequestStatus.Approved]: 'Approved',
    [FamilyInviteRequestStatus.Declined]: 'Declined',
  };

  const toUrl = (path: string) => new URL(path, location.origin).href;
  const formatDate = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' });

  const share = async (path: string) => {
    const url = toUrl(path);
    if (navigator.share) {
      try {
        await navigator.share({ title: `Join ${family?.name ?? 'our family'} photos`, url });
        return;
      } catch {
        // cancelled, or not allowed: fall back to copying
      }
    }
    await copyToClipboard(url);
  };

  const refresh = async () => {
    try {
      family = await getMyFamily();
      requests = await getFamilyInviteRequests();
      invites = family.role === FamilyRole.Admin ? await getFamilyInvites() : [];
    } catch (error) {
      handleError(error, 'Could not load the family');
    }
  };

  onMount(async () => {
    if (family) {
      await Promise.all([refresh(), loadPeople()]);
    }
  });

  const onCreateLink = async (event: Event) => {
    event.preventDefault();
    creating = true;
    try {
      const invite = await createFamilyInvite({
        familyInviteCreateDto: {
          role: linkRole,
          maxUses: linkUses === 'one' ? 1 : null,
          expiresInDays: Number(linkDays),
          label: linkLabel.trim() || undefined,
        },
      });
      newLink = invite.path ? toUrl(invite.path) : null;
      linkLabel = '';
      await refresh();
    } catch (error) {
      handleError(error, 'Could not create the link');
    } finally {
      creating = false;
    }
  };

  const onRevoke = async (invite: FamilyInviteResponseDto) => {
    try {
      await revokeFamilyInvite({ id: invite.id });
      await refresh();
    } catch (error) {
      handleError(error, 'Could not turn off the link');
    }
  };

  // Who each member is in the tree. An admin can say so for anyone (a viewer can't mark themselves, and some
  // relatives never will): owner 2026-12-01.
  let people = $state<FamilyPersonResponseDto[]>([]);
  let peopleLoaded = $state(false);
  let linking = $state<FamilyMemberResponseDto | null>(null);
  let savingLink = $state(false);
  const personFor = $derived(
    new Map(people.filter((person) => person.linkedUserId).map((person) => [person.linkedUserId as string, person])),
  );
  // nobody who is already someone else's account, and no pets
  const choosable = $derived(
    people.filter(
      (person) =>
        person.name &&
        person.kind !== FamilyPersonKind.Pet &&
        (!person.linkedUserId || person.linkedUserId === linking?.userId),
    ),
  );
  const loadPeople = async () => {
    try {
      people = await getFamilyPeople();
      peopleLoaded = true;
    } catch {
      // the list still works without it
    }
  };
  const setLink = async (member: FamilyMemberResponseDto, personId: string | null) => {
    const current = personFor.get(member.userId);
    if (current?.id === personId) {
      linking = null;
      return;
    }
    savingLink = true;
    try {
      // an account is one person at a time: let go of the old one first
      if (current) {
        await updateFamilyPerson({ id: current.id, familyPersonUpdateDto: { linkedUserId: null } });
      }
      if (personId) {
        await updateFamilyPerson({ id: personId, familyPersonUpdateDto: { linkedUserId: member.userId } });
      }
      linking = null;
      await Promise.all([loadPeople(), member.userId === authManager.user.id ? me.refresh() : Promise.resolve()]);
    } catch (error) {
      handleError(error, 'Could not save');
      await loadPeople();
    } finally {
      savingLink = false;
    }
  };

  const onRoleChange = async (userId: string, role: FamilyRole) => {
    try {
      await updateFamilyMember({ id: userId, familyMemberUpdateDto: { role } });
      // the caller's own role may have changed: edit controls elsewhere follow it
      await Promise.all([refresh(), familyState.refresh()]);
    } catch (error) {
      handleError(error, 'Could not change the role');
      await Promise.all([refresh(), familyState.refresh()]);
    }
  };

  const onRemove = async (userId: string, name: string) => {
    if (!confirm(`Remove ${name} from the family? They will stop seeing the family's photos.`)) {
      return;
    }
    try {
      await removeFamilyMember({ id: userId });
      await Promise.all([refresh(), familyState.refresh()]);
    } catch (error) {
      handleError(error, 'Could not remove the member');
    }
  };

  const onRequest = async (event: Event) => {
    event.preventDefault();
    if (!requestName.trim()) {
      return;
    }
    requesting = true;
    try {
      await createFamilyInviteRequest({
        familyInviteRequestCreateDto: { name: requestName.trim(), note: requestNote.trim() || undefined },
      });
      requestName = '';
      requestNote = '';
      await refresh();
    } catch (error) {
      handleError(error, 'Could not send the request');
    } finally {
      requesting = false;
    }
  };

  const onApprove = async (request: FamilyInviteRequestResponseDto) => {
    try {
      await approveFamilyInviteRequest({
        id: request.id,
        familyInviteRequestApproveDto: { role: FamilyRole.Member, maxUses: 1, expiresInDays: 14 },
      });
      await refresh();
    } catch (error) {
      handleError(error, 'Could not approve the request');
    }
  };

  const onDecline = async (request: FamilyInviteRequestResponseDto) => {
    try {
      await declineFamilyInviteRequest({ id: request.id });
      await refresh();
    } catch (error) {
      handleError(error, 'Could not decline the request');
    }
  };
</script>

<UserPageLayout title={data.meta.title}>
  <div class="mx-auto flex max-w-2xl flex-col gap-8 px-4 pt-6 pb-16">
    {#if !family}
      <Alert color="secondary" title="You're not in a family library yet." />
    {:else}
      <!-- who is in the family: first, for everyone. Each person is a row; an admin's controls sit under the name
           on a phone and beside it on a computer -->
      <section>
        <Heading size="small" class="mb-3">Members</Heading>
        <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
          {#each family.members as member, index (member.userId)}
            {const them = $derived(personFor.get(member.userId))}
            <li
              class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3 {index > 0
                ? 'border-t border-gray-200 dark:border-gray-700'
                : ''}"
            >
              <!-- who they are in the tree: their face there is their picture (owner 2026-12-01) -->
              <div class="flex min-w-0 flex-1 items-center gap-3">
                <FamilyFace
                  id={them?.id ?? ''}
                  name={them?.name || member.name}
                  hasPhotos={(them?.faceCount ?? 0) > 0}
                  version={them?.updatedAt}
                  class="size-10"
                  textClass="text-base"
                />
                <div class="min-w-0 flex-1">
                  <Text class="truncate">{member.name}{member.userId === authManager.user.id ? ' (you)' : ''}</Text>
                  <Text size="small" color="muted" class="truncate">{member.email}</Text>
                  {#if peopleLoaded}
                    {#if isAdmin}
                      <button
                        type="button"
                        class="text-start text-sm font-medium text-primary hover:underline"
                        onclick={() => (linking = member)}
                      >
                        {them ? `${them.name || 'Unnamed'} in the tree` : 'Choose Who They Are'}
                      </button>
                    {:else if them}
                      <Text size="small" color="muted" class="truncate">{them.name || 'Unnamed'} in the tree</Text>
                    {/if}
                  {/if}
                </div>
              </div>
              {#if isAdmin && member.userId !== authManager.user.id}
                <div class="flex items-center gap-2">
                  <div class="w-40">
                    <Select
                      value={member.role}
                      options={roleOptions.map(({ value }) => ({ value, label: roleLabel[value] }))}
                      onChange={(value) => onRoleChange(member.userId, value as FamilyRole)}
                    />
                  </div>
                  <Button
                    size="small"
                    color="danger"
                    variant="ghost"
                    onclick={() => onRemove(member.userId, member.name)}
                  >
                    Remove
                  </Button>
                </div>
              {:else}
                <Text size="small" color="muted">{roleLabel[member.role]}</Text>
              {/if}
            </li>
          {/each}
        </ul>
      </section>

      {#if isAdmin}
        <section>
          <Heading size="small" class="mb-2">Invite someone</Heading>
          <Text size="small" color="muted" class="mb-4">
            Make a link and send it any way you like: WhatsApp, a text message or email. Whoever opens it sets up their
            own account and joins the family library.
          </Text>
          <form onsubmit={onCreateLink} class="flex flex-col gap-4">
            <Field label="Role">
              <Select bind:value={linkRole} options={roleOptions} />
            </Field>
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Can be used">
                <Select
                  bind:value={linkUses}
                  options={[
                    { value: 'one', label: 'Once (one person)' },
                    { value: 'many', label: 'By anyone, until it expires' },
                  ]}
                />
              </Field>
              <Field label="Expires after">
                <Select
                  bind:value={linkDays}
                  options={[
                    { value: '1', label: '1 day' },
                    { value: '7', label: '1 week' },
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                  ]}
                />
              </Field>
            </div>
            <Field label="Note (only admins see it)" description="For example who the link is for.">
              <Input bind:value={linkLabel} />
            </Field>
            <div>
              <Button type="submit" shape="round" loading={creating}>Make a link</Button>
            </div>
          </form>

          {#if newLink}
            <div class="mt-4 flex flex-col gap-2 rounded-lg border p-4 dark:border-gray-700">
              <Text fontWeight="semi-bold">Your new link (copy it now; it's only shown once)</Text>
              <code class="break-all">{newLink}</code>
              <div class="flex gap-2">
                <Button size="small" onclick={() => copyToClipboard(newLink)}>Copy</Button>
                <Button size="small" variant="outline" onclick={() => newLink && share(new URL(newLink).pathname)}>
                  Share
                </Button>
              </div>
            </div>
          {/if}
        </section>
      {/if}

      {#if canRequest}
        <section>
          <Heading size="small" class="mb-2">Ask for an invite</Heading>
          <Text size="small" color="muted" class="mb-4">
            Want to add someone? Ask an admin. Once they approve, you'll get a link here to send on.
          </Text>
          <form onsubmit={onRequest} class="flex flex-col gap-4">
            <Field label="Who should be invited?" required="indicator">
              <Input bind:value={requestName} placeholder="Their name" />
            </Field>
            <Field label="Note for the admin">
              <Textarea bind:value={requestNote} />
            </Field>
            <div>
              <Button type="submit" shape="round" loading={requesting} disabled={!requestName.trim()}
                >Send request</Button
              >
            </div>
          </form>
        </section>
      {/if}

      {#if requests.length > 0}
        <section>
          <Heading size="small" class="mb-4">{isAdmin ? 'Invite requests' : 'Your requests'}</Heading>
          <ul class="flex flex-col gap-2">
            {#each requests as request (request.id)}
              <li class="flex flex-col gap-2 rounded-lg border p-3 dark:border-gray-700">
                <div class="flex flex-wrap items-center gap-3">
                  <div class="min-w-0 flex-1">
                    <Text fontWeight="semi-bold">{request.name}</Text>
                    {#if request.personName}
                      <Text size="small" color="muted">Will be linked to {request.personName} in the family</Text>
                    {/if}
                    <Text size="small" color="muted">
                      {isAdmin ? `Asked by ${request.requestedByName} · ` : ''}{formatDate(request.createdAt)}
                    </Text>
                    {#if request.note}
                      <Text size="small">{request.note}</Text>
                    {/if}
                  </div>
                  <Badge color={request.status === FamilyInviteRequestStatus.Approved ? 'success' : 'secondary'}>
                    {requestLabel[request.status]}
                  </Badge>
                  {#if isAdmin && request.status === FamilyInviteRequestStatus.Pending}
                    <Button size="small" onclick={() => onApprove(request)}>Approve</Button>
                    <Button size="small" variant="ghost" color="danger" onclick={() => onDecline(request)}
                      >Decline</Button
                    >
                  {/if}
                </div>
                {#if request.path}
                  <Stack gap={1}>
                    <code class="text-sm break-all">{toUrl(request.path)}</code>
                    <div class="flex gap-2">
                      <Button size="small" onclick={() => request.path && copyToClipboard(toUrl(request.path))}
                        >Copy</Button
                      >
                      <Button size="small" variant="outline" onclick={() => request.path && share(request.path)}>
                        Share
                      </Button>
                    </div>
                  </Stack>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if isAdmin}
        <details class="rounded-2xl bg-gray-100 px-4 py-3.5 dark:bg-gray-800">
          <summary class="cursor-pointer">Invite links ({invites.length})</summary>
          <div class="mt-3">
            {#if invites.length === 0}
              <Text color="muted">No links yet.</Text>
            {:else}
              <ul class="flex flex-col gap-2">
                {#each invites as invite (invite.id)}
                  <li class="flex flex-wrap items-center gap-3 rounded-lg border p-3 dark:border-gray-700">
                    <div class="min-w-0 flex-1">
                      <Text fontWeight="semi-bold">{invite.label || roleLabel[invite.role] + ' link'}</Text>
                      {#if invite.personName}
                        <Text size="small" color="muted">Will be linked to {invite.personName} in the family</Text>
                      {/if}
                      <Text size="small" color="muted">
                        {roleLabel[invite.role]} · used {invite.uses}{invite.maxUses === null
                          ? ''
                          : ` of ${invite.maxUses}`}
                        · expires {formatDate(invite.expiresAt)}
                      </Text>
                      {#if invite.usedBy.length > 0}
                        <Text size="small" color="muted"
                          >Joined: {invite.usedBy.map(({ name }) => name).join(', ')}</Text
                        >
                      {/if}
                    </div>
                    <Badge color={invite.status === FamilyInviteStatus.Active ? 'success' : 'secondary'}>
                      {statusLabel[invite.status]}
                    </Badge>
                    {#if invite.status === FamilyInviteStatus.Active}
                      <Button size="small" color="danger" variant="ghost" onclick={() => onRevoke(invite)}
                        >Turn off</Button
                      >
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        </details>
      {/if}

      {#if isAdmin}
        <details class="rounded-2xl bg-gray-100 px-4 py-3.5 dark:bg-gray-800">
          <summary class="cursor-pointer">The family's name</summary>
          <form onsubmit={saveBrand} class="mt-3 flex flex-col gap-4">
            <Field label="Family name" description="Shown on invite links and the join page.">
              <Input bind:value={familyName} />
            </Field>
            <Field
              label="Name at the top of the web app"
              description={`Shown in the top corner of every page and on the sign-in page. Leave empty for "${DEFAULT_WORDMARK}".`}
            >
              <Input bind:value={wordmark} placeholder={DEFAULT_WORDMARK} maxlength={40} />
            </Field>
            <div><Button type="submit" shape="round" loading={savingBrand}>Save</Button></div>
          </form>
        </details>
      {/if}
    {/if}
  </div>
</UserPageLayout>

{#if linking}
  {const member = linking}
  {const current = personFor.get(member.userId)}
  <Modal title={`Who is ${member.name}?`} size="small" onClose={() => (linking = null)}>
    <ModalBody>
      <div class="flex flex-col gap-4">
        <Text color="muted">
          Choose {member.name} in the family tree. Their face there becomes their picture, and the tree and People show everyone
          as their relatives.
        </Text>
        {#if current}
          <div class="flex items-center gap-3 rounded-2xl bg-gray-100 px-4 py-3 dark:bg-gray-800">
            <FamilyFace
              id={current.id}
              name={current.name}
              hasPhotos={current.faceCount > 0}
              version={current.updatedAt}
              class="size-10"
              textClass="text-base"
            />
            <Text class="min-w-0 flex-1 truncate">{current.name || 'Unnamed'}</Text>
            <Button
              size="small"
              variant="ghost"
              color="danger"
              loading={savingLink}
              onclick={() => setLink(member, null)}>Not Them</Button
            >
          </div>
        {/if}
        <PersonPicker
          people={choosable}
          exclude={current ? [current.id] : []}
          placeholder="Type a name"
          allowNew={false}
          onPick={(person) => void setLink(member, person.id)}
        />
      </div>
    </ModalBody>
  </Modal>
{/if}
