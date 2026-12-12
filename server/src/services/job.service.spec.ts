/* eslint-disable unicorn/consistent-function-scoping */
import { AssetType, ImmichWorker, JobName, JobStatus, QueueName } from 'src/enum.js';
import { JobService } from 'src/services/job.service.js';
import type { JobItem } from 'src/types.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

describe(JobService.name, () => {
  let sut: JobService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(JobService));

    mocks.config.getWorker.mockReturnValue(ImmichWorker.Microservices);
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('onJobRun', () => {
    it('should queue metadata extraction when sidecar discovery is skipped', async () => {
      const job: JobItem = { name: JobName.SidecarCheck, data: { id: 'asset-1', source: 'upload' } };
      mocks.job.run.mockResolvedValue(JobStatus.Skipped);

      await sut.onJobRun(QueueName.Sidecar, job);

      expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
        name: JobName.AssetExtractMetadata,
        data: job.data,
      });
    });

    it('should process a successful job', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Success);

      const job: JobItem = { name: JobName.FileDelete, data: { files: ['path/to/file'] } };
      await sut.onJobRun(QueueName.BackgroundTask, job);

      expect(mocks.event.emit).toHaveBeenCalledWith('JobStart', QueueName.BackgroundTask, job);
      expect(mocks.event.emit).toHaveBeenCalledWith('JobSuccess', { job, response: JobStatus.Success });
      expect(mocks.event.emit).toHaveBeenCalledWith('JobComplete', QueueName.BackgroundTask, job);
      expect(mocks.logger.error).not.toHaveBeenCalled();
    });

    it.each([JobStatus.Success, JobStatus.Skipped])(
      'should queue metadata extraction after a %s sidecar check and preserve its source',
      async (status) => {
        mocks.job.run.mockResolvedValue(status);
        const job: JobItem = { name: JobName.SidecarCheck, data: { id: 'asset-1', source: 'upload' } };

        await sut.onJobRun(QueueName.Sidecar, job);

        expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
          name: JobName.AssetExtractMetadata,
          data: { id: 'asset-1', source: 'upload' },
        });
        expect(mocks.job.queueAll).not.toHaveBeenCalled();
      },
    );

    it('should not queue metadata extraction after a failed sidecar check', async () => {
      mocks.job.run.mockResolvedValue(JobStatus.Failed);

      await sut.onJobRun(QueueName.Sidecar, { name: JobName.SidecarCheck, data: { id: 'asset-1', source: 'upload' } });

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    const tests: Array<{ item: JobItem; jobs: JobName[]; stub?: any }> = [
      {
        item: { name: JobName.StorageTemplateMigrationSingle, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.AssetGenerateThumbnails],
      },
      {
        item: { name: JobName.StorageTemplateMigrationSingle, data: { id: 'asset-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.PersonGenerateThumbnail, data: { ownerId: 'owner-1', personGroupId: 'person-group-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
        jobs: [],
        stub: [AssetFactory.create({ id: 'asset-1' })],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1' } },
        jobs: [],
        stub: [AssetFactory.create({ id: 'asset-1', type: AssetType.Video })],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.SmartSearch, JobName.AssetDetectFaces, JobName.Ocr],
        stub: [AssetFactory.create({ id: 'asset-1', livePhotoVideoId: newUuid() })],
      },
      {
        item: { name: JobName.AssetGenerateThumbnails, data: { id: 'asset-1', source: 'upload' } },
        jobs: [JobName.SmartSearch, JobName.AssetDetectFaces, JobName.Ocr, JobName.AssetEncodeVideo],
        stub: [AssetFactory.create({ id: 'asset-1', type: AssetType.Video })],
      },
      {
        item: { name: JobName.SmartSearch, data: { id: 'asset-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.AssetDetectFaces, data: { id: 'asset-1' } },
        jobs: [],
      },
      {
        item: { name: JobName.FacialRecognition, data: { id: 'asset-1' } },
        jobs: [],
      },
    ];

    for (const { item, jobs, stub } of tests) {
      it(`should queue ${jobs.length} jobs when a ${item.name} job finishes successfully`, async () => {
        if (stub) {
          mocks.asset.getById.mockResolvedValue(stub[0]);
          mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue(stub);
        }

        mocks.job.run.mockResolvedValue(JobStatus.Success);

        await sut.onJobRun(QueueName.BackgroundTask, item);

        if (jobs.length > 1) {
          expect(mocks.job.queueAll).toHaveBeenCalledWith(
            jobs.map((jobName) => ({ name: jobName, data: expect.anything() })),
          );
        } else {
          expect(mocks.job.queue).toHaveBeenCalledTimes(jobs.length);
          for (const jobName of jobs) {
            expect(mocks.job.queue).toHaveBeenCalledWith({ name: jobName, data: expect.anything() });
          }
        }
      });

      it(`should not queue any jobs when ${item.name} fails`, async () => {
        mocks.job.run.mockResolvedValue(JobStatus.Failed);

        await sut.onJobRun(QueueName.BackgroundTask, item);

        expect(mocks.job.queueAll).not.toHaveBeenCalled();
      });
    }

    describe('upload notifications', () => {
      type Options = { deletedAt?: Date | null; trashedMeanwhile?: boolean };
      const run = async ({ deletedAt = null, trashedMeanwhile = false }: Options = {}) => {
        const asset = AssetFactory.from({ deletedAt }).exif().build();
        mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset] as never);
        // the one final read right before sending: nothing once the photo was trashed
        mocks.asset.getForUploadEvent.mockResolvedValue(
          (trashedMeanwhile || deletedAt ? undefined : { ...asset, livePhotoVideoId: null }) as never,
        );
        mocks.family.getMemberIds.mockResolvedValue([asset.ownerId]);
        mocks.job.run.mockResolvedValue(JobStatus.Success);
        await sut.onJobRun(QueueName.BackgroundTask, {
          name: JobName.AssetGenerateThumbnails,
          data: { id: asset.id, source: 'upload' },
        });
        return asset;
      };
      const sent = (event: string) =>
        mocks.websocket.clientSend.mock.calls.filter(([name]) => name === event).map((call) => call[2] as any);

      it('announces a live upload, both events from the one final read', async () => {
        const asset = await run();
        expect(sent('on_upload_success')).toHaveLength(1);
        expect(sent('AssetUploadReadyV2')).toHaveLength(1);
        expect(mocks.asset.getForUploadEvent).toHaveBeenCalledWith(asset.id);
      });

      it('announces nothing for a photo trashed before the worker ran', async () => {
        await run({ deletedAt: new Date() });
        expect(sent('on_upload_success')).toHaveLength(0);
        expect(sent('AssetUploadReadyV2')).toHaveLength(0);
      });

      it('announces nothing for a photo trashed while the worker waited on queueing and recipients', async () => {
        await run({ trashedMeanwhile: true });
        expect(sent('on_upload_success')).toHaveLength(0);
        expect(sent('AssetUploadReadyV2')).toHaveLength(0);
      });

      it('sends the metadata as it is at the final read, not as the worker first saw it', async () => {
        const asset = AssetFactory.from().exif().build();
        mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset] as never);
        mocks.asset.getForUploadEvent.mockResolvedValue({ ...asset, originalFileName: 'renamed.jpg' } as never);
        mocks.family.getMemberIds.mockResolvedValue([asset.ownerId]);
        mocks.job.run.mockResolvedValue(JobStatus.Success);
        await sut.onJobRun(QueueName.BackgroundTask, {
          name: JobName.AssetGenerateThumbnails,
          data: { id: asset.id, source: 'upload' },
        });
        expect(sent('on_upload_success')[0].originalFileName).toBe('renamed.jpg');
        expect(sent('AssetUploadReadyV2')[0].asset.originalFileName).toBe('renamed.jpg');
      });
    });

    describe('upload notifications and favorites in a family', () => {
      afterEach(() => {
        delete process.env.IMMICH_FAMILY_ENABLED;
      });

      const upload = async (rawFlag: boolean, bookmarked: boolean) => {
        process.env.IMMICH_FAMILY_ENABLED = 'true';
        const asset = AssetFactory.from({ isFavorite: rawFlag }).exif().build();
        mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset] as never);
        // the bookmark comes with the one final read, not from a lookup after it
        mocks.asset.getForUploadEvent.mockResolvedValue({
          ...asset,
          livePhotoVideoId: null,
          ownerBookmarked: bookmarked,
        } as never);
        mocks.family.getMembership.mockResolvedValue({ familyId: 'f', clusterGroupId: 'cg', role: 'member' } as never);
        mocks.family.getMemberIds.mockResolvedValue([asset.ownerId, 'peer-id']);
        mocks.job.run.mockResolvedValue(JobStatus.Success);
        await sut.onJobRun(QueueName.BackgroundTask, {
          name: JobName.AssetGenerateThumbnails,
          data: { id: asset.id, source: 'upload' },
        });
        const ready = mocks.websocket.clientSend.mock.calls.filter(([name]) => name === 'AssetUploadReadyV2');
        const upload = mocks.websocket.clientSend.mock.calls.filter(([name]) => name === 'on_upload_success');
        return { asset, ready, upload };
      };

      it('sends the uploader their own bookmark and everyone else false', async () => {
        const { asset, ready } = await upload(false, true);
        const toOwner = ready.find(([, to]) => to === asset.ownerId);
        const toPeers = ready.find(([, to]) => Array.isArray(to));
        expect((toOwner?.[2] as any).asset.isFavorite).toBe(true);
        expect(toPeers?.[1]).toEqual(['peer-id']);
        expect((toPeers?.[2] as any).asset.isFavorite).toBe(false);
        expect(mocks.family.getFavoriteAssetIds).not.toHaveBeenCalled();
      });

      it('sends on_upload_success with the uploader’s bookmark to them and false to the others', async () => {
        const { asset, upload: legacy } = await upload(false, true);
        const toOwner = legacy.find(([, to]) => to === asset.ownerId);
        const toPeers = legacy.find(([, to]) => Array.isArray(to));
        expect((toOwner?.[2] as any).isFavorite).toBe(true);
        expect(toPeers?.[1]).toEqual(['peer-id']);
        expect((toPeers?.[2] as any).isFavorite).toBe(false);
      });

      it('never sends the flag on the photo itself', async () => {
        const { ready, upload: legacy } = await upload(true, false);
        expect(ready.map((call) => (call[2] as any).asset.isFavorite)).toEqual([false, false]);
        expect(legacy.map((call) => (call[2] as any).isFavorite)).toEqual([false, false]);
      });
    });

    describe('edit notifications favorites in a family', () => {
      afterEach(() => {
        delete process.env.IMMICH_FAMILY_ENABLED;
      });

      it('sends the owner their own bookmark, not the flag on the photo', async () => {
        process.env.IMMICH_FAMILY_ENABLED = 'true';
        const asset = AssetFactory.from({ isFavorite: true }).build();
        mocks.asset.getById.mockResolvedValue(asset as never);
        mocks.asset.getByIds.mockResolvedValue([] as never);
        mocks.assetEdit.getWithSyncInfo.mockResolvedValue([]);
        mocks.family.getFavoriteAssetIds.mockResolvedValue(new Set());
        mocks.job.run.mockResolvedValue(JobStatus.Success);

        await sut.onJobRun(QueueName.BackgroundTask, {
          name: JobName.AssetEditThumbnailGeneration,
          data: { id: asset.id },
        });

        const sentEdit = mocks.websocket.clientSend.mock.calls.filter(([name]) => name === 'AssetEditReadyV2');
        expect(sentEdit).toHaveLength(1);
        expect((sentEdit[0][2] as any).asset.isFavorite).toBe(false);
        expect(mocks.family.getFavoriteAssetIds).toHaveBeenCalledWith(asset.ownerId, [asset.id]);
      });
    });

    describe('edit notifications', () => {
      it('leaves out a motion file another uploader’s still can not read', async () => {
        const motion = AssetFactory.from({ deletedAt: new Date() }).build();
        const asset = AssetFactory.from({ livePhotoVideoId: motion.id }).build();
        mocks.asset.getById.mockResolvedValue(asset as never);
        mocks.family.getUnreadableMotionFiles.mockResolvedValue(new Map([[motion.id, 'another-uploader']]));
        mocks.assetEdit.getWithSyncInfo.mockResolvedValue([]);
        mocks.job.run.mockResolvedValue(JobStatus.Success);

        await sut.onJobRun(QueueName.BackgroundTask, {
          name: JobName.AssetEditThumbnailGeneration,
          data: { id: asset.id },
        });

        const call = mocks.websocket.clientSend.mock.calls.find(([name]) => name === 'AssetEditReadyV2')!;
        expect((call[2] as any).asset.livePhotoVideoId).toBeNull();
      });

      it('keeps a motion file the still’s owner uploaded themselves', async () => {
        const asset = AssetFactory.from({ livePhotoVideoId: 'motion-1' }).build();
        mocks.asset.getById.mockResolvedValue(asset as never);
        mocks.family.getUnreadableMotionFiles.mockResolvedValue(new Map([['motion-1', asset.ownerId]]));
        mocks.assetEdit.getWithSyncInfo.mockResolvedValue([]);
        mocks.job.run.mockResolvedValue(JobStatus.Success);

        await sut.onJobRun(QueueName.BackgroundTask, {
          name: JobName.AssetEditThumbnailGeneration,
          data: { id: asset.id },
        });

        const call = mocks.websocket.clientSend.mock.calls.find(([name]) => name === 'AssetEditReadyV2')!;
        expect((call[2] as any).asset.livePhotoVideoId).toBe('motion-1');
      });
    });
  });
});
