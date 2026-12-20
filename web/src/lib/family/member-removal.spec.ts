import { canRemoveMember } from '#lib/family/member-removal.ts';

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
