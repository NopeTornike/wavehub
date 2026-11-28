import { Controller, Get, Param } from '@nestjs/common';
import { ContentService } from './content.service';
import { EdgeCache, EDGE_CACHE_SHORT } from '../common/edge-cache';

// Public, unauthenticated — no guard. Only ever returns published pages (see
// ContentService.getPublishedBySlug).
@Controller('content')
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @EdgeCache(EDGE_CACHE_SHORT)
  @Get(':slug')
  getBySlug(@Param('slug') slug: string) {
    return this.content.getPublishedBySlug(slug);
  }
}
