import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserId } from '../auth/current-user.decorator';
import { VerifiedEmailGuard } from '../auth/verified-email.guard';
import { CREATE_THROTTLE, LOOKUP_THROTTLE, MESSAGE_THROTTLE, UPLOAD_THROTTLE } from '../common/throttle';
import {
  TeamFinderInviteDto,
  TeamFinderListQueryDto,
  TeamFinderMatchDto,
  TeamFinderMessageDto,
  TeamFinderProfileDto,
  TeamFinderRegisterDto,
  TeamFinderSquadDto,
  TeamFinderTeamDto,
} from './dto/team-finder.dto';
import { TeamFinderService } from './team-finder.service';

// CS2 Team Finder (owner 2026-11-22). Everything except the stats needs a session; lists show no
// Discord (only teammates see each other's), and Steam ID64 only to its owner.
@Controller('team-finder')
export class TeamFinderController {
  constructor(private readonly finder: TeamFinderService) {}

  @Get('stats')
  stats() {
    return this.finder.stats();
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@CurrentUserId() userId: string) {
    return this.finder.me(userId);
  }

  @Post('profile')
  @HttpCode(HttpStatus.OK)
  @Throttle(LOOKUP_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  saveProfile(@CurrentUserId() userId: string, @Body() dto: TeamFinderProfileDto) {
    return this.finder.saveProfile(userId, dto);
  }

  @Post('profile/refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle(LOOKUP_THROTTLE)
  @UseGuards(AuthGuard)
  refresh(@CurrentUserId() userId: string) {
    return this.finder.refresh(userId);
  }

  @Get('players')
  @UseGuards(AuthGuard)
  players(@CurrentUserId() userId: string, @Query() query: TeamFinderListQueryDto) {
    return this.finder.listPlayers(userId, query);
  }

  @Get('teams')
  @UseGuards(AuthGuard)
  teams(@CurrentUserId() userId: string, @Query() query: TeamFinderListQueryDto) {
    return this.finder.listTeams(userId, query);
  }

  @Get('teams/:id')
  @UseGuards(AuthGuard)
  team(@CurrentUserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.finder.getTeam(userId, id);
  }

  @Post('match')
  @HttpCode(HttpStatus.OK)
  @Throttle(LOOKUP_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  match(@CurrentUserId() userId: string, @Body() dto: TeamFinderMatchDto) {
    return this.finder.suggest(userId, dto.skip ?? []);
  }

  @Post('match/squad')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  squad(@CurrentUserId() userId: string, @Body() dto: TeamFinderSquadDto) {
    return this.finder.acceptSquad(userId, dto.name, dto.userIds);
  }

  @Post('team')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  createTeam(@CurrentUserId() userId: string, @Body() dto: TeamFinderTeamDto) {
    return this.finder.createTeam(userId, dto);
  }

  @Post('team/update')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  updateTeam(@CurrentUserId() userId: string, @Body() dto: TeamFinderTeamDto) {
    return this.finder.updateTeam(userId, dto);
  }

  @Post('team/logo')
  @HttpCode(HttpStatus.OK)
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(AuthGuard)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } }))
  logo(@CurrentUserId() userId: string, @UploadedFile() file: Express.Multer.File) {
    return this.finder.setLogo(userId, file);
  }

  @Post('team/leave')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  leave(@CurrentUserId() userId: string) {
    return this.finder.leave(userId);
  }

  @Post('team/kick')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  kick(@CurrentUserId() userId: string, @Body() dto: TeamFinderInviteDto) {
    return this.finder.kick(userId, dto.userId);
  }

  @Post('team/invite')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  invite(@CurrentUserId() userId: string, @Body() dto: TeamFinderInviteDto) {
    return this.finder.invite(userId, dto.userId);
  }

  @Post('teams/:id/request')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  request(@CurrentUserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.finder.request(userId, id);
  }

  @Post('invites/:id/accept')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  accept(@CurrentUserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.finder.respond(userId, id, 'accept');
  }

  @Post('invites/:id/decline')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  decline(@CurrentUserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.finder.respond(userId, id, 'decline');
  }

  @Post('invites/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  cancel(@CurrentUserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.finder.respond(userId, id, 'cancel');
  }

  @Get('team/messages')
  @UseGuards(AuthGuard)
  messages(@CurrentUserId() userId: string) {
    return this.finder.listMessages(userId);
  }

  @Post('team/messages')
  @HttpCode(HttpStatus.OK)
  @Throttle(MESSAGE_THROTTLE)
  @UseGuards(AuthGuard)
  post(@CurrentUserId() userId: string, @Body() dto: TeamFinderMessageDto) {
    return this.finder.postMessage(userId, dto.body);
  }

  @Post('team/register')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  register(@CurrentUserId() userId: string, @Body() dto: TeamFinderRegisterDto) {
    return this.finder.registerTournament(userId, dto.tournamentId, { ageConsent: dto.ageConsent, rulesConsent: dto.rulesConsent });
  }
}
