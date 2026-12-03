import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag } from 'src/enum.js';
import { FamilyAssetHistoryEntryDto, FamilyAssetHistoryRevertDto } from 'src/family/family-asset-history.dto.js';
import { FamilyAssetHistoryService } from 'src/family/family-asset-history.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { UUIDParamDto } from 'src/validation.js';

const added = () => new HistoryBuilder().added('v3.4.2');

@ApiTags(ApiTag.Family)
@Controller('family/assets')
export class FamilyAssetHistoryController {
  constructor(private service: FamilyAssetHistoryService) {}

  @Get(':id/history')
  @Authenticated()
  @Endpoint({
    summary: 'Get a photo’s edit history',
    description:
      'What family members changed on this photo (caption, date, place), newest first. Family admins and the photo’s owner only.',
    history: added(),
  })
  getFamilyAssetHistory(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyAssetHistoryEntryDto[]> {
    return this.service.list(auth, id);
  }

  @Post(':id/history/revert')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Change an edit back',
    description:
      'Puts the value from before a recorded change back, and records that as a new change. Family admins and the photo’s owner only; refused with 409 when the photo has changed again since.',
    history: added(),
  })
  revertFamilyAssetHistory(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyAssetHistoryRevertDto,
  ): Promise<void> {
    return this.service.revert(auth, id, dto);
  }
}
