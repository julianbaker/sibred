import { ForbiddenException } from '@nestjs/common';
import { JobName } from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { ClusterGroupService } from 'src/services/cluster-group.service.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(ClusterGroupService.name, () => {
  let sut: ClusterGroupService;
  let mocks: ServiceMocks;
  const clusterGroupId = newUuid();

  beforeEach(() => {
    process.env.IMMICH_FAMILY_ENABLED = 'true';
    ({ sut, mocks } = newTestService(ClusterGroupService));
    mocks.access.clusterGroup.checkOwnerAccess.mockResolvedValue(new Set([clusterGroupId]));
  });

  afterEach(() => {
    delete process.env.IMMICH_FAMILY_ENABLED;
  });

  describe('regeneratePeople', () => {
    const asFamily = (role: FamilyRole) => {
      mocks.family.getFamilyByClusterGroup.mockResolvedValue({ id: 'family-1', clusterGroupId } as never);
      mocks.family.getMembership.mockResolvedValue({ familyId: 'family-1', clusterGroupId, role });
    };

    it('should refuse a family viewer', async () => {
      asFamily(FamilyRole.Viewer);

      await expect(sut.regeneratePeople(authStub.admin, clusterGroupId)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it('should refuse a family member', async () => {
      asFamily(FamilyRole.Member);

      await expect(sut.regeneratePeople(authStub.admin, clusterGroupId)).rejects.toBeInstanceOf(ForbiddenException);
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it('should allow a family admin', async () => {
      asFamily(FamilyRole.Admin);

      await sut.regeneratePeople(authStub.admin, clusterGroupId);

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.FacialRecognitionQueueAll,
        data: { clusterGroupId, force: true },
      });
    });

    it('should keep the stock rule for a group no family manages', async () => {
      mocks.family.getFamilyByClusterGroup.mockResolvedValue(undefined);
      mocks.family.getMembership.mockResolvedValue(undefined);

      await sut.regeneratePeople(authStub.admin, clusterGroupId);

      expect(mocks.job.queue).toHaveBeenCalledOnce();
    });
  });
});
