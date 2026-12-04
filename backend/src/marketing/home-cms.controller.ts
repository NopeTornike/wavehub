import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { UPLOAD_THROTTLE } from '../common/throttle';
import { EdgeCache, EDGE_CACHE_SHORT } from '../common/edge-cache';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserId } from '../auth/current-user.decorator';
import { AdminGuard } from '../admin/admin-role.guard';
import { RequireAdminRole } from '../admin/require-admin-role.decorator';
import { CurrentAdminRole } from '../admin/current-admin-role.decorator';
import { AdminAuditService } from '../admin/admin-audit.service';
import { HomeCmsService } from './home-cms.service';
import { CONTENT_ROLES } from './marketing.controller';
import { CreateHomeCardDto, HomeCardOrderDto, HomeSectionsDto, UpdateHomeCardDto } from './dto/home-cms.dto';

const CARD_IMAGE = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

// Home page CMS (owner 2026-12-04): service picture cards + section switches. Content roles (Super
// Admin + Main Administrator, like banners); every change is audit-logged.
@Controller()
export class HomeCmsController {
  constructor(
    private readonly home: HomeCmsService,
    private readonly audit: AdminAuditService,
  ) {}

  @EdgeCache(EDGE_CACHE_SHORT)
  @Get('home/layout')
  layout() {
    return this.home.publicLayout();
  }

  @Get('admin/home')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  adminLayout() {
    return this.home.adminLayout();
  }

  @Post('admin/home/cards')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  async create(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Body() dto: CreateHomeCardDto) {
    const card = await this.home.createCard(dto);
    await this.audit.log({ adminId, adminRole, action: 'home_card.create', entityType: 'home_card', entityId: card.id, metadata: { title: card.title, linkUrl: card.linkUrl } });
    return card;
  }

  @Post('admin/home/cards/order')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  async order(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Body() dto: HomeCardOrderDto) {
    const cards = await this.home.reorder(dto);
    await this.audit.log({ adminId, adminRole, action: 'home_card.reorder', entityType: 'home_card', entityId: 'order', metadata: { ids: dto.ids } });
    return cards;
  }

  @Patch('admin/home/cards/:id')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  async update(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateHomeCardDto) {
    const card = await this.home.updateCard(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'home_card.update', entityType: 'home_card', entityId: id, metadata: { ...dto } });
    return card;
  }

  @Post('admin/home/cards/:id/image')
  @HttpCode(HttpStatus.OK)
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  @UseInterceptors(CARD_IMAGE)
  async image(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File | undefined) {
    const card = await this.home.setImage(id, file);
    await this.audit.log({ adminId, adminRole, action: 'home_card.set_image', entityType: 'home_card', entityId: id });
    return card;
  }

  @Delete('admin/home/cards/:id/image')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  async clearImage(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id', ParseUUIDPipe) id: string) {
    const card = await this.home.clearImage(id);
    await this.audit.log({ adminId, adminRole, action: 'home_card.clear_image', entityType: 'home_card', entityId: id });
    return card;
  }

  @Delete('admin/home/cards/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  async remove(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id', ParseUUIDPipe) id: string) {
    const deleted = await this.home.deleteCard(id);
    await this.audit.log({ adminId, adminRole, action: 'home_card.delete', entityType: 'home_card', entityId: id, metadata: deleted });
    return { ok: true };
  }

  @Post('admin/home/sections')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...CONTENT_ROLES)
  async sections(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Body() dto: HomeSectionsDto) {
    const sections = await this.home.setSections(dto);
    await this.audit.log({ adminId, adminRole, action: 'home_section.update', entityType: 'home_section', entityId: 'home', metadata: { sections: dto.sections } });
    return sections;
  }
}
