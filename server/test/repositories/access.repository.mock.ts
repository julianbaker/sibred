import { Mocked, vitest } from 'vitest';
import { AccessRepository } from 'src/repositories/access.repository.js';
import type { RepositoryInterface } from 'src/types.js';

type IAccessRepository = { [K in keyof AccessRepository]: RepositoryInterface<AccessRepository[K]> };

export type IAccessRepositoryMock = {
  [K in keyof IAccessRepository]: Mocked<IAccessRepository[K]>;
};

export const newAccessRepositoryMock = (): IAccessRepositoryMock => {
  return {
    activity: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAlbumOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkCreateAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    clusterGroup: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkInviteAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    clusterGroupRequest: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkGroupAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    asset: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAlbumAccess: vitest.fn().mockResolvedValue(new Set()),
      checkSharedLinkAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    assetFile: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    album: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkSharedAlbumAccess: vitest.fn().mockResolvedValue(new Set()),
      checkSharedLinkAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    authDevice: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    duplicate: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    memory: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    notification: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    person: {
      checkFaceOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    passkey: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    session: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    stack: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    tag: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },

    family: {
      isViewer: vitest.fn().mockResolvedValue(false),
      isReadOnly: vitest.fn().mockResolvedValue(false),
      checkAssetReadAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAssetEditAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAssetTrashAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAssetShareAccess: vitest.fn().mockResolvedValue(new Set()),
      checkAssetFileReadAccess: vitest.fn().mockResolvedValue(new Set()),
      checkStackReadAccess: vitest.fn().mockResolvedValue(new Set()),
      restrictAlbumGrant: vitest
        .fn()
        .mockImplementation((_userId: string, granted: Set<string>) => Promise.resolve(granted)),
      checkTimelineReadAccess: vitest.fn().mockResolvedValue(new Set()),
      checkPublishedAlbumAccess: vitest.fn().mockResolvedValue(new Set()),
      checkFaceEditAccess: vitest.fn().mockResolvedValue(new Set()),
      getFamilyAlbumIds: vitest.fn().mockResolvedValue(new Set()),
      getPrivateFamilyAlbumIds: vitest.fn().mockResolvedValue(new Set()),
    },

    workflow: {
      checkOwnerAccess: vitest.fn().mockResolvedValue(new Set()),
    },
  };
};
