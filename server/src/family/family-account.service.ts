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

    await this.finishCleanup(user.id);

    this.logger.log(
      `Closed account ${user.id}: uploads, faces and published albums stay with the family` +
        (closed.successorId ? ` (albums now with ${closed.successorId})` : ''),
    );
    return true;
  }

  /**
  What closing leaves to do outside its transaction: Locked photos (only from before the family existed) are not the
  family's, so they are deleted with their files, and the profile picture's folder is the only one of theirs that
  goes. Safe to repeat; what is still undone stays findable (see `retryPendingCleanups`).
  */
  async finishCleanup(userId: string): Promise<void> {
    const locked = await this.familyRepository.getLockedAssetIdsOf(userId);
    if (locked.length > 0) {
      await this.jobRepository.queueAll(
        locked.map((id) => ({ name: JobName.AssetDelete, data: { id, deleteOnDisk: true } })),
      );
    }
    const profile = StorageCore.getFolderLocation(StorageFolder.Profile, userId);
    this.logger.warn(`Removing the profile picture of closed account ${userId}: ${profile}`);
    await this.storageRepository.unlinkDir(profile, { recursive: true, force: true });
    await this.familyRepository.markClosedProfileCleaned(userId);
  }

  /**
  An account whose deletion is pending that belongs to no family but has uploads (its join was cut short): it
  joins as a removed member and closes the normal way, so its uploads stay. False when there is nothing to do.
  */
  async closeUnattachedAccount(user: { id: string }): Promise<boolean> {
    const family = await this.familyRepository.getAnyFamily();
    if (!family || !(await this.familyRepository.hasUploads(user.id))) {
      return false;
    }
    if (!(await this.familyRepository.addRemovedMember(family.id, family.clusterGroupId, user.id))) {
      return false;
    }
    this.logger.warn(`Account ${user.id} belonged to no family but has uploads: joined as a removed member to close`);
    return this.closeAccount(user);
  }

  /** Finishes the cleanup of every closed account where it was cut short (called by the nightly user check). */
  async retryPendingCleanups(): Promise<void> {
    for (const userId of await this.familyRepository.getClosedAccountsPendingCleanup()) {
      try {
        await this.finishCleanup(userId);
      } catch (error) {
        this.logger.warn(`Could not finish the cleanup of closed account ${userId}, will retry: ${error}`);
      }
    }
  }
}
