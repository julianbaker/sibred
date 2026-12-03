import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { JobName } from 'src/enum.js';
import { FamilyAssetHistoryEntryDto, FamilyAssetHistoryRevertDto } from 'src/family/family-asset-history.dto.js';
import { fieldValues, fieldsOf, matchesCurrent } from 'src/family/family-asset-history.js';
import { FamilyHistoryAction, FamilyRole } from 'src/family/family.enum.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { BaseService } from 'src/services/base.service.js';
import { updateLockedColumns } from 'src/utils/database.js';

type Values = Record<string, unknown>;

/**
A photo's edit history: what family members changed (caption, date, place), for family admins and the
photo's owner only, and putting each change back.
*/
@Injectable()
export class FamilyAssetHistoryService extends BaseService {
  async list(auth: AuthDto, assetId: string): Promise<FamilyAssetHistoryEntryDto[]> {
    const { familyId } = await this.requireHistoryAccess(auth, assetId);
    const [rows, [snapshot]] = await Promise.all([
      this.familyRepository.getAssetHistory(familyId, assetId),
      this.familyRepository.getAssetSnapshots([assetId]),
    ]);

    return rows.flatMap((row) =>
      fieldsOf(row.before, row.after).map((field) => {
        const values = fieldValues(field, row.before, row.after)!;
        return {
          id: row.id,
          field,
          before: values.before,
          after: values.after,
          userId: row.userId,
          userName: row.userName,
          createdAt: row.createdAt,
          revertible: !!snapshot && matchesCurrent(values.after, snapshot),
        };
      }),
    );
  }

  async revert(auth: AuthDto, assetId: string, dto: FamilyAssetHistoryRevertDto): Promise<void> {
    const { familyId, role } = await this.requireHistoryAccess(auth, assetId);
    // changing the photo back is an edit like any other: a viewer who owns it still can't
    if (role === FamilyRole.Viewer) {
      throw new ForbiddenException('Viewers cannot change photos');
    }

    const entry = await this.familyRepository.getAssetHistoryEntry(familyId, assetId, dto.id);
    const values = entry && fieldValues(dto.field, entry.before, entry.after);
    if (!entry || !values) {
      throw new NotFoundException('Change not found');
    }

    const [current] = await this.familyRepository.getAssetSnapshots([assetId]);
    if (!current) {
      throw new NotFoundException('Photo not found');
    }
    // Someone changed it again since: putting the old value back would silently undo their change too, so
    // it is refused. The newer change is the one to change back first (the list marks which can be).
    if (!matchesCurrent(values.after, current)) {
      throw new ConflictException('This was changed again afterward. Change the newer edit back first.');
    }

    const restored = restoredColumns(values.before);
    await this.assetRepository.upsertExif({
      exif: updateLockedColumns({ assetId, ...restored }),
      lockedPropertiesBehavior: 'append',
    });
    await this.jobRepository.queue({ name: JobName.SidecarWrite, data: { id: assetId } });

    await this.familyRepository.addHistory({
      familyId,
      userId: auth.user.id,
      action: FamilyHistoryAction.AssetRevert,
      entityType: 'asset',
      entityId: assetId,
      before: pickCurrent(current, Object.keys(values.before)),
      after: values.before,
    });
  }

  /** Family admins and the photo's owner, for a photo the family still shares. Anything else is 403. */
  private async requireHistoryAccess(auth: AuthDto, assetId: string) {
    if (!isFamilyEnabled()) {
      throw new BadRequestException('Family features are not enabled on this server');
    }
    const membership = await this.familyRepository.getMembership(auth.user.id);
    const asset = membership && (await this.familyRepository.getSharedAssetOwner(membership.familyId, assetId));
    if (!membership || !asset || (membership.role !== FamilyRole.Admin && asset.ownerId !== auth.user.id)) {
      throw new ForbiddenException('Only a family admin or the photo’s owner can see its edit history');
    }
    return membership;
  }
}

/** The recorded values as columns: dates come back as dates. */
const restoredColumns = (values: Values) => ({
  ...values,
  ...(typeof values.dateTimeOriginal === 'string' ? { dateTimeOriginal: new Date(values.dateTimeOriginal) } : {}),
});

const pickCurrent = (snapshot: Values, keys: string[]) =>
  Object.fromEntries(
    keys.map((key) => [key, snapshot[key] instanceof Date ? (snapshot[key] as Date).toISOString() : snapshot[key]]),
  );
