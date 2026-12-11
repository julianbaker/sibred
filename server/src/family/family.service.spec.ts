import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { FamilyRole } from 'src/family/family.enum.js';
import { FamilyService } from 'src/family/family.service.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const admin = () => AuthFactory.create({ isAdmin: true });

describe(FamilyService.name, () => {
  let sut: FamilyService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    process.env.IMMICH_FAMILY_ENABLED = 'true';
    ({ sut, mocks } = newTestService(FamilyService));
  });

  afterEach(() => {
    delete process.env.IMMICH_FAMILY_ENABLED;
  });

  describe('addMember', () => {
    it('should refuse a family admin who is not a server admin', async () => {
      const auth = AuthFactory.create({ isAdmin: false });
      mocks.family.getMembership.mockResolvedValue({
        familyId: newUuid(),
        clusterGroupId: newUuid(),
        role: FamilyRole.Admin,
      });

      await expect(sut.addMember(auth, { userId: newUuid(), role: FamilyRole.Member })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(mocks.family.addMember).not.toHaveBeenCalled();
      expect(mocks.person.reassignCluster).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    beforeEach(() => {
      mocks.family.getAnyFamily.mockResolvedValue(void 0);
      mocks.user.get.mockResolvedValue({ id: 'u1', email: 'admin@x.test', clusterGroupId: 'cg1' } as never);
    });

    it('stops with a diagnostic when the cluster group is shared with someone outside the family', async () => {
      mocks.family.getClusterOutsiders.mockResolvedValue([
        { id: 'u1', email: 'admin@x.test', name: 'A' },
        { id: 'u2', email: 'outsider@x.test', name: 'B' },
      ] as never);
      const error = await sut.create(admin(), {}).catch((error_) => error_);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).toContain('outsider@x.test');
      expect(mocks.family.createFamilyWithAdmin).not.toHaveBeenCalled();
    });

    it('creates the family, its admin and the history in one repository transaction', async () => {
      mocks.family.getClusterOutsiders.mockResolvedValue([{ id: 'u1', email: 'admin@x.test', name: 'A' }] as never);
      mocks.family.createFamilyWithAdmin.mockResolvedValue({
        id: newUuid(),
        name: 'F',
        clusterGroupId: 'cg1',
      } as never);
      mocks.family.getFamily.mockResolvedValue({ id: 'f', name: 'F', wordmark: null } as never);
      mocks.family.getMembers.mockResolvedValue([]);
      mocks.family.getRemovedMembers.mockResolvedValue([]);
      await sut.create(admin(), {});
      expect(mocks.family.createFamilyWithAdmin).toHaveBeenCalledTimes(1);
      expect(mocks.family.addMember).not.toHaveBeenCalled();
    });

    it('does not fail the request, or block a retry, when the follow-up sharing fails', async () => {
      mocks.family.getClusterOutsiders.mockResolvedValue([] as never);
      mocks.family.createFamilyWithAdmin.mockResolvedValue({
        id: newUuid(),
        name: 'F',
        clusterGroupId: 'cg1',
      } as never);
      mocks.family.ensurePartnerMesh.mockRejectedValue(new Error('boom'));
      mocks.family.getFamily.mockResolvedValue({ id: 'f', name: 'F', wordmark: null } as never);
      mocks.family.getMembers.mockResolvedValue([]);
      mocks.family.getRemovedMembers.mockResolvedValue([]);
      await expect(sut.create(admin(), {})).resolves.toBeDefined();
    });
  });

  describe('membership changes', () => {
    const familyId = newUuid();
    const adminAuth = AuthFactory.create({ isAdmin: true });
    beforeEach(() => {
      mocks.family.getMembership.mockResolvedValue({ familyId, clusterGroupId: newUuid(), role: FamilyRole.Admin });
      mocks.family.getFamily.mockResolvedValue({ id: familyId, name: 'F', wordmark: null } as never);
      mocks.family.getMembers.mockResolvedValue([]);
      mocks.family.getRemovedMembers.mockResolvedValue([]);
    });

    it('refuses to demote the last admin (decided under the family lock)', async () => {
      mocks.family.changeMemberRole.mockResolvedValue({ result: 'last-admin' });
      await expect(sut.updateMember(adminAuth, newUuid(), { role: FamilyRole.Member })).rejects.toThrow(
        'at least one admin',
      );
      expect(mocks.family.ensureAlbumUsers).not.toHaveBeenCalled();
    });

    it('refuses to remove the last admin and changes nothing else', async () => {
      mocks.user.get.mockResolvedValue({ id: 'x', isAdmin: false } as never);
      mocks.family.removeMemberChecked.mockResolvedValue({ result: 'last-admin' });
      await expect(sut.removeMember(adminAuth, newUuid())).rejects.toThrow('at least one admin');
      expect(mocks.event.emit).not.toHaveBeenCalled();
    });

    it('refuses to remove yourself', async () => {
      await expect(sut.removeMember(adminAuth, adminAuth.user.id)).rejects.toThrow('cannot remove yourself');
      expect(mocks.family.removeMemberChecked).not.toHaveBeenCalled();
    });

    it('refuses to remove a server admin', async () => {
      const userId = newUuid();
      mocks.user.get.mockResolvedValue({ id: userId, isAdmin: true } as never);
      await expect(sut.removeMember(adminAuth, userId)).rejects.toThrow('Take away their admin rights');
      expect(mocks.family.removeMemberChecked).not.toHaveBeenCalled();
    });

    it('refuses someone who is not a member', async () => {
      mocks.user.get.mockResolvedValue({ id: 'x', isAdmin: false } as never);
      mocks.family.removeMemberChecked.mockResolvedValue({ result: 'not-a-member' });
      await expect(sut.removeMember(adminAuth, newUuid())).rejects.toThrow('Not a member');
    });

    describe('after a removal', () => {
      it('locks sign-in only: no new cluster group and no change to anyone sharing, and open pages are signed out right away', async () => {
        const userId = newUuid();
        const sessionIds = [newUuid(), newUuid()];
        mocks.user.get.mockResolvedValue({ id: userId, isAdmin: false } as never);
        mocks.family.removeMemberChecked.mockResolvedValue({ result: 'removed', role: FamilyRole.Member, sessionIds });

        await sut.removeMember(adminAuth, userId);

        expect(mocks.family.removeMemberChecked).toHaveBeenCalledWith(familyId, userId, adminAuth.user.id);
        expect(mocks.clusterGroup.create).not.toHaveBeenCalled();
        expect(mocks.person.reassignCluster).not.toHaveBeenCalled();
        expect(mocks.family.ensurePartnerMesh).not.toHaveBeenCalled();
        for (const sessionId of sessionIds) {
          expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_session_delete', sessionId, sessionId);
        }
        expect(mocks.websocket.disconnectUser).toHaveBeenCalledWith(userId);
      });

      it('still succeeds when the open pages cannot be reached', async () => {
        const userId = newUuid();
        mocks.user.get.mockResolvedValue({ id: userId, isAdmin: false } as never);
        mocks.family.removeMemberChecked.mockResolvedValue({
          result: 'removed',
          role: FamilyRole.Member,
          sessionIds: [],
        });
        mocks.websocket.disconnectUser.mockImplementation(() => {
          throw new Error('socket server down');
        });
        await expect(sut.removeMember(adminAuth, userId)).resolves.toBeUndefined();
      });
    });

    describe('restoreMember', () => {
      const userId = newUuid();

      it('brings them back with their role and brings the sharing up to date', async () => {
        mocks.family.restoreMemberChecked.mockResolvedValue({
          result: 'restored',
          role: FamilyRole.Member,
          accountRestored: false,
        });

        await sut.restoreMember(adminAuth, userId);

        expect(mocks.family.restoreMemberChecked).toHaveBeenCalledWith(familyId, userId, adminAuth.user.id);
        expect(mocks.event.emit).not.toHaveBeenCalledWith('UserRestore', expect.anything());
        expect(mocks.family.ensurePartnerMesh).toHaveBeenCalledWith(familyId);
        expect(mocks.family.ensureAlbumUsers).toHaveBeenCalledWith(familyId);
      });

      it('tells everyone when a pending account deletion was cancelled', async () => {
        mocks.family.restoreMemberChecked.mockResolvedValue({
          result: 'restored',
          role: FamilyRole.Member,
          accountRestored: true,
        });
        mocks.user.get.mockResolvedValue({ id: userId } as never);

        await sut.restoreMember(adminAuth, userId);

        expect(mocks.event.emit).toHaveBeenCalledWith('UserRestore', { id: userId });
      });

      it('refuses someone who was not removed, an account the purge has claimed, and a demoted actor', async () => {
        mocks.family.restoreMemberChecked.mockResolvedValue({ result: 'not-removed' });
        await expect(sut.restoreMember(adminAuth, userId)).rejects.toThrow('Not a removed member');

        mocks.family.restoreMemberChecked.mockResolvedValue({ result: 'purging' });
        await expect(sut.restoreMember(adminAuth, userId)).rejects.toThrow('being deleted');

        mocks.family.restoreMemberChecked.mockResolvedValue({ result: 'not-admin' });
        await expect(sut.restoreMember(adminAuth, userId)).rejects.toThrow('Only a family admin');
        expect(mocks.family.ensurePartnerMesh).not.toHaveBeenCalled();
      });
    });

    describe('deleteMemberAccount', () => {
      const userId = newUuid();

      it('starts the delayed (soft) deletion in one repository step, not a forced one', async () => {
        mocks.family.deleteRemovedAccountChecked.mockResolvedValue({ result: 'started', role: FamilyRole.Viewer });
        mocks.user.get.mockResolvedValue({ id: userId } as never);

        await sut.deleteMemberAccount(adminAuth, userId);

        expect(mocks.family.deleteRemovedAccountChecked).toHaveBeenCalledWith(familyId, userId, adminAuth.user.id);
        expect(mocks.event.emit).toHaveBeenCalledWith('UserTrash', { id: userId });
        expect(mocks.job.queue).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'UserDelete' }));
        expect(mocks.user.update).not.toHaveBeenCalled();
        expect(mocks.album.softDeleteAll).not.toHaveBeenCalled();
      });

      it('refuses what the locked recheck refuses', async () => {
        mocks.family.deleteRemovedAccountChecked.mockResolvedValue({ result: 'not-removed' });
        await expect(sut.deleteMemberAccount(adminAuth, userId)).rejects.toThrow('Not a removed member');

        mocks.family.deleteRemovedAccountChecked.mockResolvedValue({ result: 'pending' });
        await expect(sut.deleteMemberAccount(adminAuth, userId)).rejects.toThrow('already been started');

        mocks.family.deleteRemovedAccountChecked.mockResolvedValue({ result: 'purging' });
        await expect(sut.deleteMemberAccount(adminAuth, userId)).rejects.toThrow('already been started');

        mocks.family.deleteRemovedAccountChecked.mockResolvedValue({ result: 'server-admin' });
        await expect(sut.deleteMemberAccount(adminAuth, userId)).rejects.toThrow('Take away their admin rights');

        mocks.family.deleteRemovedAccountChecked.mockResolvedValue({ result: 'not-admin' });
        await expect(sut.deleteMemberAccount(adminAuth, userId)).rejects.toThrow('Only a family admin');
        expect(mocks.event.emit).not.toHaveBeenCalledWith('UserTrash', expect.anything());
      });
    });

    describe('onUserSignup', () => {
      it('joins an account made in Administration as a Member', async () => {
        const userId = newUuid();
        mocks.family.getAnyFamily.mockResolvedValue({ id: familyId, clusterGroupId: 'cg' } as never);
        mocks.family.getMembership.mockResolvedValue(void 0);
        mocks.user.get.mockResolvedValue({ id: userId, clusterGroupId: 'cg' } as never);
        mocks.family.addMemberWithHistory.mockResolvedValue(true);

        await sut.onUserSignup({ notify: false, id: userId });

        expect(mocks.family.addMemberWithHistory).toHaveBeenCalledWith(
          { userId, familyId, role: FamilyRole.Member, addedById: null },
          null,
        );
      });

      it('does nothing before the family exists', async () => {
        mocks.family.getAnyFamily.mockResolvedValue(void 0);
        await sut.onUserSignup({ notify: false, id: newUuid() });
        expect(mocks.family.addMemberWithHistory).not.toHaveBeenCalled();
      });

      it('logs a failure instead of failing the account creation', async () => {
        mocks.family.getAnyFamily.mockResolvedValue({ id: familyId, clusterGroupId: 'cg' } as never);
        mocks.family.getMembership.mockResolvedValue(void 0);
        mocks.user.get.mockResolvedValue(void 0 as never);
        await expect(sut.onUserSignup({ notify: false, id: newUuid() })).resolves.toBeUndefined();
        expect(mocks.logger.error).toHaveBeenCalled();
      });
    });

    it('adds a member in one transaction and lets a failed follow-up be retried later', async () => {
      const userId = newUuid();
      mocks.family.getMembership.mockResolvedValueOnce(void 0);
      mocks.user.get.mockResolvedValue({ id: userId, clusterGroupId: 'other' } as never);
      mocks.family.addMemberWithHistory.mockResolvedValue(true);
      mocks.family.ensurePartnerMesh.mockRejectedValue(new Error('boom'));
      await expect(
        sut.addUserToFamily({ familyId, clusterGroupId: 'cg', role: FamilyRole.Admin }, userId, FamilyRole.Member, {
          userId: null,
        }),
      ).resolves.toBeUndefined();
      expect(mocks.family.addMember).not.toHaveBeenCalled();
    });

    it('joins an account that belongs to no family as a Member at startup', async () => {
      const userId = newUuid();
      mocks.family.getAnyFamily.mockResolvedValue({ id: familyId, clusterGroupId: 'cg' } as never);
      mocks.family.getUnattachedUsers.mockResolvedValue([{ id: userId, email: 'x@y.test' }] as never);
      mocks.family.getMembership.mockResolvedValue(void 0);
      mocks.user.get.mockResolvedValue({ id: userId, clusterGroupId: 'cg' } as never);
      mocks.family.addMemberWithHistory.mockResolvedValue(true);
      mocks.family.getClusterOutsiders.mockResolvedValue([]);

      await sut.onBootstrap();

      expect(mocks.family.addMemberWithHistory).toHaveBeenCalledWith(
        { userId, familyId, role: FamilyRole.Member, addedById: null },
        null,
      );
    });

    it('moves a leftover non-member out of the family group at startup', async () => {
      mocks.family.getAnyFamily.mockResolvedValue({ id: familyId, clusterGroupId: 'cg' } as never);
      mocks.family.getUnattachedUsers.mockResolvedValue([]);
      mocks.family.getClusterOutsiders.mockResolvedValue([{ id: 'u9', email: 'x@y.test', name: 'X' }] as never);
      mocks.clusterGroup.create.mockResolvedValue({ id: 'ng' } as never);
      await sut.onBootstrap();
      expect(mocks.person.reassignCluster).toHaveBeenCalledWith({ userId: 'u9', newClusterId: 'ng' });
    });
  });

  describe('getBranding', () => {
    afterEach(() => {
      delete process.env.IMMICH_FAMILY_APP_URL;
    });

    it('includes where to get the app, when configured', async () => {
      process.env.IMMICH_FAMILY_APP_URL = 'https://apps.apple.com/app/id123';
      mocks.family.getAnyFamily.mockResolvedValue({ wordmark: 'Smiths' } as never);

      await expect(sut.getBranding()).resolves.toEqual({
        wordmark: 'Smiths',
        appUrl: 'https://apps.apple.com/app/id123',
      });
    });

    it('answers with an empty wordmark (stock branding) when the family features are off', async () => {
      delete process.env.IMMICH_FAMILY_ENABLED;
      await expect(sut.getBranding()).resolves.toEqual({ wordmark: '', appUrl: null });
      expect(mocks.family.getAnyFamily).not.toHaveBeenCalled();
    });

    it('has no app link when none is configured', async () => {
      mocks.family.getAnyFamily.mockResolvedValue(void 0);

      await expect(sut.getBranding()).resolves.toEqual({ wordmark: 'sibred', appUrl: null });
    });
  });
});

