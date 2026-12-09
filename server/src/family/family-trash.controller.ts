import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import { BulkIdsDto } from 'src/dtos/asset-ids.response.dto.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { TrashResponseDto } from 'src/dtos/trash.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import { FamilyTrashService } from 'src/family/family-trash.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags(ApiTag.Family)
@Controller('family/trash')
export class FamilyTrashController {
  constructor(private service: FamilyTrashService) {}

  @Post('delete')
  @Authenticated({ permission: Permission.AssetDelete })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Delete trashed assets',
    description:
      'Permanently delete the given assets from your trash. Only your own assets that are still in the trash are deleted; any other id is left alone. Returns how many were deleted. Not for viewers.',
    history: new HistoryBuilder().added('v3.4.2'),
  })
  deleteFamilyTrashAssets(@Auth() auth: AuthDto, @Body() dto: BulkIdsDto): Promise<TrashResponseDto> {
    return this.service.deleteAssets(auth, dto);
  }
}
