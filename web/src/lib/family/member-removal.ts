// family fork: what the family settings page says and allows when a member is removed, restored or deleted

type MemberRole = { userId: string; role: string };

// Remove is offered for someone else who isn't an Admin: an Admin is the server admin and is made a Member first (P174;
// the server refuses both).
export const canRemoveMember = (member: MemberRole, selfId: string) =>
  member.userId !== selfId && member.role !== 'admin';

export const removeMemberPrompt = (name: string) =>
  `${name} can't sign in anymore, and their photos stay in the family. You can restore them later.`;

export const deleteAccountPrompt = (name: string, deleteDelayDays?: number) => {
  const delay =
    deleteDelayDays === undefined
      ? "the server's deletion delay"
      : `${deleteDelayDays} ${deleteDelayDays === 1 ? 'day' : 'days'}`;
  return `${name}'s account is deleted after ${delay}. You can restore it until then. Their photos stay in the family.`;
};

type RemovedMemberFlags = { canRestore: boolean; canDeleteAccount: boolean };

// The Removed list offers only what the server says is allowed right now (it refuses the rest), and nothing can be
// pressed again while a request of this page is still running.
export const removedMemberActions = (removed: RemovedMemberFlags, pending: boolean) => ({
  showRestore: removed.canRestore,
  showDeleteAccount: removed.canDeleteAccount,
  disabled: pending,
});
