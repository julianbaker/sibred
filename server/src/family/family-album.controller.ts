import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import {
  FamilyAlbumEditorParamDto,
  FamilyAlbumEditorsDto,
  FamilyAlbumResponseDto,
  FamilyAlbumSummaryDto,
} from 'src/family/family-album.dto.js';
import { FamilyAlbumService } from 'src/family/family-album.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { UUIDParamDto } from 'src/validation.js';

const added = () => new HistoryBuilder().added('v3.4.2');

@ApiTags(ApiTag.Family)
@Controller('family/albums')
export class FamilyAlbumController {
  constructor(private service: FamilyAlbumService) {}

  @Get()
  @Authenticated({ permission: Permission.AlbumRead })
  @Endpoint({
    summary: 'List the family state of your albums',
    description:
      'Every album you own or are on: whether it is published to the family, whether you own it, and whether you can add photos.',
    history: added(),
  })
  getFamilyAlbums(@Auth() auth: AuthDto): Promise<FamilyAlbumSummaryDto[]> {
    return this.service.getAll(auth);
  }

  @Get(':id')
  @Authenticated({ permission: Permission.AlbumRead })
  @Endpoint({
    summary: 'Get the family state of an album',
    description:
      'Whether the album is published to the family, who edits it, and what you may do: add photos, remove any photo (the owner) or only the photos you added (`removableAssetIds`).',
    history: added(),
  })
  getFamilyAlbum(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyAlbumResponseDto> {
    return this.service.get(auth, id);
  }

  // family fork: who sees an album and who edits it is sharing, not album metadata: an API key that may rename
  // albums can't publish them or choose editors
  @Post(':id/publish')
  @Authenticated({ permission: Permission.AlbumShare })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Publish an album to the family',
    description:
      'Owner only. Everyone in the family gets the album as a viewer, except the members in `userIds`, who can also edit. Publishing a published album sets the editors.',
    history: added(),
  })
  publishFamilyAlbum(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyAlbumEditorsDto,
  ): Promise<FamilyAlbumResponseDto> {
    return this.service.publish(auth, id, dto);
  }

  @Post(':id/private')
  @Authenticated({ permission: Permission.AlbumShare })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Make an album private',
    description:
      'Owner only. Takes the album away from the rest of the family and removes its post from the feed. Photos others added stay in it.',
    history: added(),
  })
  makeFamilyAlbumPrivate(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyAlbumResponseDto> {
    return this.service.makePrivate(auth, id);
  }

  @Put(':id/editors')
  @Authenticated({ permission: Permission.AlbumUserUpdate })
  @Endpoint({
    summary: 'Choose who can edit an album',
    description:
      'Owner only, on a published album. Exactly the members in `userIds` can edit it (add photos, remove the ones they added, comment); every other member is a viewer.',
    history: added(),
  })
  setFamilyAlbumEditors(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyAlbumEditorsDto,
  ): Promise<FamilyAlbumResponseDto> {
    return this.service.setEditors(auth, id, dto);
  }

  @Post(':id/editors')
  @Authenticated({ permission: Permission.AlbumUserUpdate })
  @HttpCode(HttpStatus.OK)
  @Endpoint({
    summary: 'Add editors to an album',
    description: 'Owner only, on a published album. The members in `userIds` can edit it too; the other editors stay.',
    history: added(),
  })
  addFamilyAlbumEditors(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyAlbumEditorsDto,
  ): Promise<FamilyAlbumResponseDto> {
    return this.service.addEditors(auth, id, dto);
  }

  @Delete(':id/editors/:userId')
  @Authenticated({ permission: Permission.AlbumUserUpdate })
  @Endpoint({
    summary: 'Remove an editor from an album',
    description: 'Owner only, on a published album. The member can still see the album; the other editors stay.',
    history: added(),
  })
  removeFamilyAlbumEditor(
    @Auth() auth: AuthDto,
    @Param() { id, userId }: FamilyAlbumEditorParamDto,
  ): Promise<FamilyAlbumResponseDto> {
    return this.service.removeEditor(auth, id, userId);
  }
}
