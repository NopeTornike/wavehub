import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards, UseInterceptors, UploadedFile } from '@nestjs/common';
import { VerifiedEmailGuard } from '../auth/verified-email.guard';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { TOURNAMENT_MANAGEMENT_ROLES, TournamentsService } from './tournaments.service';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { UpdateTournamentDto } from './dto/update-tournament.dto';
import { BrowseTournamentsDto } from './dto/browse-tournaments.dto';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserId } from '../auth/current-user.decorator';
import { AdminGuard } from '../admin/admin-role.guard';
import { RequireAdminRole } from '../admin/require-admin-role.decorator';
import { CurrentAdminRole } from '../admin/current-admin-role.decorator';
import { AdminAuditService } from '../admin/admin-audit.service';
import { assertGameInScope, CurrentStaffScope, scopeGameIds, type StaffScope } from '../admin/staff-scope';
import { Throttle } from '@nestjs/throttler';
import { CREATE_THROTTLE, LOOKUP_THROTTLE, UPLOAD_THROTTLE } from '../common/throttle';
import { RegisterSoloDto, RegisterTeamDto } from './dto/register-team.dto';
import { PlayerLookupDto } from './dto/player-lookup.dto';
import { TeamStatusDto } from './dto/team-status.dto';
import { AutoGroupsDto, BrMatchesDto, MatchDto, MatchResultsDto, MatchRoomDto, RoundRobinDto, TeamGroupDto } from './dto/match.dto';
import { LeaderboardEntryDto, LeaderboardQueryDto, LeaderboardVisibilityDto, RankingQueryDto } from './dto/leaderboard.dto';
import { TournamentLeaderboardService } from './tournament-leaderboard.service';
import { EdgeCache, EDGE_CACHE_SHORT } from '../common/edge-cache';

// Same trio as backend/src/coaching/coaches.controller.ts's COACH_MANAGEMENT_ROLES — tournaments
// aren't in SPECIFICATION.md at all (genuinely new scope, see LAUNCH_PLAN.md §2b), so there's no
// spec section to read a role list from; reused the closest existing precedent (a
// marketplace-adjacent, admin-curated content/event type) rather than inventing a new permission.

@Controller()
export class TournamentsController {
  constructor(
    private readonly tournaments: TournamentsService,
    private readonly audit: AdminAuditService,
    private readonly leaderboard: TournamentLeaderboardService,
  ) {}

  @EdgeCache(EDGE_CACHE_SHORT)
  @Get('tournaments')
  browse(@Query() query: BrowseTournamentsDto) {
    return this.tournaments.browse(query);
  }

  // Must stay registered before GET tournaments/:id — same Express route-ordering gotcha
  // documented in backend/src/listings/CLAUDE.md's `pending-review` note.
  @Get('tournaments/mine')
  @UseGuards(AuthGuard)
  listMine(@CurrentUserId() userId: string) {
    return this.tournaments.listMyRegisteredIds(userId);
  }

  // A captain checks a teammate's WaveHub account (username or id) before registering. Throttled
  // like other lookups — usernames are public, but this shouldn't be a bulk enumeration endpoint.
  @Get('tournaments/player-lookup')
  @Throttle(LOOKUP_THROTTLE)
  @UseGuards(AuthGuard)
  lookupPlayer(@Query() query: PlayerLookupDto) {
    return this.tournaments.lookupPlayer(query.q);
  }

  // The hand-entered leaderboard (owner 2026-11-10); `visible: false` when staff hid it.
  // Registered before GET tournaments/:id.
  @EdgeCache(EDGE_CACHE_SHORT)
  @Get('tournaments/leaderboard')
  publicLeaderboard(@Query() query: LeaderboardQueryDto) {
    return this.leaderboard.publicBoard(query.gameId);
  }

  // The Tournament Ranking page (owner 2026-11-19): top 10 players or teams.
  @EdgeCache(EDGE_CACHE_SHORT)
  @Get('tournaments/ranking')
  ranking(@Query() query: RankingQueryDto) {
    return this.leaderboard.ranking(query.kind, query.gameId);
  }

  @Get('tournaments/:id')
  findOne(@Param('id') id: string) {
    return this.tournaments.findPublicById(id);
  }

