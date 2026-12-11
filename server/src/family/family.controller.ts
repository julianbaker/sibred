import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag, Permission } from 'src/enum.js';
import {
  FamilyBrandingResponseDto,
  FamilyCreateDto,
  FamilyHistoryQueryDto,
  FamilyHistoryResponseDto,
  FamilyLibraryPlaceDto,
  FamilyMemberCreateDto,
  FamilyMemberUpdateDto,
  FamilyResponseDto,
  FamilyUpdateDto,
} from 'src/family/family.dto.js';
import { FamilyService } from 'src/family/family.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { UUIDParamDto } from 'src/validation.js';

const added = () => new HistoryBuilder().added('v3.4.2');

@ApiTags(ApiTag.Family)
@Controller('family')
export class FamilyController {
  constructor(private service: FamilyService) {}

  @Get()
  @Authenticated()
  @Endpoint({
    summary: 'Get my family',
    description: 'The family the current user belongs to, with its members.',
    history: added(),
  })
  getMyFamily(@Auth() auth: AuthDto): Promise<FamilyResponseDto> {
    return this.service.getMyFamily(auth);
  }

  @Put()
  @Authenticated()
  @Endpoint({
    summary: 'Update the family',
    description: 'Family admins rename the family and set the website wordmark.',
    history: added(),
  })
  updateFamily(@Auth() auth: AuthDto, @Body() dto: FamilyUpdateDto): Promise<FamilyResponseDto> {
    return this.service.update(auth, dto);
  }

  @Get('branding')
  @Authenticated({ public: true })
  @Endpoint({
    summary: 'Get the website branding',
    description: 'The wordmark the website shows in place of a logo, including on the sign-in page.',
    history: added(),
  })
  getFamilyBranding(): Promise<FamilyBrandingResponseDto> {
    return this.service.getBranding();
  }

  @Post()
  @Authenticated()
  @Endpoint({
    summary: 'Create the family',
    description: 'A server admin creates the family from their own cluster group and becomes its first admin.',
    history: added(),
  })
  createFamily(@Auth() auth: AuthDto, @Body() dto: FamilyCreateDto): Promise<FamilyResponseDto> {
    return this.service.create(auth, dto);
  }

  @Post('members')
  @Authenticated()
  @Endpoint({
    summary: 'Add a family member',
    description: 'Add an existing user to the family (family admins only).',
    history: added(),
  })
  addFamilyMember(@Auth() auth: AuthDto, @Body() dto: FamilyMemberCreateDto): Promise<FamilyResponseDto> {
    return this.service.addMember(auth, dto);
  }

  @Put('members/:id')
  @Authenticated()
  @Endpoint({
    summary: 'Change a member role',
    description: 'Change the role of a family member (family admins only).',
    history: added(),
  })
  updateFamilyMember(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyMemberUpdateDto,
  ): Promise<FamilyResponseDto> {
    return this.service.updateMember(auth, id, dto);
  }

  @Delete('members/:id')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Remove a family member',
    description:
      'Remove a member from the family (family admins only). Their sign-in is locked and their sessions and API keys are revoked; their photos stay in the family. Not allowed for yourself, a server admin or the last family admin.',
    history: added(),
  })
  removeFamilyMember(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.removeMember(auth, id);
  }

  @Post('members/:id/restore')
  @Authenticated()
  @Endpoint({
    summary: 'Restore a removed member',
    description:
      'Bring a removed member back with the role they had; their sign-in works again with the same password. Cancels a pending account deletion (family admins only).',
    history: added(),
  })
  restoreFamilyMember(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyResponseDto> {
    return this.service.restoreMember(auth, id);
  }

  @Delete('members/:id/account')
  @Authenticated()
  @Endpoint({
    summary: 'Delete a removed member account',
    description:
      "Start Immich's delayed deletion of a removed member's account: the account and its photos are deleted after the server's delay (7 days by default). Until then Restore still works (family admins only).",
    history: added(),
  })
  deleteFamilyMemberAccount(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyResponseDto> {
    return this.service.deleteMemberAccount(auth, id);
  }

  @Get('history')
  @Authenticated()
  @Endpoint({
    summary: 'Get the family history',
    description: 'Who changed what, newest first (family admins only).',
    history: added(),
  })
  getFamilyHistory(@Auth() auth: AuthDto, @Query() dto: FamilyHistoryQueryDto): Promise<FamilyHistoryResponseDto[]> {
    return this.service.getHistory(auth, dto);
  }

  @Get('library/places')
  @Authenticated({ permission: Permission.AssetRead })
  @Endpoint({
    summary: 'Get the places of the Library',
    description:
      'Every city with a photo or video the Library shows (the whole family’s timeline, not archived, trashed or locked), one entry per city, state and country, so two cities of one name stay apart. Unlike `/search/cities` it counts videos and returns no asset.',
    history: added(),
  })
  getFamilyLibraryPlaces(@Auth() auth: AuthDto): Promise<FamilyLibraryPlaceDto[]> {
    return this.service.getLibraryPlaces(auth);
  }
}
