import { ArrayMaxSize, IsArray, IsBoolean, IsUUID } from 'class-validator';
import { CREATE_THROTTLE, UPLOAD_THROTTLE } from '../common/throttle';
import { Throttle } from '@nestjs/throttler';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { AdminRole } from '@wavehub/shared-types';
import type { Request } from 'express';
import { viewerKey } from '../common/viewer-key';
import { CoachesService, MAX_COACH_VIDEO_BYTES } from './coaches.service';
import { ApplyCoachDto } from './dto/apply-coach.dto';
import { RejectCoachDto } from './dto/reject-coach.dto';
import { BrowseCoachesDto } from './dto/browse-coaches.dto';
import { UpdateCoachProfileDto } from './dto/update-coach-profile.dto';
import { AdminCreateCoachDto } from './dto/admin-coach.dto';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserId } from '../auth/current-user.decorator';
import { AdminGuard } from '../admin/admin-role.guard';
import { RequireAdminRole } from '../admin/require-admin-role.decorator';
import { CurrentAdminRole } from '../admin/current-admin-role.decorator';
import { AdminAuditService } from '../admin/admin-audit.service';
import { EdgeCache, EDGE_CACHE_SHORT } from '../common/edge-cache';

// Roles per SPECIFICATION.md §5.13's per-role Coach Management CAN lists — Operation Lead
// (§5.13.2: "approve/reject coach verification"), Main Administrator (§5.13.3: same wording),
// Marketplace & Coaching Ops Manager (§5.13.4: "approve/reject verification, grant/remove
// verification badge, ... temp suspend, restore coaching"). Super Admin passes any admin-guarded
// route implicitly (see backend/src/admin/CLAUDE.md), not listed here.
export const COACH_MANAGEMENT_ROLES = [AdminRole.OperationLead, AdminRole.MainAdministrator, AdminRole.MarketplaceCoachingOpsManager];
// Intro videos: byte-sniffed MP4/WebM, 5MB (multer limit + the service check).
const VIDEO_UPLOAD = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_COACH_VIDEO_BYTES } });

class SetCoachFeaturedDto {
  @IsBoolean()
  isFeatured: boolean;
}

// The featured coaches in their home-page order, first to last.
class SetCoachHomeOrderDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('4', { each: true })
  ids: string[];
}

@Controller()
export class CoachesController {
  constructor(
    private readonly coaches: CoachesService,
    private readonly audit: AdminAuditService,
  ) {}

