import {
  canRemoveMember,
  deleteAccountPrompt,
  removeMemberPrompt,
  removedMemberActions,
} from '#lib/family/member-removal.ts';

describe(canRemoveMember.name, () => {
  it('never offers yourself', () => {
    expect(canRemoveMember({ userId: 'a', role: 'member' }, 'a')).toBe(false);
  });

  it('offers other Members and Viewers', () => {
    expect(canRemoveMember({ userId: 'b', role: 'member' }, 'a')).toBe(true);
    expect(canRemoveMember({ userId: 'c', role: 'viewer' }, 'a')).toBe(true);
  });

  it('never offers an Admin: they are made a Member first', () => {
    expect(canRemoveMember({ userId: 'b', role: 'admin' }, 'a')).toBe(false);
  });
});

describe('prompts', () => {
  it('says they cannot sign in and the photos stay', () => {
    expect(removeMemberPrompt('Ana')).toContain("can't sign in");
    expect(removeMemberPrompt('Ana')).toContain('photos stay');
  });

  it('names the delay when known', () => {
    expect(deleteAccountPrompt('Ana', 7)).toContain('after 7 days');
    expect(deleteAccountPrompt('Ana', 1)).toContain('after 1 day.');
  });

  it('works without a number', () => {
    expect(deleteAccountPrompt('Ana')).toContain("the server's deletion delay");
  });
});

describe(removedMemberActions.name, () => {
  it('offers only what the server allows', () => {
    expect(removedMemberActions({ canRestore: true, canDeleteAccount: true }, false)).toEqual({
      showRestore: true,
      showDeleteAccount: true,
      disabled: false,
    });
    // deletion already under way, or a server admin
    expect(removedMemberActions({ canRestore: true, canDeleteAccount: false }, false)).toMatchObject({
      showRestore: true,
      showDeleteAccount: false,
    });
    // being purged: nothing to offer
    expect(removedMemberActions({ canRestore: false, canDeleteAccount: false }, false)).toMatchObject({
      showRestore: false,
      showDeleteAccount: false,
    });
  });

  it('disables the buttons while a request is running', () => {
    expect(removedMemberActions({ canRestore: true, canDeleteAccount: true }, true).disabled).toBe(true);
  });
});