describe('familyRefuseSharedLinks', () => {
  afterEach(() => {
    delete process.env.IMMICH_FAMILY_ENABLED;
  });

  it('refuses public links when the family archive is on, and does nothing when it is off', async () => {
    const { familyRefuseSharedLinks } = await import('src/family/family-owner-fields.js');
    expect(() => familyRefuseSharedLinks()).not.toThrow();
    process.env.IMMICH_FAMILY_ENABLED = 'true';
    expect(() => familyRefuseSharedLinks()).toThrow('Public sharing is turned off');
  });
});

describe('requireNoFamilyClusterChange', () => {
  const family = { getMembership: vi.fn(), getFamilyByClusterGroup: vi.fn(), isSignInLocked: vi.fn() };
  beforeEach(() => {
    process.env.IMMICH_FAMILY_ENABLED = 'true';
    family.getMembership.mockReset();
    family.getFamilyByClusterGroup.mockReset();
    family.isSignInLocked.mockReset();
  });
  afterEach(() => {
    delete process.env.IMMICH_FAMILY_ENABLED;
  });

  it('refuses members leaving or changing the group, and outsiders joining the family group', async () => {
    const { requireNoFamilyClusterChange } = await import('src/family/family-membership.js');
    family.getMembership.mockResolvedValueOnce({ familyId: 'f' });
    await expect(requireNoFamilyClusterChange(family as never, 'u')).rejects.toThrow('stay in the family');
    family.getMembership.mockResolvedValueOnce(void 0);
    family.getFamilyByClusterGroup.mockResolvedValueOnce({ id: 'f' });
    await expect(requireNoFamilyClusterChange(family as never, 'u', 'cg')).rejects.toThrow('belongs to the family');
    family.getMembership.mockResolvedValueOnce(void 0);
    family.getFamilyByClusterGroup.mockResolvedValueOnce(void 0);
    await expect(requireNoFamilyClusterChange(family as never, 'u', 'cg')).resolves.toBeUndefined();
  });

  it('refuses a removed member too: their row, and their place in the family group, stay', async () => {
    const { requireNoFamilyClusterChange } = await import('src/family/family-membership.js');
    family.getMembership.mockResolvedValueOnce(void 0);
    family.isSignInLocked.mockResolvedValueOnce(true);
    await expect(requireNoFamilyClusterChange(family as never, 'u')).rejects.toThrow('stay in the family');
  });
});
