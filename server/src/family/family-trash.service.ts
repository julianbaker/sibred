import { Injectable } from '@nestjs/common';
import { BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { TrashResponseDto } from 'src/dtos/trash.dto.js';
import { JobName } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { requireFamilyWriter } from 'src/utils/access.js';

/**
family fork: delete chosen photos from your trash for good. Stock clients do this with a forced asset delete, which
erases any photo you own, trashed or not, so a photo recovered on another device between the choice and the
confirm was lost; and Empty Trash deletes whatever is in the trash by then, not what was confirmed (P164).
*/
@Injectable()
export class FamilyTrashService extends BaseService {
  async deleteAssets(auth: AuthDto, dto: BulkIdsDto): Promise<TrashResponseDto> {
    // deleting for good is for writers (as emptying the trash, see TrashService.empty)
    await requireFamilyWriter(this.accessRepository, auth);
    const count = await this.familyRepository.emptyTrashAssets(auth.user.id, dto.ids);
    if (count > 0) {
      await this.jobRepository.queue({ name: JobName.AssetEmptyTrash, data: {} });
    }
    return { count };
  }
}
