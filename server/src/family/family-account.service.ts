import { Injectable } from '@nestjs/common';
import { StorageCore } from 'src/cores/storage.core.js';
import { JobName, StorageFolder } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';

/**
Delete Account on a family server (and Administration's user delete) keeps the person's uploads with the family: the
purge job calls this instead of deleting the user, their folders and their photos. See
`FamilyRepository.closeAccount` for what is kept and what goes.
*/
@Injectable()
export class FamilyAccountService extends BaseService {
  /**
  Closes the account of a family member. Returns false for an account that belongs to no family (nothing is done:
  stock deletion applies); true once it is closed (or was already), when the caller must not delete anything.
  */
  async closeAccount(user: { id: string }): Promise<boolean> {
    const closed = await this.familyRepository.closeAccount(user.id);
    if (!closed) {
      return false;
    }

    // open pages of an account that was still signed in (Administration deleted a current member) go to sign-in
    try {
      for (const sessionId of closed.sessionIds) {
        this.websocketRepository.clientSend('on_session_delete', sessionId, sessionId);
      }
      this.websocketRepository.disconnectUser(user.id);
    } catch (error) {
      this.logger.warn(`Could not sign out the open pages of closed account ${user.id}: ${error}`);
    }

    // Locked photos (only from before the family existed) are not the family's: delete them with their files
    if (closed.lockedAssetIds.length > 0) {
      await this.jobRepository.queueAll(
        closed.lockedAssetIds.map((id) => ({ name: JobName.AssetDelete, data: { id, deleteOnDisk: true } })),
      );
    }

    // only their profile picture is theirs to take away; their library, upload, thumbnail and encoded-video
    // folders hold the photos the family keeps
    const profile = StorageCore.getFolderLocation(StorageFolder.Profile, user.id);
    this.logger.warn(`Removing the profile picture of closed account ${user.id}: ${profile}`);
    await this.storageRepository.unlinkDir(profile, { recursive: true, force: true });

    this.logger.log(
      `Closed account ${user.id}: uploads, faces and published albums stay with the family` +
        (closed.successorId ? ` (albums now with ${closed.successorId})` : ''),
    );
    return true;
  }
}
