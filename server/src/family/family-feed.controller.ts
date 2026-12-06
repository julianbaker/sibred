import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Endpoint, HistoryBuilder } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { ApiTag } from 'src/enum.js';
import {
  FamilyFeedPhotosQueryDto,
  FamilyFeedPhotosResponseDto,
  FamilyFeedQueryDto,
  FamilyFeedResponseDto,
} from 'src/family/family-feed.dto.js';
import { FamilyFeedService } from 'src/family/family-feed.service.js';
import { Auth, Authenticated } from 'src/middleware/auth.guard.js';

@ApiTags(ApiTag.Family)
@Controller('family/feed')
export class FamilyFeedController {
  constructor(private service: FamilyFeedService) {}

  @Get()
  @Authenticated()
  @Endpoint({
    summary: 'Get the family feed',
    description:
      'Everyone’s recent activity, yours included, newest first: uploads grouped by person (today by upload session, earlier days by day) and comments on photos you can see, one post per photo per day. Every member, viewers too.',
    history: new HistoryBuilder().added('v3.4.2'),
  })
  getFamilyFeed(@Auth() auth: AuthDto, @Query() dto: FamilyFeedQueryDto): Promise<FamilyFeedResponseDto> {
    return this.service.getFeed(auth, dto);
  }

  @Get('photos')
  @Authenticated()
  @Endpoint({
    summary: 'Get every photo of a feed item',
    description:
      'All the photos of one photos item in the feed (the feed names at most 50), newest first: pass the item’s `userId`, `startedAt` as `from` and `createdAt` as `to`. Every member, viewers too.',
    history: new HistoryBuilder().added('v3.4.2'),
  })
  getFamilyFeedPhotos(
    @Auth() auth: AuthDto,
    @Query() dto: FamilyFeedPhotosQueryDto,
  ): Promise<FamilyFeedPhotosResponseDto> {
    return this.service.getFeedPhotos(auth, dto);
  }
}