  @Post('coaches/apply')
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard)
  apply(@CurrentUserId() userId: string, @Body() dto: ApplyCoachDto) {
    return this.coaches.apply(userId, dto);
  }

  @Get('coaches/mine')
  @UseGuards(AuthGuard)
  findMine(@CurrentUserId() userId: string) {
    return this.coaches.findMine(userId);
  }

  @Get('coaches/mine/profile')
  @UseGuards(AuthGuard)
  getMyProfile(@CurrentUserId() userId: string) {
    return this.coaches.getMyProfile(userId);
  }

  @Patch('coaches/mine/profile')
  @UseGuards(AuthGuard)
  updateMyProfile(@CurrentUserId() userId: string, @Body() dto: UpdateCoachProfileDto) {
    return this.coaches.updateMyProfile(userId, dto);
  }

  @Post('coaches/mine/video')
  @HttpCode(HttpStatus.OK)
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(AuthGuard)
  @UseInterceptors(VIDEO_UPLOAD)
  setMyVideo(@CurrentUserId() userId: string, @UploadedFile() file: Express.Multer.File) {
    return this.coaches.setMyVideo(userId, file);
  }

  @Delete('coaches/mine/video')
  @UseGuards(AuthGuard)
  clearMyVideo(@CurrentUserId() userId: string) {
    return this.coaches.clearMyVideo(userId);
  }

  // --- Admin: add / edit coaches (Coach Management roles, audit-logged) ---

  @Post('admin/coaches')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async adminCreate(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Body() dto: AdminCreateCoachDto) {
    const coach = await this.coaches.adminCreate(dto);
    await this.audit.log({ adminId, adminRole, action: 'coach.create', entityType: 'coach', entityId: coach.id, metadata: { username: coach.username } });
    return coach;
  }

  @Get('admin/coaches/:id/profile')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  adminGetProfile(@Param('id') id: string) {
    return this.coaches.adminGetProfile(id);
  }

  @Patch('admin/coaches/:id/profile')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async adminUpdate(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id') id: string, @Body() dto: UpdateCoachProfileDto) {
    const profile = await this.coaches.adminUpdate(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'coach.update', entityType: 'coach', entityId: id, metadata: { fields: Object.keys(dto).join(',') } });
    return profile;
  }

  @Post('admin/coaches/:id/video')
  @HttpCode(HttpStatus.OK)
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  @UseInterceptors(VIDEO_UPLOAD)
  async adminSetVideo(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    await this.coaches.adminCoachExists(id);
    const result = await this.coaches.setVideo(id, file);
    await this.audit.log({ adminId, adminRole, action: 'coach.set_video', entityType: 'coach', entityId: id });
    return result;
  }

  @Delete('admin/coaches/:id/video')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async adminClearVideo(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id') id: string) {
    await this.coaches.adminCoachExists(id);
    const result = await this.coaches.clearVideo(id);
    await this.audit.log({ adminId, adminRole, action: 'coach.clear_video', entityType: 'coach', entityId: id });
    return result;
  }

  @Get('me/coach-favorites/ids')
  @UseGuards(AuthGuard)
  favoriteIds(@CurrentUserId() userId: string) {
    return this.coaches.favoriteIds(userId);
  }

  @EdgeCache(EDGE_CACHE_SHORT)
  @Get('coaches')
  browse(@Query() query: BrowseCoachesDto) {
    return this.coaches.browseVerified(query);
  }

  // Admin-only — MUST stay registered before `coaches/:id` below, same Express
  // registration-order gotcha documented in backend/src/listings/CLAUDE.md's `pending-review` note.
  @Get('coaches/pending-verification')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  listPendingVerification() {
    return this.coaches.listPendingVerification();
  }

  @Get('coaches/all')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  listAll() {
    return this.coaches.listAll();
  }

  @Get('coaches/:id')
  findOne(@Param('id') id: string, @Req() req: Request) {
    return this.coaches.findPublicById(id, viewerKey(req));
  }

  @Get('coaches/:id/reviews')
  listReviews(@Param('id') id: string) {
    return this.coaches.listReviews(id);
  }

  @Post('coaches/:id/favorite')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  addFavorite(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.coaches.addFavorite(userId, id);
  }

  @Delete('coaches/:id/favorite')
  @UseGuards(AuthGuard)
  removeFavorite(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.coaches.removeFavorite(userId, id);
  }

  @Post('coaches/:id/approve')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async approve(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id') id: string) {
    const coach = await this.coaches.approve(id);
    await this.audit.log({ adminId, adminRole, action: 'coach.approve', entityType: 'coach', entityId: id });
    return coach;
  }

  @Post('coaches/:id/reject')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async reject(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @Param('id') id: string,
    @Body() dto: RejectCoachDto,
  ) {
    const coach = await this.coaches.reject(id, dto.reason);
    await this.audit.log({
      adminId,
      adminRole,
      action: 'coach.reject',
      entityType: 'coach',
      entityId: id,
      metadata: { reason: dto.reason },
    });
    return coach;
  }

  @Post('coaches/:id/suspend')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async suspend(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id') id: string) {
    const coach = await this.coaches.suspend(id);
    await this.audit.log({ adminId, adminRole, action: 'coach.suspend', entityType: 'coach', entityId: id });
    return coach;
  }

  // Home page coach section (client feedback #2): staff choose who is featured. Audit-logged.
  @Post('admin/coaches/:id/featured')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async setFeatured(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetCoachFeaturedDto) {
    const coach = await this.coaches.setFeatured(id, dto.isFeatured);
    await this.audit.log({ adminId, adminRole, action: dto.isFeatured ? 'coach.feature' : 'coach.unfeature', entityType: 'coach', entityId: id });
    return coach;
  }

  // Home coach section order (staff): the featured coaches, first to last. Audit-logged.
  @Post('admin/coach-home-order')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async setHomeOrder(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Body() dto: SetCoachHomeOrderDto) {
    const coaches = await this.coaches.setHomeOrder(dto.ids);
    await this.audit.log({ adminId, adminRole, action: 'coach.home_order', entityType: 'coach', entityId: dto.ids[0] ?? 'none', metadata: { ids: dto.ids } });
    return coaches;
  }

  // Super Admin only: delete a coach — the profile row when there's no session history, otherwise
  // a removal that keeps the sessions (see CoachesService#adminDelete). The user account stays.
  // Audit-logged with who it was and which of the two happened.
  @Delete('admin/coaches/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole()
  async adminDelete(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id', ParseUUIDPipe) id: string) {
    const deleted = await this.coaches.adminDelete(id);
    await this.audit.log({ adminId, adminRole, action: deleted.outcome === 'deleted' ? 'coach.delete' : 'coach.remove', entityType: 'coach', entityId: id, metadata: deleted });
    return { ok: true, outcome: deleted.outcome };
  }

  @Post('coaches/:id/restore')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...COACH_MANAGEMENT_ROLES)
  async restore(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Param('id') id: string) {
    const coach = await this.coaches.restore(id);
    await this.audit.log({ adminId, adminRole, action: 'coach.restore', entityType: 'coach', entityId: id });
    return coach;
  }
}