  @Get('tournaments/:id/teams')
  listTeams(@Param('id') id: string) {
    return this.tournaments.listTeams(id);
  }

  @Get('tournaments/:id/matches')
  listMatches(@Param('id') id: string) {
    return this.tournaments.listMatches(id);
  }

  @Get('tournaments/:id/matches/:matchId')
  getMatch(@Param('id') id: string, @Param('matchId') matchId: string) {
    return this.tournaments.getMatch(id, matchId);
  }

  // Solo tournaments (teamSize 1).
  @Post('tournaments/:id/register')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  register(@CurrentUserId() userId: string, @Param('id') id: string, @Body() dto: RegisterSoloDto) {
    return this.tournaments.register(id, userId, dto);
  }

  // Squad tournaments: the caller becomes the team captain.
  @Post('tournaments/:id/teams')
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  registerTeam(@CurrentUserId() userId: string, @Param('id') id: string, @Body() dto: RegisterTeamDto) {
    return this.tournaments.registerTeam(id, userId, dto);
  }

  @Post('tournaments/:id/teams/mine/logo')
  @HttpCode(HttpStatus.OK)
  @Throttle(UPLOAD_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } }))
  setMyTeamLogo(@CurrentUserId() userId: string, @Param('id') id: string, @UploadedFile() file: Express.Multer.File) {
    return this.tournaments.setMyTeamLogo(id, userId, file);
  }

  @Post('tournaments/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  withdraw(@CurrentUserId() userId: string, @Param('id') id: string) {
    return this.tournaments.withdraw(id, userId);
  }

  // Paid entry (owner 2026-12-04): the captain pays a team's outstanding entry fee.
  @Post('tournaments/:id/teams/mine/pay')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  @UseGuards(AuthGuard, VerifiedEmailGuard)
  payEntry(@CurrentUserId() userId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.tournaments.payEntry(id, userId);
  }

  // The caller's unpaid entry fees as captain (the login reminder).
  @Get('me/tournament-payments')
  @UseGuards(AuthGuard)
  myTournamentPayments(@CurrentUserId() userId: string) {
    return this.tournaments.myPaymentsDue(userId);
  }

  // The caller's registrations (with team) and their teams' matches — My Tournaments / Hub.
  @Get('me/tournaments')
  @UseGuards(AuthGuard)
  myTournaments(@CurrentUserId() userId: string) {
    return this.tournaments.myTournaments(userId);
  }

  @Get('me/tournament-matches')
  @UseGuards(AuthGuard)
  myMatches(@CurrentUserId() userId: string) {
    return this.tournaments.myMatches(userId);
  }

  // The caller's game-room card for one of their matches (players of a verified team only).
  @Get('me/tournament-matches/:matchId/room')
  @UseGuards(AuthGuard)
  myMatchRoom(@CurrentUserId() userId: string, @Param('matchId', ParseUUIDPipe) matchId: string) {
    return this.tournaments.myMatchRoom(userId, matchId);
  }

  // Staff list: every tournament including drafts (the public GET tournaments hides drafts).
  // --- Leaderboard (hand-entered, owner 2026-11-10). Registered before admin/tournaments/:id. ---

  @Get('admin/tournament-leaderboard')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  adminLeaderboard(@CurrentStaffScope() scope: StaffScope) {
    return this.leaderboard.adminList(scope);
  }

  @Post('admin/tournament-leaderboard')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async addLeaderboardEntry(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Body() dto: LeaderboardEntryDto) {
    const entry = await this.leaderboard.save(scope, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.leaderboard_add', entityType: 'tournament_leaderboard_entry', entityId: entry.id, metadata: { ...dto } });
    return entry;
  }

  @Post('admin/tournament-leaderboard/visibility')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async leaderboardVisibility(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @Body() dto: LeaderboardVisibilityDto) {
    const result = await this.leaderboard.setVisible(dto.visible);
    await this.audit.log({ adminId, adminRole, action: 'tournament.leaderboard_visibility', entityType: 'platform_settings', entityId: 'features', metadata: { visible: dto.visible } });
    return result;
  }

  @Post('admin/tournament-leaderboard/:entryId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async updateLeaderboardEntry(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('entryId', ParseUUIDPipe) entryId: string, @Body() dto: LeaderboardEntryDto) {
    const entry = await this.leaderboard.save(scope, dto, entryId);
    await this.audit.log({ adminId, adminRole, action: 'tournament.leaderboard_update', entityType: 'tournament_leaderboard_entry', entityId: entryId, metadata: { ...dto } });
    return entry;
  }

  @Post('admin/tournament-leaderboard/:entryId/logo')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  @Throttle(UPLOAD_THROTTLE)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } }))
  async leaderboardLogo(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('entryId', ParseUUIDPipe) entryId: string, @UploadedFile() file: Express.Multer.File) {
    const entry = await this.leaderboard.setLogo(scope, entryId, file);
    await this.audit.log({ adminId, adminRole, action: 'tournament.leaderboard_logo', entityType: 'tournament_leaderboard_entry', entityId: entryId });
    return entry;
  }

  @Delete('admin/tournament-leaderboard/:entryId')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async removeLeaderboardEntry(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('entryId', ParseUUIDPipe) entryId: string) {
    const result = await this.leaderboard.remove(scope, entryId);
    await this.audit.log({ adminId, adminRole, action: 'tournament.leaderboard_delete', entityType: 'tournament_leaderboard_entry', entityId: entryId });
    return result;
  }

  @Get('admin/tournaments')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  adminBrowse(@Query() query: BrowseTournamentsDto, @CurrentStaffScope() scope: StaffScope) {
    return this.tournaments.browse(query, true, scopeGameIds(scope, 'tournaments'));
  }

  @Get('admin/tournaments/:id/matches')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async adminListMatches(@Param('id') id: string, @CurrentStaffScope() scope: StaffScope) {
    await this.tournaments.assertTournamentInScope(id, scope);
    return this.tournaments.adminListMatches(id);
  }

  @Post('admin/tournaments')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async create(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Body() dto: CreateTournamentDto) {
    assertGameInScope(scope, 'tournaments', dto.gameId);
    const tournament = await this.tournaments.create(dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.create', entityType: 'tournament', entityId: tournament.id });
    return tournament;
  }

  @Post('admin/tournaments/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async update(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id') id: string,
    @Body() dto: UpdateTournamentDto,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    if (dto.gameId) assertGameInScope(scope, 'tournaments', dto.gameId);
    const tournament = await this.tournaments.update(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.update', entityType: 'tournament', entityId: id, metadata: dto as Record<string, unknown> });
    return tournament;
  }

  @Post('admin/tournaments/:id/cover')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }))
  async setCover(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const tournament = await this.tournaments.setCoverImage(id, file);
    await this.audit.log({ adminId, adminRole, action: 'tournament.set_cover', entityType: 'tournament', entityId: id });
    return tournament;
  }

  @Get('admin/tournaments/:id/teams')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async adminListTeams(@Param('id') id: string, @CurrentStaffScope() scope: StaffScope) {
    await this.tournaments.assertTournamentInScope(id, scope);
    return this.tournaments.adminListTeams(id);
  }

  @Post('admin/tournaments/:id/teams/:teamId/status')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async setTeamStatus(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id') id: string,
    @Param('teamId') teamId: string,
    @Body() dto: TeamStatusDto,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const team = await this.tournaments.adminSetTeamStatus(id, teamId, dto.status);
    await this.audit.log({ adminId, adminRole, action: 'tournament.team_status', entityType: 'tournament_team', entityId: teamId, metadata: { tournamentId: id, status: dto.status } });
    return team;
  }

  @Post('admin/tournaments/:id/matches')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async createMatch(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('id') id: string, @Body() dto: MatchDto) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const match = await this.tournaments.adminCreateMatch(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.match_create', entityType: 'tournament_match', entityId: match.id, metadata: { tournamentId: id } });
    return match;
  }

  // Every pairing of the chosen teams as group matches in one go (owner 2026-11-10).
  @Post('admin/tournaments/:id/matches/round-robin')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async roundRobin(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RoundRobinDto) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const result = await this.tournaments.adminRoundRobin(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.round_robin', entityType: 'tournament', entityId: id, metadata: { group: dto.groupName, teams: dto.teamIds.length, created: result.created } });
    return result;
  }

  // --- Battle royale (owner 2026-11-14) ---

  // N matches for one group / semifinal / final.
  @Post('admin/tournaments/:id/matches/battle-royale')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async brMatches(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('id', ParseUUIDPipe) id: string, @Body() dto: BrMatchesDto) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const result = await this.tournaments.adminBrMatches(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.br_matches', entityType: 'tournament', entityId: id, metadata: { stage: dto.stage, group: dto.groupName ?? null, created: result.created } });
    return result;
  }

  // Placement + kills per team; points computed server-side.
  @Post('admin/tournaments/:id/matches/:matchId/results')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async setResults(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('matchId', ParseUUIDPipe) matchId: string,
    @Body() dto: MatchResultsDto,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const match = await this.tournaments.adminSetResults(id, matchId, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.match_results', entityType: 'tournament_match', entityId: matchId, metadata: { tournamentId: id, teams: dto.results.length, complete: !!dto.complete } });
    return match;
  }

  @Post('admin/tournaments/:id/teams/:teamId/group')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async setTeamGroup(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('teamId', ParseUUIDPipe) teamId: string,
    @Body() dto: TeamGroupDto,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const team = await this.tournaments.adminSetTeamGroup(id, teamId, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.team_group', entityType: 'tournament_team', entityId: teamId, metadata: { tournamentId: id, group: team.groupName } });
    return team;
  }

  @Post('admin/tournaments/:id/groups/auto')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async autoGroups(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AutoGroupsDto) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const result = await this.tournaments.adminAutoGroups(id, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.auto_groups', entityType: 'tournament', entityId: id, metadata: { groups: dto.groups, reset: !!dto.reset, assigned: result.assigned } });
    return result;
  }

  @Post('admin/tournaments/:id/matches/:matchId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async updateMatch(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id') id: string,
    @Param('matchId') matchId: string,
    @Body() dto: MatchDto,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const match = await this.tournaments.adminUpdateMatch(id, matchId, dto);
    await this.audit.log({ adminId, adminRole, action: 'tournament.match_update', entityType: 'tournament_match', entityId: matchId, metadata: { tournamentId: id } });
    return match;
  }

  // Open / lock each team's game room and type its details. Audited without the secrets themselves.
  @Post('admin/tournaments/:id/matches/:matchId/room')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async setRoom(
    @CurrentUserId() adminId: string,
    @CurrentAdminRole() adminRole: string,
    @CurrentStaffScope() scope: StaffScope,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('matchId', ParseUUIDPipe) matchId: string,
    @Body() dto: MatchRoomDto,
  ) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const match = await this.tournaments.adminSetRoom(id, matchId, dto);
    await this.audit.log({
      adminId,
      adminRole,
      action: 'tournament.match_room',
      entityType: 'tournament_match',
      entityId: matchId,
      metadata: { tournamentId: id, aOpen: match.room.a?.open ?? false, bOpen: match.room.b?.open ?? false },
    });
    return match;
  }

  @Delete('admin/tournaments/:id/matches/:matchId')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async deleteMatch(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('id') id: string, @Param('matchId') matchId: string) {
    await this.tournaments.assertTournamentInScope(id, scope);
    const result = await this.tournaments.adminDeleteMatch(id, matchId);
    await this.audit.log({ adminId, adminRole, action: 'tournament.match_delete', entityType: 'tournament_match', entityId: matchId, metadata: { tournamentId: id } });
    return result;
  }

  @Delete('admin/tournaments/:id')
  @UseGuards(AuthGuard, AdminGuard)
  @RequireAdminRole(...TOURNAMENT_MANAGEMENT_ROLES)
  async remove(@CurrentUserId() adminId: string, @CurrentAdminRole() adminRole: string, @CurrentStaffScope() scope: StaffScope, @Param('id') id: string) {
    await this.tournaments.assertTournamentInScope(id, scope);
    await this.tournaments.delete(id);
    await this.audit.log({ adminId, adminRole, action: 'tournament.delete', entityType: 'tournament', entityId: id });
    return { ok: true };
  }
}
