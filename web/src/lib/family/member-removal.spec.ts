import {
  canRemoveMember,
  deleteAccountPrompt,
  removeMemberPrompt,
  removedMemberActions,
} from '#lib/family/member-removal.ts';

describe(canRemoveMember.name, () => {
  const members = [
    { userId: 'a', role: 'admin' },
    { userId: 'b', role: 'member' },
    { userId: 'c', role: 'admin' },
  ];

  it('never offers yourself', () => {
    expect(canRemoveMember(members, members[0], 'a')).toBe(false);
  });

  it('offers other members and admins when there is more than one admin', () => {
    expect(canRemoveMember(members, members[1], 'a')).toBe(true);
    expect(canRemoveMember(members, members[2], 'a')).toBe(true);
  });

  it('never offers a server admin', () => {
    const list = [
      { userId: 'a', role: 'admin' },
      { userId: 'b', role: 'member', isAdmin: true },
      { userId: 'c', role: 'admin', isAdmin: true },
    ];
    expect(canRemoveMember(list, list[1], 'a')).toBe(false);
    expect(canRemoveMember(list, list[2], 'a')).toBe(false);
    expect(canRemoveMember(list, { userId: 'd', role: 'member', isAdmin: false }, 'a')).toBe(true);
  });

  it('does not offer the only admin', () => {
    const list = [
      { userId: 'a', role: 'member' },
      { userId: 'b', role: 'admin' },
    ];
    expect(canRemoveMember(list, list[1], 'a')).toBe(false);
    expect(canRemoveMember(list, list[0], 'b')).toBe(true);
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
