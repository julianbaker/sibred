/* eslint-disable unicorn/consistent-function-scoping */
import { AdminConfigDto, SystemConfig, defaults } from 'src/dtos/config.dto.js';
import { AssetFileType, JobName, JobStatus, UserMetadataKey } from 'src/enum.js';
import { NotificationService } from 'src/services/notification.service.js';
import { AlbumFactory } from 'test/factories/album.factory.js';
import { AssetFileFactory } from 'test/factories/asset-file.factory.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { UserFactory } from 'test/factories/user.factory.js';
import { notificationStub } from 'test/fixtures/notification.stub.js';
import { userStub } from 'test/fixtures/user.stub.js';
import { getForAlbum } from 'test/mappers.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const configs = {
  smtpDisabled: Object.freeze<SystemConfig>({
    ...defaults,
    notifications: {
      smtp: {
        ...defaults.notifications.smtp,
        enabled: false,
      },
    },
  }),
  smtpEnabled: Object.freeze<SystemConfig>({
    ...defaults,
    notifications: {
      smtp: {
        ...defaults.notifications.smtp,
        enabled: true,
      },
    },
  }),
  smtpTransport: Object.freeze<SystemConfig>({
    ...defaults,
    notifications: {
      smtp: {
        ...defaults.notifications.smtp,
        enabled: true,
        transport: {
          ignoreCert: false,
          host: 'localhost',
          port: 587,
          secure: false,
          username: 'test',
          password: 'test',
        },
      },
    },
  }),
};

