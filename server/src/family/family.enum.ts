export enum FamilyRole {
  /** Manages members, invites and settings; can delete any family photo. Also the server admin (P174). */
  Admin = 'admin',
  /** Sees everything, uploads, and edits photos, people and faces; deletes only their own uploads. */
  Member = 'member',
  /** Sees and downloads everything; changes nothing. */
  Viewer = 'viewer',
}

export enum FamilyHistoryAction {
  FamilyCreate = 'family.create',
  FamilyUpdate = 'family.update',
  MemberAdd = 'member.add',
  MemberRemove = 'member.remove',
  MemberRoleUpdate = 'member.role.update',
  /** A removed member brought back with the role they had. */
  MemberRestore = 'member.restore',
  /** An admin started the delayed deletion of a removed member's account. */
  MemberDeleteAccount = 'member.delete-account',
  /** After the server's delay, the account was closed: no sign-in or personal data, its photos stay with the family. */
  MemberAccountClose = 'member.account-close',
  AssetUpdate = 'asset.update',
  /** A family edit put back to its earlier value. */
  AssetRevert = 'asset.revert',
  InviteCreate = 'invite.create',
  InviteRevoke = 'invite.revoke',
  InviteAccept = 'invite.accept',
  InviteRequestCreate = 'invite-request.create',
  InviteRequestApprove = 'invite-request.approve',
  InviteRequestDecline = 'invite-request.decline',
  PersonCreate = 'person.create',
  PersonUpdate = 'person.update',
  PersonMerge = 'person.merge',
  RelationCreate = 'relation.create',
  RelationDelete = 'relation.delete',
  CommentDelete = 'comment.delete',
}

export enum FamilyInviteRequestStatus {
  Pending = 'pending',
  Approved = 'approved',
  Declined = 'declined',
}

export enum FamilyInviteStatus {
  Active = 'active',
  UsedUp = 'used-up',
  Expired = 'expired',
  Revoked = 'revoked',
}
