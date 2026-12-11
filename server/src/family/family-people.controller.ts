import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag } from 'src/enum.js';
import {
  FamilyAssetPersonResponseDto,
  FamilyCommentCreateDto,
  FamilyCommentResponseDto,
  FamilyLikesResponseDto,
  FamilyPersonCoverDto,
  FamilyPersonCreateDto,
  FamilyPersonResponseDto,
  FamilyPersonUpdateDto,
  FamilyRelationCreateDto,
  FamilyRelationResponseDto,
  FamilyRelativeCreateDto,
  FamilyRelativeCreatedDto,
  FamilyRelativeResponseDto,
  FamilyRelativesQueryDto,
} from 'src/family/family-people.dto.js';
import { FamilyPeopleService } from 'src/family/family-people.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';
import { UUIDParamDto } from 'src/validation.js';

const added = () => new HistoryBuilder().added('v3.4.2');

@ApiTags(ApiTag.Family)
@Controller('family')
export class FamilyPeopleController {
  constructor(private service: FamilyPeopleService) {}

  @Get('people')
  @Authenticated()
  @Endpoint({
    summary: 'List family people',
    description: 'Everyone in the family tree, with photos or not.',
    history: added(),
  })
  getFamilyPeople(@Auth() auth: AuthDto): Promise<FamilyPersonResponseDto[]> {
    return this.service.getAll(auth);
  }

  @Post('people')
  @Authenticated()
  @Endpoint({
    summary: 'Add a person',
    description: 'Someone with no photos yet, such as an ancestor.',
    history: added(),
  })
  createFamilyPerson(@Auth() auth: AuthDto, @Body() dto: FamilyPersonCreateDto): Promise<FamilyPersonResponseDto> {
    return this.service.create(auth, dto);
  }

  @Get('people/:id')
  @Authenticated()
  @Endpoint({
    summary: 'Get a family person',
    description: 'Name, dates, bio and how they relate to you.',
    history: added(),
  })
  getFamilyPerson(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyPersonResponseDto> {
    return this.service.get(auth, id);
  }

  @Put('people/:id')
  @Authenticated()
  @Endpoint({
    summary: 'Update a family person',
    description: 'Name, dates, gender, bio, or "this is me". Shared with the whole family.',
    history: added(),
  })
  updateFamilyPerson(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyPersonUpdateDto,
  ): Promise<FamilyPersonResponseDto> {
    return this.service.update(auth, id, dto);
  }

  @Post('people/:id/relatives')
  @Authenticated()
  @Endpoint({
    summary: 'Add a relative',
    description:
      'A father, mother, parent, partner, child, sibling, pet or (for a pet) owner: someone in the family or a new person, checked against the family rules and recorded in one go.',
    history: added(),
  })
  addFamilyRelative(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyRelativeCreateDto,
  ): Promise<FamilyRelativeCreatedDto> {
    return this.service.addRelative(auth, id, dto);
  }

  @Put('people/:id/cover')
  @Authenticated()
  @Endpoint({
    summary: "Choose a family person's key photo",
    description: 'Their face in this photo becomes their picture, for everyone in the family.',
    history: added(),
  })
  setFamilyPersonCover(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyPersonCoverDto,
  ): Promise<FamilyPersonResponseDto> {
    return this.service.setCover(auth, id, dto);
  }

  @Get('people/:id/relatives')
  @Authenticated()
  @Endpoint({
    summary: 'Get a person’s relatives',
    description: 'Everyone related to this person and how, e.g. their children or grandparents.',
    history: added(),
  })
  getFamilyRelatives(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Query() dto: FamilyRelativesQueryDto,
  ): Promise<FamilyRelativeResponseDto[]> {
    return this.service.getRelatives(auth, id, dto);
  }

  @Get('relations')
  @Authenticated()
  @Endpoint({ summary: 'List relations', description: 'Every stored relation in the family tree.', history: added() })
  getFamilyRelations(@Auth() auth: AuthDto): Promise<FamilyRelationResponseDto[]> {
    return this.service.getRelations(auth);
  }

  @Post('relations')
  @Authenticated()
  @Endpoint({
    summary: 'Add a relation',
    description: 'Parent, spouse, sibling, godparent, friend or custom.',
    history: added(),
  })
  createFamilyRelation(
    @Auth() auth: AuthDto,
    @Body() dto: FamilyRelationCreateDto,
  ): Promise<FamilyRelationResponseDto> {
    return this.service.createRelation(auth, dto);
  }

  @Delete('relations/:id')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({ summary: 'Remove a relation', description: 'Remove a stored relation.', history: added() })
  deleteFamilyRelation(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.deleteRelation(auth, id);
  }

  @Get('assets/:id/people')
  @Authenticated()
  @Endpoint({
    summary: 'People in a photo',
    description: 'Who is in the photo, their age when it was taken, and how they relate to you.',
    history: added(),
  })
  getFamilyAssetPeople(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyAssetPersonResponseDto[]> {
    return this.service.getAssetPeople(auth, id);
  }

  @Get('assets/:id/comments')
  @Authenticated()
  @Endpoint({ summary: 'Comments on a photo', description: 'Family comments, oldest first.', history: added() })
  getFamilyComments(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyCommentResponseDto[]> {
    return this.service.getComments(auth, id);
  }

  @Post('assets/:id/comments')
  @Authenticated()
  @Endpoint({ summary: 'Comment on a photo', description: 'Add a family comment to a photo.', history: added() })
  createFamilyComment(
    @Auth() auth: AuthDto,
    @Param() { id }: UUIDParamDto,
    @Body() dto: FamilyCommentCreateDto,
  ): Promise<FamilyCommentResponseDto> {
    return this.service.createComment(auth, id, dto);
  }

  @Get('assets/:id/likes')
  @Authenticated()
  @Endpoint({
    summary: 'Likes on a photo',
    description: 'How many people liked the photo, and whether you did. Likes are anonymous.',
    history: added(),
  })
  getFamilyLikes(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyLikesResponseDto> {
    return this.service.getLikes(auth, id);
  }

  @Put('assets/:id/like')
  @Authenticated()
  @Endpoint({
    summary: 'Like a photo',
    description: 'Like a family photo; liking it again changes nothing.',
    history: added(),
  })
  likeFamilyAsset(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyLikesResponseDto> {
    return this.service.like(auth, id);
  }

  @Delete('assets/:id/like')
  @Authenticated()
  @Endpoint({ summary: 'Unlike a photo', description: 'Take back your like.', history: added() })
  unlikeFamilyAsset(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<FamilyLikesResponseDto> {
    return this.service.unlike(auth, id);
  }

  @Delete('comments/:id')
  @Authenticated()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Delete a comment',
    description: 'The author or a family admin can delete it.',
    history: added(),
  })
  deleteFamilyComment(@Auth() auth: AuthDto, @Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.deleteComment(auth, id);
  }
}