describe(NotificationService.name, () => {
  let sut: NotificationService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(NotificationService));
  });

  it('should work', () => {
    expect(sut).toBeDefined();
  });

  describe('onConfigUpdate', () => {
    it('should emit client and server events', () => {
      const update = { oldConfig: defaults, newConfig: defaults };
      expect(sut.onConfigUpdate(update)).toBeUndefined();
      expect(mocks.websocket.clientBroadcast).toHaveBeenCalledWith('on_config_update');
      expect(mocks.websocket.serverSend).toHaveBeenCalledWith('ConfigUpdate', update);
    });
  });

  describe('onLibraryCreate', () => {
    it('should relay the event to other servers', () => {
      sut.onLibraryCreate();
      expect(mocks.websocket.serverSend).toHaveBeenCalledWith('LibraryCreate');
    });
  });

  describe('onLibraryUpdate', () => {
    it('should relay the event to other servers', () => {
      sut.onLibraryUpdate();
      expect(mocks.websocket.serverSend).toHaveBeenCalledWith('LibraryUpdate');
    });
  });

  describe('onLibraryDelete', () => {
    it('should relay the event to other servers', () => {
      sut.onLibraryDelete();
      expect(mocks.websocket.serverSend).toHaveBeenCalledWith('LibraryDelete');
    });
  });

  describe('onConfigValidateEvent', () => {
    it('validates smtp config when enabling smtp', async () => {
      const oldConfig = configs.smtpDisabled;
      const newConfig = configs.smtpEnabled;

      mocks.email.verifySmtp.mockResolvedValue(true);
      await expect(sut.onConfigValidate({ oldConfig, newConfig })).resolves.not.toThrow();
      expect(mocks.email.verifySmtp).toHaveBeenCalledWith(newConfig.notifications.smtp.transport);
    });

    it('validates smtp config when transport changes', async () => {
      const oldConfig = configs.smtpEnabled;
      const newConfig = configs.smtpTransport;

      mocks.email.verifySmtp.mockResolvedValue(true);
      await expect(sut.onConfigValidate({ oldConfig, newConfig })).resolves.not.toThrow();
      expect(mocks.email.verifySmtp).toHaveBeenCalledWith(newConfig.notifications.smtp.transport);
    });

    it('skips smtp validation when there are no changes', async () => {
      const oldConfig = { ...configs.smtpEnabled };
      const newConfig = { ...configs.smtpEnabled };

      await expect(sut.onConfigValidate({ oldConfig, newConfig })).resolves.not.toThrow();
      expect(mocks.email.verifySmtp).not.toHaveBeenCalled();
    });

    it('skips smtp validation with DTO when there are no changes', async () => {
      const oldConfig = { ...configs.smtpEnabled };
      const newConfig = configs.smtpEnabled as AdminConfigDto;

      await expect(sut.onConfigValidate({ oldConfig, newConfig })).resolves.not.toThrow();
      expect(mocks.email.verifySmtp).not.toHaveBeenCalled();
    });

    it('skips smtp validation when smtp is disabled', async () => {
      const oldConfig = { ...configs.smtpEnabled };
      const newConfig = { ...configs.smtpDisabled };

      await expect(sut.onConfigValidate({ oldConfig, newConfig })).resolves.not.toThrow();
      expect(mocks.email.verifySmtp).not.toHaveBeenCalled();
    });

    it('should fail if smtp configuration is invalid', async () => {
      const oldConfig = configs.smtpDisabled;
      const newConfig = configs.smtpEnabled;

      mocks.email.verifySmtp.mockRejectedValue(new Error('Failed validating smtp'));
      await expect(sut.onConfigValidate({ oldConfig, newConfig })).rejects.toBeInstanceOf(Error);
    });
  });

  describe('onAssetHide', () => {
    it('should send connected clients an event', () => {
      sut.onAssetHide({ assetId: 'asset-id', userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_hidden', 'user-id', 'asset-id');
    });
  });

  describe('onAssetShow', () => {
    it('should queue the generate thumbnail job', async () => {
      await sut.onAssetShow({ assetId: 'asset-id', userId: 'user-id' });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetGenerateThumbnails,
        data: { id: 'asset-id', notify: true },
      });
    });
  });

  describe('onUserSignupEvent', () => {
    it('skips when notify is false', async () => {
      await sut.onUserSignup({ id: '', notify: false });
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it('should queue notify signup event if notify is true', async () => {
      await sut.onUserSignup({ id: '', notify: true });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.NotifyUserSignup,
        data: { id: '', password: undefined },
      });
    });
  });

  describe('onAlbumUpdateEvent', () => {
    it('should send a websocket event to every user and queue notify jobs for recipients', async () => {
      await sut.onAlbumUpdate({ id: 'album', userIds: ['1', '42'], recipientIds: ['42'] });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_album_update', '1', 'album');
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_album_update', '42', 'album');
      expect(mocks.job.queue).toHaveBeenCalledExactlyOnceWith({
        name: JobName.NotifyAlbumUpdate,
        data: { id: 'album', recipientId: '42', delay: 300_000 },
      });
    });

    it('should not queue email jobs when there are no recipients', async () => {
      await sut.onAlbumUpdate({ id: 'album', userIds: ['1'], recipientIds: [] });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_album_update', '1', 'album');
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });
  });

  describe('onAlbumInviteEvent', () => {
    it('should queue notify album invite event', async () => {
      await sut.onAlbumInvite({ id: '', userId: '42', senderName: 'foo' });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.NotifyAlbumInvite,
        data: { id: '', recipientId: '42', senderName: 'foo' },
      });
    });
  });

  describe('onSessionDeleteEvent', () => {
    it('should send a on_session_delete client event', () => {
      vi.useFakeTimers();
      sut.onSessionDelete({ sessionId: 'id' });
      expect(mocks.websocket.clientSend).not.toHaveBeenCalled();

      vi.advanceTimersByTime(500);

      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_session_delete', 'id', 'id');
    });
  });

  describe('onAssetTrash', () => {
    it('should send connected clients an websocket', () => {
      sut.onAssetTrash({ assetId: 'asset-id', userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_trash', 'user-id', ['asset-id']);
    });
  });

  describe('onAssetDelete', () => {
    it('should send connected clients an event', () => {
      sut.onAssetDelete({ assetId: 'asset-id', userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_delete', 'user-id', 'asset-id');
    });
  });

  describe('onAssetsTrash', () => {
    it('should send connected clients an event', () => {
      sut.onAssetsTrash({ assetIds: ['asset-id'], userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_trash', 'user-id', ['asset-id']);
    });
  });

  describe('onAssetsRestore', () => {
    it('should send connected clients an event', () => {
      sut.onAssetsRestore({ assetIds: ['asset-id'], userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_restore', 'user-id', ['asset-id']);
    });
  });

  describe('onStackCreate', () => {
    it('should send connected clients an event', () => {
      sut.onStackCreate({ stackId: 'stack-id', userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_stack_update', 'user-id');
    });
  });

  describe('onStackUpdate', () => {
    it('should send connected clients an event', () => {
      sut.onStackUpdate({ stackId: 'stack-id', userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_stack_update', 'user-id');
    });
  });

  describe('onStackDelete', () => {
    it('should send connected clients an event', () => {
      sut.onStackDelete({ stackId: 'stack-id', userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_stack_update', 'user-id');
    });
  });

  describe('onStacksDelete', () => {
    it('should send connected clients an event', () => {
      sut.onStacksDelete({ stackIds: ['stack-id'], userId: 'user-id' });
      expect(mocks.websocket.clientSend).toHaveBeenCalledWith('on_asset_stack_update', 'user-id');
    });
  });

  describe('handleUserSignup', () => {
    it('should skip if user could not be found', async () => {
      await expect(sut.handleUserSignup({ id: '' })).resolves.toBe(JobStatus.Skipped);
    });

    it('should be successful', async () => {
      mocks.user.get.mockResolvedValue(userStub.admin);
      mocks.systemMetadata.get.mockResolvedValue({ server: {} });
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });

      await expect(sut.handleUserSignup({ id: '' })).resolves.toBe(JobStatus.Success);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.SendMail,
        data: expect.objectContaining({ subject: 'Welcome to sibred' }),
      });
    });
  });

  describe('handleAlbumInvite', () => {
    beforeEach(() => {
      // the recipient is still on the album when the job runs
      mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.access.album.checkSharedAlbumAccess.mockResolvedValue(new Set());
      mocks.access.family.checkPublishedAlbumAccess.mockImplementation((_, ids) => Promise.resolve(ids));
    });

    it('should skip if album could not be found', async () => {
      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Skipped,
      );
      expect(mocks.user.get).not.toHaveBeenCalled();
    });

    it('should skip if recipient could not be found', async () => {
      mocks.album.getById.mockResolvedValue(getForAlbum(AlbumFactory.create()));

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Skipped,
      );
      expect(mocks.job.queue).not.toHaveBeenCalled();
    });

    it('should skip if the recipient has email notifications disabled', async () => {
      mocks.album.getById.mockResolvedValue(getForAlbum(AlbumFactory.create()));
      mocks.user.get.mockResolvedValue({
        ...userStub.user1,
        metadata: [
          {
            key: UserMetadataKey.Preferences,
            value: { emailNotifications: { enabled: false, albumInvite: true } },
          },
        ],
      });
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Skipped,
      );
    });

    it('should skip if the recipient has email notifications for album invite disabled', async () => {
      mocks.album.getById.mockResolvedValue(getForAlbum(AlbumFactory.create()));
      mocks.user.get.mockResolvedValue({
        ...userStub.user1,
        metadata: [
          {
            key: UserMetadataKey.Preferences,
            value: { emailNotifications: { enabled: true, albumInvite: false } },
          },
        ],
      });
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Skipped,
      );
    });

    it('should send invite email', async () => {
      mocks.album.getById.mockResolvedValue(getForAlbum(AlbumFactory.create()));
      mocks.user.get.mockResolvedValue({
        ...userStub.user1,
        metadata: [
          {
            key: UserMetadataKey.Preferences,
            value: { emailNotifications: { enabled: true, albumInvite: true } },
          },
        ],
      });
      mocks.systemMetadata.get.mockResolvedValue({ server: {} });
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Success,
      );
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.SendMail,
        data: expect.objectContaining({ subject: expect.stringContaining('You have been added to a shared album') }),
      });
    });

    it('should send invite email without album thumbnail if thumbnail asset does not exist', async () => {
      const album = AlbumFactory.create({ albumThumbnailAssetId: newUuid() });
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue({
        ...userStub.user1,
        metadata: [
          {
            key: UserMetadataKey.Preferences,
            value: { emailNotifications: { enabled: true, albumInvite: true } },
          },
        ],
      });
      mocks.systemMetadata.get.mockResolvedValue({ server: {} });
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Success,
      );
      expect(mocks.assetJob.getAlbumThumbnailFiles).toHaveBeenCalledWith(
        album.albumThumbnailAssetId,
        AssetFileType.Thumbnail,
      );
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.SendMail,
        data: expect.objectContaining({
          subject: expect.stringContaining('You have been added to a shared album'),
          albumMail: { kind: 'album-invite', version: 2, albumId: album.id },
        }),
      });
    });

    it('should send invite email with album thumbnail as jpeg', async () => {
      const assetFile = AssetFileFactory.create({ type: AssetFileType.Thumbnail });
      const album = AlbumFactory.create({ albumThumbnailAssetId: assetFile.assetId });
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue({
        ...userStub.user1,
        metadata: [
          {
            key: UserMetadataKey.Preferences,
            value: { emailNotifications: { enabled: true, albumInvite: true } },
          },
        ],
      });
      mocks.systemMetadata.get.mockResolvedValue({ server: {} });
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([assetFile]);

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Success,
      );
      expect(mocks.assetJob.getAlbumThumbnailFiles).toHaveBeenCalledWith(
        album.albumThumbnailAssetId,
        AssetFileType.Thumbnail,
      );
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.SendMail,
        data: expect.objectContaining({
          subject: expect.stringContaining('You have been added to a shared album'),
          albumMail: { kind: 'album-invite', version: 2, albumId: album.id },
        }),
      });
    });

    it('should send invite email with album thumbnail and arbitrary extension', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Thumbnail }).build();
      const album = AlbumFactory.from({ albumThumbnailAssetId: asset.id })
        .asset(asset, (builder) => builder.exif())
        .build();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue({
        ...userStub.user1,
        metadata: [
          {
            key: UserMetadataKey.Preferences,
            value: { emailNotifications: { enabled: true, albumInvite: true } },
          },
        ],
      });
      mocks.systemMetadata.get.mockResolvedValue({ server: {} });
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([asset.files[0]]);

      await expect(sut.handleAlbumInvite({ id: '', recipientId: '', senderName: 'foo' })).resolves.toBe(
        JobStatus.Success,
      );
      expect(mocks.assetJob.getAlbumThumbnailFiles).toHaveBeenCalledWith(
        album.albumThumbnailAssetId,
        AssetFileType.Thumbnail,
      );
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.SendMail,
        data: expect.objectContaining({
          subject: expect.stringContaining('You have been added to a shared album'),
          albumMail: { kind: 'album-invite', version: 2, albumId: album.id },
        }),
      });
    });
  });

  describe('handleAlbumUpdate', () => {
    it('should skip if album could not be found', async () => {
      await expect(sut.handleAlbumUpdate({ id: '', recipientId: '1' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.user.get).not.toHaveBeenCalled();
    });

    it('should skip if owner could not be found', async () => {
      mocks.album.getById.mockResolvedValue(getForAlbum(AlbumFactory.from().owner({ id: 'non-existent' }).build()));

      await expect(sut.handleAlbumUpdate({ id: '', recipientId: '1' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.systemMetadata.get).not.toHaveBeenCalled();
    });

    it('should reach a member of the family through an album published to it, with no album row', async () => {
      const user = UserFactory.create();
      const album = AlbumFactory.create();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue(user);
      mocks.access.family.checkPublishedAlbumAccess.mockResolvedValue(new Set([album.id]));
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

      await sut.handleAlbumUpdate({ id: album.id, recipientId: user.id });
      // the cover is repaired (a trashed or Hidden one replaced) before it is read
      expect(mocks.album.updateThumbnails).toHaveBeenCalled();
      expect(mocks.access.family.checkPublishedAlbumAccess).toHaveBeenCalledWith(user.id, new Set([album.id]));
      expect(mocks.notification.create).toHaveBeenCalled();
    });

    it('should skip someone with no album row and no published album', async () => {
      const user = UserFactory.create();
      const album = AlbumFactory.create();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue(user);

      await expect(sut.handleAlbumUpdate({ id: album.id, recipientId: user.id })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.notification.create).not.toHaveBeenCalled();
    });

    it('should skip recipient that could not be looked up', async () => {
      const album = AlbumFactory.from().albumUser({ userId: 'non-existent' }).build();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

      await sut.handleAlbumUpdate({ id: '', recipientId: 'non-existent' });
      expect(mocks.user.get).toHaveBeenCalledWith('non-existent', { withDeleted: false });
      expect(mocks.email.renderEmail).not.toHaveBeenCalled();
    });

    it('should skip recipient with disabled email notifications', async () => {
      const user = UserFactory.from()
        .metadata({
          key: UserMetadataKey.Preferences,
          value: { emailNotifications: { enabled: false, albumUpdate: true } },
        })
        .build();
      const album = AlbumFactory.from().albumUser({ userId: user.id }).build();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue(user);
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

      await sut.handleAlbumUpdate({ id: '', recipientId: user.id });
      expect(mocks.user.get).toHaveBeenCalledWith(user.id, { withDeleted: false });
      expect(mocks.email.renderEmail).not.toHaveBeenCalled();
    });

    it('should skip recipient with disabled email notifications for the album update event', async () => {
      const user = UserFactory.from()
        .metadata({
          key: UserMetadataKey.Preferences,
          value: { emailNotifications: { enabled: true, albumUpdate: false } },
        })
        .build();
      const album = AlbumFactory.from().albumUser({ userId: user.id }).build();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue(user);
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

      await sut.handleAlbumUpdate({ id: '', recipientId: user.id });
      expect(mocks.user.get).toHaveBeenCalledWith(user.id, { withDeleted: false });
      expect(mocks.email.renderEmail).not.toHaveBeenCalled();
    });

    it('should send email', async () => {
      const user = UserFactory.create();
      const album = AlbumFactory.from().albumUser({ userId: user.id }).build();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue(user);
      mocks.notification.create.mockResolvedValue(notificationStub.albumEvent);
      mocks.email.renderEmail.mockResolvedValue({ html: '', text: '' });
      mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

      mocks.access.album.checkSharedAlbumAccess.mockResolvedValue(new Set(['']));

      await sut.handleAlbumUpdate({ id: '', recipientId: user.id });
      expect(mocks.user.get).toHaveBeenCalledWith(user.id, { withDeleted: false });
      expect(mocks.email.renderEmail).toHaveBeenCalled();
      expect(mocks.job.queue).toHaveBeenCalled();
    });

    it('should skip a recipient who is no longer on the album when the job runs', async () => {
      // family fork: the album was made private (or they left) during the job's delay
      const user = UserFactory.create();
      const album = AlbumFactory.from().albumUser({ userId: user.id }).build();
      mocks.album.getById.mockResolvedValue(getForAlbum(album));
      mocks.user.get.mockResolvedValue(user);
      mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.access.album.checkSharedAlbumAccess.mockResolvedValue(new Set());

      await expect(sut.handleAlbumUpdate({ id: 'album-1', recipientId: user.id })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.notification.create).not.toHaveBeenCalled();
      expect(mocks.email.renderEmail).not.toHaveBeenCalled();
    });

    it('should add new recipients for new images if job is already queued', async () => {
      await sut.onAlbumUpdate({ id: '1', userIds: ['2'], recipientIds: ['2'] });
      expect(mocks.job.removeJob).toHaveBeenCalledWith(JobName.NotifyAlbumUpdate, '1/2');
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.NotifyAlbumUpdate,
        data: {
          id: '1',
          delay: 300_000,
          recipientId: '2',
        },
      });
    });
  });

  describe('handleSendEmail', () => {
    it('should skip if smtp notifications are disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue({ notifications: { smtp: { enabled: false } } });
      await expect(sut.handleSendEmail({ html: '', subject: '', text: '', to: '' })).resolves.toBe(JobStatus.Skipped);
    });

    it('should send mail successfully', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        notifications: { smtp: { enabled: true, from: 'test@immich.app' } },
      });
      mocks.email.sendEmail.mockResolvedValue({ messageId: '', response: '' });

      await expect(sut.handleSendEmail({ html: '', subject: '', text: '', to: '' })).resolves.toBe(JobStatus.Success);
      expect(mocks.email.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ replyTo: 'test@immich.app' }));
    });

    it('should send mail with replyTo successfully', async () => {
      mocks.systemMetadata.get.mockResolvedValue({
        notifications: { smtp: { enabled: true, from: 'test@immich.app', replyTo: 'demo@immich.app' } },
      });
      mocks.email.sendEmail.mockResolvedValue({ messageId: '', response: '' });

      await expect(sut.handleSendEmail({ html: '', subject: '', text: '', to: '' })).resolves.toBe(JobStatus.Success);
      expect(mocks.email.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ replyTo: 'demo@immich.app' }));
    });

    describe('an album mail', () => {
      const job = {
        recipientId: 'r',
        html: '',
        subject: '',
        text: '',
        to: '',
        albumMail: { kind: 'album-update' as const, version: 2 as const, albumId: 'a' },
      };
      const smtp = () => {
        mocks.systemMetadata.get.mockResolvedValue({
          notifications: { smtp: { enabled: true, from: 'test@immich.app' } },
        });
        mocks.email.sendEmail.mockResolvedValue({ messageId: '', response: '' });
      };
      const access = (published: boolean) => {
        mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set());
        mocks.access.album.checkSharedAlbumAccess.mockResolvedValue(new Set());
        mocks.access.family.checkPublishedAlbumAccess.mockResolvedValue(new Set(published ? ['a'] : []));
        mocks.album.getById.mockResolvedValue(
          getForAlbum(AlbumFactory.create({ id: 'a', albumThumbnailAssetId: 'c' })),
        );
      };

      it('is dropped when the album stopped being the recipient’s while the mail waited', async () => {
        smtp();
        access(false);

        await expect(sut.handleSendEmail(job)).resolves.toBe(JobStatus.Skipped);
        expect(mocks.email.sendEmail).not.toHaveBeenCalled();
      });

      it('is dropped when the recipient was removed from the family after it was queued', async () => {
        process.env.IMMICH_FAMILY_ENABLED = 'true';
        try {
          smtp();
          access(true);
          mocks.family.isSignInLocked.mockResolvedValue(true);

          await expect(sut.handleSendEmail(job)).resolves.toBe(JobStatus.Skipped);
          expect(mocks.email.sendEmail).not.toHaveBeenCalled();
          expect(mocks.assetJob.getAlbumThumbnailFiles).not.toHaveBeenCalled();
        } finally {
          delete process.env.IMMICH_FAMILY_ENABLED;
        }
      });

      it('attaches the cover that is eligible at sending time', async () => {
        smtp();
        access(true);
        const file = AssetFileFactory.create({ type: AssetFileType.Thumbnail });
        mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([file]);

        await expect(sut.handleSendEmail(job)).resolves.toBe(JobStatus.Success);
        // the cover is read from the album now, not from the job
        expect(mocks.assetJob.getAlbumThumbnailFiles).toHaveBeenCalledWith('c', AssetFileType.Thumbnail);
        expect(mocks.email.sendEmail).toHaveBeenCalledWith(
          expect.objectContaining({ imageAttachments: [expect.objectContaining({ path: file.path })] }),
        );
      });

      it('sends no image when the cover was trashed or hidden after the mail was queued', async () => {
        smtp();
        access(true);
        mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

        await expect(sut.handleSendEmail(job)).resolves.toBe(JobStatus.Success);
        expect(mocks.email.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ imageAttachments: undefined }));
      });

      it('is dropped for a coverless album that went private while it waited', async () => {
        smtp();
        access(false);
        mocks.album.getById.mockResolvedValue(
          getForAlbum(AlbumFactory.create({ id: 'a', albumThumbnailAssetId: null })),
        );

        await expect(sut.handleSendEmail(job)).resolves.toBe(JobStatus.Skipped);
        expect(mocks.email.sendEmail).not.toHaveBeenCalled();
      });

      it('discards a legacy mail that stored an attachment path', async () => {
        smtp();
        access(true);

        await expect(
          sut.handleSendEmail({
            ...job,
            imageAttachments: [{ filename: 'album-thumbnail.jpg', path: '/thumbs/x.jpg', cid: 'album-thumbnail' }],
          }),
        ).resolves.toBe(JobStatus.Skipped);
        expect(mocks.email.sendEmail).not.toHaveBeenCalled();
      });

      it('discards album mail written by an older build, tagged or not, and still sends signup mail', async () => {
        smtp();
        access(true);
        const legacy = { recipientId: 'r', html: '', text: '', to: '' };

        for (const old of [
          { ...legacy, subject: 'New media has been added to an album - Trip' },
          { ...legacy, subject: 'You have been added to a shared album - Trip' },
          { ...legacy, subject: 'x', albumCover: { albumId: 'a', assetId: 'c' } },
          { ...legacy, subject: 'x', albumId: 'a' },
          { ...legacy, subject: 'x', imageAttachments: [{ filename: 'f.jpg', path: '/p.jpg', cid: 'c' }] },
          {
            ...legacy,
            subject: 'New media has been added to an album - Trip',
            albumMail: { kind: 'album-update', version: 1, albumId: 'a' },
          },
        ]) {
          await expect(sut.handleSendEmail(old as never)).resolves.toBe(JobStatus.Skipped);
        }
        expect(mocks.email.sendEmail).not.toHaveBeenCalled();

        await expect(sut.handleSendEmail({ ...legacy, subject: 'Welcome to sibred' })).resolves.toBe(JobStatus.Success);
        expect(mocks.email.sendEmail).toHaveBeenCalledTimes(1);
      });

      it('resolves the current cover, not the one at writing time', async () => {
        smtp();
        access(true);
        mocks.album.getById.mockResolvedValue(
          getForAlbum(AlbumFactory.create({ id: 'a', albumThumbnailAssetId: 'new' })),
        );
        mocks.assetJob.getAlbumThumbnailFiles.mockResolvedValue([]);

        await sut.handleSendEmail(job);
        expect(mocks.assetJob.getAlbumThumbnailFiles).toHaveBeenCalledWith('new', AssetFileType.Thumbnail);
      });

      it('does not store or broadcast an invitation revoked while the job waited', async () => {
        mocks.album.getById.mockResolvedValue(getForAlbum(AlbumFactory.create({ id: 'a' })));
        mocks.user.get.mockResolvedValue(userStub.user1);
        mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set());
        mocks.access.album.checkSharedAlbumAccess.mockResolvedValue(new Set());
        mocks.access.family.checkPublishedAlbumAccess.mockResolvedValue(new Set());

        await expect(sut.handleAlbumInvite({ id: 'a', recipientId: 'r', senderName: 'x' })).resolves.toBe(
          JobStatus.Skipped,
        );
        expect(mocks.notification.create).not.toHaveBeenCalled();
        expect(mocks.websocket.clientSend).not.toHaveBeenCalled();
      });

      it('asks nothing of the album for a removed member who still holds an Editor row, on every path', async () => {
        process.env.IMMICH_FAMILY_ENABLED = 'true';
        try {
          smtp();
          const album = getForAlbum(AlbumFactory.create({ id: 'a' }));
          mocks.album.getById.mockResolvedValue(album);
          mocks.user.get.mockResolvedValue(userStub.user1);
          mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set());
          mocks.access.album.checkSharedAlbumAccess.mockResolvedValue(new Set(['a']));
          mocks.family.isSignInLocked.mockResolvedValue(true);

          await expect(sut.handleAlbumInvite({ id: 'a', recipientId: 'r', senderName: 'x' })).resolves.toBe(
            JobStatus.Skipped,
          );
          await expect(sut.handleAlbumUpdate({ id: 'a', recipientId: 'r' })).resolves.toBe(JobStatus.Skipped);
          await expect(sut.handleSendEmail(job)).resolves.toBe(JobStatus.Skipped);
          expect(mocks.access.album.checkSharedAlbumAccess).not.toHaveBeenCalled();
          expect(mocks.notification.create).not.toHaveBeenCalled();
          expect(mocks.email.sendEmail).not.toHaveBeenCalled();
        } finally {
          delete process.env.IMMICH_FAMILY_ENABLED;
        }
      });
    });
  });
  describe('onAssetMetadataExtracted', () => {
    it('should not name a motion file its readers can not read in the update sent to the tabs', async () => {
      process.env.IMMICH_FAMILY_ENABLED = 'true';
      try {
        const asset = AssetFactory.create({ livePhotoVideoId: 'motion-1' });
        mocks.asset.getByIdsWithAllRelationsButStacks.mockResolvedValue([asset] as never);
        mocks.family.getUnreadableMotionFiles.mockResolvedValue(new Map([['motion-1', 'someone-else']]));

        await sut.onAssetMetadataExtracted({ assetId: asset.id, userId: 'user-1', source: 'sidecar-write' });

        expect(mocks.websocket.clientSend).toHaveBeenCalledWith(
          'on_asset_update',
          'user-1',
          expect.objectContaining({ id: asset.id, livePhotoVideoId: null }),
        );
      } finally {
        delete process.env.IMMICH_FAMILY_ENABLED;
      }
    });
  });
});
