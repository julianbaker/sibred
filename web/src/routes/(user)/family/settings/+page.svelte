<script lang="ts">
  // family fork: the family's name and the website wordmark, members, invite links and invite requests
  import UserPageLayout from '#lib/components/layouts/UserPageLayout.svelte';
  import AddAccountModal from '#lib/family/AddAccountModal.svelte';
  import FamilyFace from '#lib/family/FamilyFace.svelte';
  import MemberEditModal from '#lib/family/MemberEditModal.svelte';
  import SetServerAddressButton from '#lib/family/SetServerAddressButton.svelte';
  import type { FamilyInviteRequestWithPersonDto, FamilyInviteWithPersonDto } from '#lib/family/app-login.ts';
  import { DEFAULT_WORDMARK, branding } from '#lib/family/branding.svelte.ts';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { me } from '#lib/family/me.svelte.ts';
  import {
    canRemoveMember,
    deleteAccountPrompt,
    removeMemberPrompt,
    removedMemberActions,
  } from '#lib/family/member-removal.ts';
  import { createServerAddress } from '#lib/family/server-address.svelte.ts';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { handleResetPasswordUserAdmin, handleResetPinCodeUserAdmin } from '#lib/services/user-admin.service.ts';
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
    deleteFamilyMemberAccount,
    getFamilyInviteRequests,
    getFamilyInvites,
    getFamilyPeople,
    getMyFamily,
    getServerConfig,
    removeFamilyMember,
    restoreFamilyMember,
    revokeFamilyInvite,
    updateFamily,
    updateFamilyMember,
    updateFamilyPerson,
    type FamilyInviteRequestResponseDto,
    type FamilyInviteResponseDto,
    type FamilyMemberResponseDto,
    type FamilyPersonResponseDto,
    type FamilyRemovedMemberResponseDto,
    type FamilyResponseDto,
  } from '@immich/sdk';
  import {
    Alert,
    Badge,
    Button,
    ContextMenuButton,
    Field,
    Heading,
    Icon,
    Input,
    Modal,
    ModalBody,
    Select,
    Stack,
    Text,
    Textarea,
    modalManager,
    type ActionItem,
  } from '@immich/ui';
  import {
    mdiAccountPlusOutline,
    mdiCheck,
    mdiLockReset,
    mdiLockSmart,
    mdiPencilOutline,
    mdiTrashCanOutline,
  } from '@mdi/js';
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

  // invite links need the admin's External Domain
  const serverAddress = createServerAddress();

  const isAdmin = $derived(family?.role === FamilyRole.Admin);
  const canRequest = $derived(family?.role === FamilyRole.Member);

  const roleOptions = [
    { value: FamilyRole.Member, label: 'Member (can add and edit)' },
    { value: FamilyRole.Viewer, label: 'Viewer (can view and comment)' },
    { value: FamilyRole.Admin, label: 'Admin (manages members and the server)' },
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
    [FamilyInviteStatus.Revoked]: 'Revoked',
  };
  const requestLabel: Record<FamilyInviteRequestStatus, string> = {
    [FamilyInviteRequestStatus.Pending]: 'Pending',
    [FamilyInviteRequestStatus.Approved]: 'Approved',
    [FamilyInviteRequestStatus.Declined]: 'Declined',
  };

  const formatDate = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' });

  const share = async (url: string) => {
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
      newLink = invite.url ?? null;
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
      handleError(error, 'Could not revoke the link');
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
  let linkSearch = $state('');
  const linkChoices = $derived(
    [...choosable]
      .filter((person) => person.name.toLowerCase().includes(linkSearch.trim().toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  $effect(() => {
    if (!linking) {
      linkSearch = '';
    }
  });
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
      // the caller's own role may have changed, and with it Administration (an Admin is the server admin): edit
      // controls elsewhere follow it
      await Promise.all([refresh(), familyState.refresh(), authManager.refresh()]);
    } catch (error) {
      handleError(error, 'Could not change the role');
      await Promise.all([refresh(), familyState.refresh()]);
    }
  };

  // a remove, restore or delete is running: the buttons of the member lists wait for it
  let changingMembers = $state(false);

  // Members is the one place accounts are managed (P174): each person's menu holds what Administration > Users had
  const memberActions = (member: FamilyMemberResponseDto): ActionItem[] => {
    const self = member.userId === authManager.user.id;
    const account = { id: member.userId, name: member.name };
    const items: ActionItem[] = [
      { title: 'Edit', icon: mdiPencilOutline, onAction: () => void onEdit(member.userId) },
      {
        title: 'Reset Password',
        icon: mdiLockReset,
        $if: () => !self,
        onAction: () => void handleResetPasswordUserAdmin(account),
      },
      { title: 'Reset PIN', icon: mdiLockSmart, onAction: () => void handleResetPinCodeUserAdmin(account) },
      {
        title: 'Remove',
        icon: mdiTrashCanOutline,
        color: 'danger',
        $if: () => canRemoveMember(member, authManager.user.id),
        onAction: () => void onRemove(member.userId, member.name),
      },
    ];
    return items.filter((item) => item.$if?.() ?? true);
  };

  const onEdit = async (userId: string) => {
    if (await modalManager.show(MemberEditModal, { userId })) {
      await Promise.all([refresh(), userId === authManager.user.id ? authManager.refresh() : undefined]);
    }
  };

  const onAddAccount = async () => {
    if (await modalManager.show(AddAccountModal, {})) {
      await Promise.all([refresh(), loadPeople()]);
    }
  };

  const onRemove = async (userId: string, name: string) => {
    const confirmed = await modalManager.showDialog({
      title: `Remove ${name}?`,
      prompt: removeMemberPrompt(name),
      confirmText: 'Remove',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    changingMembers = true;
    try {
      await removeFamilyMember({ id: userId });
    } catch (error) {
      handleError(error, 'Could not remove the member');
    } finally {
      // the lists are read again either way: another admin may have changed them
      await Promise.all([refresh(), familyState.refresh()]);
      changingMembers = false;
    }
  };

  const onRestore = async (userId: string) => {
    changingMembers = true;
    try {
      await restoreFamilyMember({ id: userId });
    } catch (error) {
      handleError(error, 'Could not restore the member');
    } finally {
      await Promise.all([refresh(), familyState.refresh()]);
      changingMembers = false;
    }
  };

  const onDeleteAccount = async (removed: FamilyRemovedMemberResponseDto) => {
    // the delay is in the public server config; without it the text just doesn't give a number
    const delay = await getServerConfig()
      .then((config) => config.userDeleteDelay)
      .catch(() => undefined);
    const confirmed = await modalManager.showDialog({
      title: `Delete ${removed.name}'s Account?`,
      prompt: deleteAccountPrompt(removed.name, delay),
      confirmText: 'Delete Account',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    changingMembers = true;
    try {
      await deleteFamilyMemberAccount({ id: removed.userId });
    } catch (error) {
      handleError(error, 'Could not delete the account');
    } finally {
      await refresh();
      changingMembers = false;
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
        <div class="mb-3 flex items-center gap-3">
          <Heading size="small">Members</Heading>
          {#if isAdmin}
            <Button size="small" variant="ghost" leadingIcon={mdiAccountPlusOutline} onclick={onAddAccount}>
              Add Account
            </Button>
          {/if}
        </div>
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
                        {them ? them.name || 'Unnamed' : 'Identify'}
                      </button>
                    {:else if them}
                      <Text size="small" color="muted" class="truncate">{them.name || 'Unnamed'}</Text>
                    {/if}
                  {/if}
                </div>
              </div>
              {#if isAdmin}
                <div class="flex items-center gap-2">
                  {#if member.userId === authManager.user.id}
                    <Text size="small" color="muted">{roleLabel[member.role]}</Text>
                  {:else}
                    <div class="w-40">
                      <Select
                        value={member.role}
                        options={roleOptions.map(({ value }) => ({ value, label: roleLabel[value] }))}
                        onChange={(value) => onRoleChange(member.userId, value as FamilyRole)}
                      />
                    </div>
                  {/if}
                  <ContextMenuButton
                    translations={{ open_menu: 'More' }}
                    aria-label="More for {member.name}"
                    variant="ghost"
                    shape="round"
                    color="secondary"
                    disabled={changingMembers}
                    items={memberActions(member)}
                  />
                </div>
              {:else}
                <Text size="small" color="muted">{roleLabel[member.role]}</Text>
              {/if}
            </li>
          {/each}
        </ul>
      </section>

      {#if isAdmin && family.removedMembers.length > 0}
        <section>
          <Heading size="small" class="mb-3">Removed</Heading>
          <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
            {#each family.removedMembers as removed, index (removed.userId)}
              {const actions = $derived(removedMemberActions(removed, changingMembers))}
              <li
                class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-3 {index > 0
                  ? 'border-t border-gray-200 dark:border-gray-700'
                  : ''}"
              >
                <div class="min-w-0 flex-1">
                  <Text class="truncate">{removed.name}</Text>
                  <Text size="small" color="muted" class="truncate">{removed.email}</Text>
                  <Text size="small" color="muted">{roleLabel[removed.role]}</Text>
                </div>
                <div class="flex items-center gap-2">
                  {#if removed.pendingDeletion}
                    <Badge color="danger">Deletion Pending</Badge>
                  {/if}
                  {#if actions.showRestore}
                    <Button
                      size="small"
                      variant="ghost"
                      disabled={actions.disabled}
                      onclick={() => onRestore(removed.userId)}
                    >
                      Restore
                    </Button>
                  {/if}
                  {#if actions.showDeleteAccount}
                    <Button
                      size="small"
                      variant="ghost"
                      color="danger"
                      disabled={actions.disabled}
                      onclick={() => onDeleteAccount(removed)}
                    >
                      Delete Account
                    </Button>
                  {/if}
                </div>
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if serverAddress.inviteControlsDisabled && serverAddress.showInviteControls && (isAdmin || canRequest || requests.length > 0)}
        <div class="flex flex-wrap items-center gap-3">
          <Text size="small" color="muted">Invites need a server address.</Text>
          <SetServerAddressButton />
        </div>
      {/if}

      {#if isAdmin && serverAddress.showInviteControls}
        <section>
          <Heading size="small" class="mb-2">Invite Someone</Heading>
          <Text size="small" color="muted" class="mb-4">
            Send the link any way you like. Whoever opens it creates their own account.
          </Text>
          <form onsubmit={onCreateLink} class="flex flex-col gap-4">
            <Field label="Role" disabled={serverAddress.inviteControlsDisabled}>
              <Select bind:value={linkRole} options={roleOptions} />
            </Field>
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Uses" disabled={serverAddress.inviteControlsDisabled}>
                <Select
                  bind:value={linkUses}
                  options={[
                    { value: 'one', label: 'Once' },
                    { value: 'many', label: 'Unlimited' },
                  ]}
                />
              </Field>
              <Field label="Expires after" disabled={serverAddress.inviteControlsDisabled}>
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
            <Field
              label="Note"
              description="For example who the link is for."
              disabled={serverAddress.inviteControlsDisabled}
            >
              <Input bind:value={linkLabel} />
            </Field>
            <div class="flex flex-wrap items-center gap-2">
              <Button type="submit" shape="round" loading={creating} disabled={serverAddress.inviteControlsDisabled}
                >Create Link</Button
              >
            </div>
          </form>

          {#if newLink}
            <div class="mt-4 flex flex-col gap-2 rounded-lg border p-4 dark:border-gray-700">
              <Text fontWeight="semi-bold">Your new link (copy it now; it's only shown once)</Text>
              <code class="break-all">{newLink}</code>
              <div class="flex gap-2">
                <Button size="small" onclick={() => copyToClipboard(newLink)}>Copy</Button>
                <Button size="small" variant="outline" onclick={() => newLink && share(newLink)}>Share</Button>
              </div>
            </div>
          {/if}
        </section>
      {/if}

      {#if canRequest && serverAddress.showInviteControls}
        <section>
          <Heading size="small" class="mb-2">Request an Invite</Heading>
          <Text size="small" color="muted" class="mb-4">
            An admin approves the request, then you get a link to send.
          </Text>
          <form onsubmit={onRequest} class="flex flex-col gap-4">
            <Field label="Name" required="indicator" disabled={serverAddress.inviteControlsDisabled}>
              <Input bind:value={requestName} placeholder="Their name" />
            </Field>
            <Field label="Note" disabled={serverAddress.inviteControlsDisabled}>
              <Textarea bind:value={requestNote} disabled={serverAddress.inviteControlsDisabled} />
            </Field>
            <div class="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                shape="round"
                loading={requesting}
                disabled={!requestName.trim() || serverAddress.inviteControlsDisabled}>Send Request</Button
              >
            </div>
          </form>
        </section>
      {/if}

      {#if requests.length > 0}
        <section>
          <Heading size="small" class="mb-4">{isAdmin ? 'Invite Requests' : 'Your Requests'}</Heading>
          <ul class="flex flex-col gap-2">
            {#each requests as request (request.id)}
              <li class="flex flex-col gap-2 rounded-lg border p-3 dark:border-gray-700">
                <div class="flex flex-wrap items-center gap-3">
                  <div class="min-w-0 flex-1">
                    <Text fontWeight="semi-bold">{request.name}</Text>
                    {#if request.personName}
                      <Text size="small" color="muted">For {request.personName}</Text>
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
                    {#if serverAddress.showInviteControls}
                      <Button
                        size="small"
                        disabled={serverAddress.inviteControlsDisabled}
                        onclick={() => onApprove(request)}>Approve</Button
                      >
                    {/if}
                    <Button size="small" variant="ghost" color="danger" onclick={() => onDecline(request)}
                      >Decline</Button
                    >
                  {/if}
                </div>
                {#if request.url}
                  <Stack gap={1}>
                    <code class="text-sm break-all">{request.url}</code>
                    <div class="flex gap-2">
                      <Button size="small" onclick={() => request.url && copyToClipboard(request.url)}>Copy</Button>
                      <Button size="small" variant="outline" onclick={() => request.url && share(request.url)}>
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
                        <Text size="small" color="muted">For {invite.personName}</Text>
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
                        >Revoke</Button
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
          <summary class="cursor-pointer">Family Name</summary>
          <form onsubmit={saveBrand} class="mt-3 flex flex-col gap-4">
            <Field label="Family name" description="Shown on invite links and the join page.">
              <Input bind:value={familyName} />
            </Field>
            <Field
              label="Site Name"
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
  <!-- a title, a search box and the list: no explaining (owner 2026-12-01) -->
  <Modal title="Identify" size="small" onClose={() => (linking = null)}>
    <ModalBody>
      <div class="flex flex-col gap-3">
        <Input bind:value={linkSearch} placeholder="Search" aria-label="Search" />
        <ul class="overflow-hidden rounded-2xl bg-gray-100 dark:bg-gray-800">
          {#each linkChoices as person, index (person.id)}
            <li>
              <button
                type="button"
                class="flex min-h-14 w-full items-center gap-3 ps-4 text-start transition-colors hover:bg-gray-200 dark:hover:bg-gray-700"
                disabled={savingLink}
                onclick={() => setLink(member, person.id)}
              >
                <FamilyFace
                  id={person.id}
                  name={person.name}
                  hasPhotos={person.faceCount > 0}
                  version={person.updatedAt}
                  class="size-10"
                  textClass="text-base"
                />
                <span
                  class="flex min-h-14 min-w-0 flex-1 items-center gap-3 pe-4 {index > 0
                    ? 'border-t border-gray-200 dark:border-gray-700'
                    : ''}"
                >
                  <Text class="min-w-0 flex-1 truncate">{person.name}</Text>
                  {#if current?.id === person.id}
                    <Icon icon={mdiCheck} size="1.25em" class="shrink-0 text-primary" aria-label="Linked" />
                  {/if}
                </span>
              </button>
            </li>
          {:else}
            <li class="px-4 py-3"><Text color="muted">No results</Text></li>
          {/each}
        </ul>
        {#if current}
          <div>
            <Button
              variant="ghost"
              color="danger"
              shape="round"
              loading={savingLink}
              onclick={() => setLink(member, null)}>Unlink</Button
            >
          </div>
        {/if}
      </div>
    </ModalBody>
  </Modal>
{/if}
