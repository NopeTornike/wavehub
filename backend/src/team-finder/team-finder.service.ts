import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import { NotificationType, TEAM_FINDER_ROLES, TEAM_FINDER_SIZE, TEAM_FINDER_SLOTS, UserStatus } from '@wavehub/shared-types';
import type {
  PublicTournamentTeam,
  TeamFinderInvite,
  TeamFinderMe,
  TeamFinderMember,
  TeamFinderMessage,
  TeamFinderPlayer,
  TeamFinderProfile,
  TeamFinderRole,
  TeamFinderStats,
  TeamFinderSuggestion,
  TeamFinderTeam,
} from '@wavehub/shared-types';
import { User } from '../users/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { StorageService } from '../storage/storage.service';
import { TournamentsService } from '../tournaments/tournaments.service';
import { FaceitService, faceitNicknameFromUrl } from './faceit.service';
import {
  TeamFinderInviteEntity,
  TeamFinderMemberEntity,
  TeamFinderMessageEntity,
  TeamFinderProfileEntity,
  TeamFinderTeamEntity,
} from './team-finder.entities';
import type { TeamFinderProfileDto, TeamFinderTeamDto } from './dto/team-finder.dto';

const LINK = '/team-finder';
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// A suggested team is only offered when its average is this close to the player (see `distance`).
const TEAM_MATCH_LIMIT = 4;

type Uploaded = { buffer: Buffer; originalname: string; mimetype: string; size: number };

// How far apart two players (or a player and a team average) are: FACEIT level counts most, then
// ELO (when both are known), then experience on a log scale (2,000 vs 3,000 hours is close).
export function distance(
  a: { level: number | null; elo: number | null; hours: number },
  b: { level: number | null; elo: number | null; hours: number },
): number {
  const level = a.level != null && b.level != null ? Math.abs(a.level - b.level) : 2;
  const elo = a.elo != null && b.elo != null ? Math.abs(a.elo - b.elo) / 150 : 0;
  const hours = Math.abs(Math.log10(a.hours + 10) - Math.log10(b.hours + 10)) * 2;
  return level + elo + hours;
}

// Roles a team still needs, one entry per free slot (1 AWP, 1 IGL, 3 RIFLE minus who's there).
export function openRoles(memberRoles: TeamFinderRole[]): TeamFinderRole[] {
  const out: TeamFinderRole[] = [];
  for (const role of TEAM_FINDER_ROLES) {
    const free = TEAM_FINDER_SLOTS[role] - memberRoles.filter((r) => r === role).length;
    for (let i = 0; i < free; i += 1) out.push(role);
  }
  return out;
}

// The squad around `me`: for every free slot, the closest free player of that role.
export function pickSquad<T extends { userId: string; role: TeamFinderRole; level: number | null; elo: number | null; hours: number }>(
  me: T,
  pool: T[],
): T[] | null {
  const needed = openRoles([me.role]);
  const chosen: T[] = [];
  const left = pool.filter((p) => p.userId !== me.userId);
  for (const role of needed) {
    const candidates = left.filter((p) => p.role === role && !chosen.includes(p)).sort((x, y) => distance(me, x) - distance(me, y));
    if (!candidates[0]) return null;
    chosen.push(candidates[0]);
  }
  return chosen;
}

@Injectable()
export class TeamFinderService {
  private readonly logger = new Logger(TeamFinderService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(TeamFinderProfileEntity) private readonly profiles: Repository<TeamFinderProfileEntity>,
    @InjectRepository(TeamFinderTeamEntity) private readonly teams: Repository<TeamFinderTeamEntity>,
    @InjectRepository(TeamFinderMemberEntity) private readonly members: Repository<TeamFinderMemberEntity>,
    @InjectRepository(TeamFinderInviteEntity) private readonly invites: Repository<TeamFinderInviteEntity>,
    @InjectRepository(TeamFinderMessageEntity) private readonly messages: Repository<TeamFinderMessageEntity>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly faceit: FaceitService,
    private readonly storage: StorageService,
    private readonly tournaments: TournamentsService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  // ---------- projections ----------

  private async playersOf(userIds: string[], withDiscord = false): Promise<Map<string, TeamFinderPlayer>> {
    const out = new Map<string, TeamFinderPlayer>();
    if (!userIds.length) return out;
    const rows = await this.profiles.find({ where: { userId: In(userIds) }, relations: { user: true } });
    const memberships = await this.members.find({ where: { userId: In(userIds) } });
    const teamOf = new Map(memberships.map((m) => [m.userId, m.teamId]));
    for (const p of rows) {
      out.set(p.userId, {
        userId: p.userId,
        username: p.user.username,
        avatarUrl: p.user.avatarUrl ?? null,
        role: p.role,
        hours: p.hours,
        faceitNickname: p.faceitNickname,
        faceitUrl: p.faceitUrl,
        faceitLevel: p.faceitLevel,
        faceitElo: p.faceitVerified ? p.faceitElo : null,
        faceitVerified: p.faceitVerified,
        teamId: teamOf.get(p.userId) ?? null,
        ...(withDiscord ? { discord: p.discord } : {}),
      });
    }
    return out;
  }

  private toProfile(p: TeamFinderProfileEntity, user: User, teamId: string | null): TeamFinderProfile {
    return {
      userId: p.userId,
      username: user.username,
      avatarUrl: user.avatarUrl ?? null,
      role: p.role,
      hours: p.hours,
      faceitNickname: p.faceitNickname,
      faceitUrl: p.faceitUrl,
      faceitLevel: p.faceitLevel,
      faceitElo: p.faceitVerified ? p.faceitElo : null,
      faceitVerified: p.faceitVerified,
      teamId,
      steamId64: p.steamId64,
      discord: p.discord,
      checkedAt: p.checkedAt ? p.checkedAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
    };
  }

  // Discord is shown only to the team's own members.
  private async toTeams(rows: TeamFinderTeamEntity[], viewerId: string | null): Promise<TeamFinderTeam[]> {
    if (!rows.length) return [];
    const memberRows = await this.members.find({ where: { teamId: In(rows.map((t) => t.id)) }, order: { joinedAt: 'ASC' } });
    const viewerTeam = viewerId ? memberRows.find((m) => m.userId === viewerId)?.teamId ?? null : null;
    const players = await this.playersOf(memberRows.map((m) => m.userId), true);
    const captains = await this.users.find({ where: { id: In(rows.map((t) => t.captainId)) }, select: { id: true, username: true } });
    const captainName = new Map(captains.map((u) => [u.id, u.username]));
    return rows.map((team) => {
      const mine = memberRows.filter((m) => m.teamId === team.id);
      const list: TeamFinderMember[] = [];
      for (const m of mine) {
        const p = players.get(m.userId);
        if (!p) continue;
        list.push({
          ...p,
          role: m.role,
          discord: viewerTeam === team.id ? p.discord ?? null : undefined,
          isCaptain: m.userId === team.captainId,
          joinedAt: m.joinedAt.toISOString(),
        });
      }
      list.sort((a, b) => Number(b.isCaptain) - Number(a.isCaptain));
      for (const member of list) if (member.discord === undefined) delete member.discord;
      const levels = list.map((m) => m.faceitLevel).filter((v): v is number => v != null);
      const elos = list.map((m) => m.faceitElo).filter((v): v is number => v != null);
      return {
        id: team.id,
        name: team.name,
        tag: team.tag,
        description: team.description,
        logoUrl: team.logoUrl,
        captainUsername: captainName.get(team.captainId) ?? '',
        levelMin: team.levelMin,
        levelMax: team.levelMax,
        trainingTime: team.trainingTime,
        status: team.status,
        members: list,
        openRoles: openRoles(mine.map((m) => m.role)),
        avgLevel: levels.length ? Math.round((levels.reduce((s, v) => s + v, 0) / levels.length) * 10) / 10 : null,
        avgElo: elos.length ? Math.round(elos.reduce((s, v) => s + v, 0) / elos.length) : null,
        totalHours: list.reduce((s, m) => s + m.hours, 0),
        createdAt: team.createdAt.toISOString(),
      };
    });
  }

  private async toInvites(rows: TeamFinderInviteEntity[], viewerId: string): Promise<TeamFinderInvite[]> {
    if (!rows.length) return [];
    const teamRows = await this.teams.find({ where: { id: In([...new Set(rows.map((r) => r.teamId))]) } });
    const teams = new Map((await this.toTeams(teamRows, viewerId)).map((t) => [t.id, t]));
    const players = await this.playersOf(rows.map((r) => r.userId));
    return rows
      .filter((r) => teams.has(r.teamId) && players.has(r.userId))
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        status: r.status,
        team: teams.get(r.teamId)!,
        player: players.get(r.userId)!,
        createdAt: r.createdAt.toISOString(),
      }));
  }

  // ---------- reads ----------

  async me(userId: string): Promise<TeamFinderMe> {
    const profile = await this.profiles.findOne({ where: { userId }, relations: { user: true } });
    const membership = await this.members.findOne({ where: { userId } });
    const teamRow = membership ? await this.teams.findOne({ where: { id: membership.teamId } }) : null;
    const [team] = teamRow ? await this.toTeams([teamRow], userId) : [null];
    const incoming = await this.invites.find({ where: { userId, kind: 'invite', status: 'pending' }, order: { createdAt: 'DESC' } });
    const myRequests = await this.invites.find({ where: { userId, kind: 'request', status: 'pending' }, order: { createdAt: 'DESC' } });
    const isCaptain = teamRow?.captainId === userId;
    const toMyTeam = isCaptain ? await this.invites.find({ where: { teamId: teamRow!.id, status: 'pending' }, order: { createdAt: 'DESC' } }) : [];
    return {
      profile: profile ? this.toProfile(profile, profile.user, membership?.teamId ?? null) : null,
      team: team ?? null,
      invites: await this.toInvites(incoming, userId),
      requests: await this.toInvites(toMyTeam.filter((r) => r.kind === 'request'), userId),
      sent: await this.toInvites([...myRequests, ...toMyTeam.filter((r) => r.kind === 'invite')], userId),
      faceitAvailable: this.faceit.available,
    };
  }

  // Players looking for a team: a profile, no team, an active account.
  async listPlayers(viewerId: string, filter: { role?: TeamFinderRole; minLevel?: number; q?: string }): Promise<TeamFinderPlayer[]> {
    const qb = this.profiles
      .createQueryBuilder('p')
      .innerJoin('p.user', 'u')
      .where('u.status = :active', { active: UserStatus.Active })
      .andWhere('p.userId != :viewer', { viewer: viewerId })
      .andWhere('NOT EXISTS (SELECT 1 FROM team_finder_members m WHERE m."userId" = p."userId")');
    if (filter.role) qb.andWhere('p.role = :role', { role: filter.role });
    if (filter.minLevel) qb.andWhere('p."faceitLevel" >= :lvl', { lvl: filter.minLevel });
    if (filter.q) qb.andWhere('(u.username ILIKE :q OR p."faceitNickname" ILIKE :q)', { q: `%${filter.q.replace(/[%_\\]/g, '\\$&')}%` });
    const rows = await qb.orderBy('p."faceitVerified"', 'DESC').addOrderBy('p."faceitLevel"', 'DESC', 'NULLS LAST').addOrderBy('p."updatedAt"', 'DESC').limit(50).getMany();
    const players = await this.playersOf(rows.map((r) => r.userId));
    return rows.map((r) => players.get(r.userId)).filter((p): p is TeamFinderPlayer => Boolean(p));
  }

  // Teams that are recruiting and still have a free slot.
  async listTeams(viewerId: string | null, filter: { role?: TeamFinderRole; q?: string }): Promise<TeamFinderTeam[]> {
    const qb = this.teams
      .createQueryBuilder('t')
      .where('t.status = :s', { s: 'recruiting' })
      .andWhere(`(SELECT count(*) FROM team_finder_members m WHERE m."teamId" = t.id) < :size`, { size: TEAM_FINDER_SIZE });
    if (filter.q) qb.andWhere('(t.name ILIKE :q OR t.tag ILIKE :q)', { q: `%${filter.q.replace(/[%_\\]/g, '\\$&')}%` });
    const rows = await qb.orderBy('t."updatedAt"', 'DESC').limit(50).getMany();
    const teams = await this.toTeams(rows, viewerId);
    return filter.role ? teams.filter((t) => t.openRoles.includes(filter.role!)) : teams;
  }

  async getTeam(viewerId: string | null, teamId: string): Promise<TeamFinderTeam> {
    const row = await this.teams.findOne({ where: { id: teamId } });
    if (!row) throw new NotFoundException('Team not found');
    return (await this.toTeams([row], viewerId))[0];
  }

  async stats(): Promise<TeamFinderStats> {
    // Every number is a live count (rule #6). "Registered in tournaments" = Team Finder teams whose
    // captain captains a same-named team in a tournament (registerTournament copies the name).
    const [row] = await this.dataSource.query(
      `SELECT
         (SELECT count(*)::int FROM team_finder_profiles p JOIN users u ON u.id = p."userId"
            WHERE u.status = 'active' AND NOT EXISTS (SELECT 1 FROM team_finder_members m WHERE m."userId" = p."userId")) AS "activePlayers",
         (SELECT count(*)::int FROM team_finder_teams t WHERE t.status = 'recruiting'
            AND (SELECT count(*) FROM team_finder_members m WHERE m."teamId" = t.id) < $1) AS "recruitingTeams",
         (SELECT count(*)::int FROM team_finder_teams t
            WHERE (SELECT count(*) FROM team_finder_members m WHERE m."teamId" = t.id) >= $1) AS "completeTeams",
         (SELECT count(*)::int FROM team_finder_profiles p JOIN users u ON u.id = p."userId" WHERE u.status = 'active') AS "totalPlayers",
         (SELECT count(*)::int FROM team_finder_teams) AS "teamsCreated",
         (SELECT count(*)::int FROM team_finder_members) AS "playersInTeams",
         (SELECT count(*)::int FROM team_finder_invites WHERE status = 'pending') AS "pendingInvites",
         (SELECT count(*)::int FROM team_finder_profiles p JOIN users u ON u.id = p."userId"
            WHERE u.status = 'active' AND p."faceitVerified" = true) AS "verifiedPlayers",
         (SELECT count(DISTINCT t.id)::int FROM team_finder_teams t
            JOIN tournament_teams tt ON tt."captainUserId" = t."captainId" AND tt.name = t.name) AS "registeredInTournaments"`,
      [TEAM_FINDER_SIZE],
    );
    const n = (key: string): number => Number(row?.[key] ?? 0);
    return {
      activePlayers: n('activePlayers'),
      recruitingTeams: n('recruitingTeams'),
      completeTeams: n('completeTeams'),
      totalPlayers: n('totalPlayers'),
      teamsCreated: n('teamsCreated'),
      playersInTeams: n('playersInTeams'),
      pendingInvites: n('pendingInvites'),
      verifiedPlayers: n('verifiedPlayers'),
      registeredInTournaments: n('registeredInTournaments'),
    };
  }

  // ---------- profile + FACEIT ----------

  async saveProfile(userId: string, dto: TeamFinderProfileDto): Promise<TeamFinderMe> {
    const nickname = faceitNicknameFromUrl(dto.faceitUrl);
    if (!nickname) throw new BadRequestException('Enter your FACEIT profile link (https://www.faceit.com/en/players/NickName)');
    const taken = await this.profiles.findOne({ where: { steamId64: dto.steamId64, userId: Not(userId) } });
    if (taken) throw new ConflictException('This Steam ID is already used by another WaveHub account');
    const existing = await this.profiles.findOne({ where: { userId } });
    const row = existing ?? this.profiles.create({ userId });
    const roleChanged = existing && existing.role !== dto.role;
    if (roleChanged) {
      const membership = await this.members.findOne({ where: { userId } });
      if (membership) throw new ConflictException('Leave your team before changing your role');
    }
    Object.assign(row, {
      role: dto.role,
      hours: dto.hours,
      faceitUrl: dto.faceitUrl,
      faceitNickname: nickname,
      steamId64: dto.steamId64,
      discord: dto.discord,
    });
    // Keep FACEIT's numbers only while it's the same FACEIT account.
    const sameAccount = existing && existing.faceitNickname.toLowerCase() === nickname.toLowerCase() && existing.steamId64 === dto.steamId64;
    if (!sameAccount) {
      row.faceitVerified = false;
      row.faceitPlayerId = null;
      row.faceitElo = null;
      row.checkedAt = null;
    }
    if (!row.faceitVerified) row.faceitLevel = dto.faceitLevel;
    await this.check(row, true);
    await this.profiles.save(row);
    return this.me(userId);
  }

  async refresh(userId: string): Promise<TeamFinderMe> {
    const row = await this.profiles.findOne({ where: { userId } });
    if (!row) throw new NotFoundException('Fill in your Team Finder profile first');
    await this.check(row, true);
    await this.profiles.save(row);
    return this.me(userId);
  }

  // Ask FACEIT. `strict`: a FACEIT answer that contradicts the player (no such nickname, a different
  // Steam account) is a 400; FACEIT being unavailable never blocks the player.
  private async check(row: TeamFinderProfileEntity, strict: boolean): Promise<void> {
    const res = await this.faceit.lookup(row.faceitNickname);
    if (res.status === 'unavailable') return;
    if (res.status === 'not_found') {
      if (strict) throw new BadRequestException('No FACEIT player with this nickname — check your FACEIT link');
      row.faceitVerified = false;
      row.faceitElo = null;
      return;
    }
    const p = res.player;
    if (p.steamId64 && p.steamId64 !== row.steamId64) {
      if (strict) throw new BadRequestException('This Steam ID64 is not the Steam account linked to that FACEIT profile');
      row.faceitVerified = false;
      row.faceitElo = null;
      return;
    }
    row.faceitNickname = p.nickname;
    row.faceitPlayerId = p.playerId;
    if (p.level) row.faceitLevel = p.level;
    row.faceitElo = p.elo;
    row.faceitVerified = true;
    row.checkedAt = new Date();
  }

  // Daily: refresh FACEIT numbers of verified players (levels move).
  @Cron('17 4 * * *')
  async refreshVerified(): Promise<void> {
    if (!this.faceit.available) return;
    const rows = await this.profiles.find({ where: { faceitVerified: true }, order: { checkedAt: 'ASC' }, take: 300 });
    for (const row of rows) {
      try {
        await this.check(row, false);
        await this.profiles.save(row);
      } catch (err) {
        this.logger.warn(`FACEIT refresh failed: ${(err as Error).message}`);
      }
    }
  }

  // ---------- matching ----------

  private async requireProfile(userId: string): Promise<TeamFinderProfileEntity> {
    const row = await this.profiles.findOne({ where: { userId } });
    if (!row) throw new BadRequestException('Fill in your Team Finder profile first');
    return row;
  }

  private async requireNoTeam(userId: string): Promise<void> {
    if (await this.members.findOne({ where: { userId } })) throw new ConflictException('You are already on a team — leave it first');
  }

  async suggest(userId: string, skip: string[] = []): Promise<TeamFinderSuggestion> {
    const me = await this.requireProfile(userId);
    await this.requireNoTeam(userId);
    const mine = { level: me.faceitLevel, elo: me.faceitVerified ? me.faceitElo : null, hours: me.hours };
    const skipped = new Set(skip);

    // 1) A recruiting team with a free slot for my role, closest average first.
    const teams = (await this.listTeams(userId, { role: me.role })).filter((t) => !skipped.has(t.id) && t.members.length > 0);
    const ranked = teams
      .map((t) => ({ t, d: distance(mine, { level: t.avgLevel, elo: t.avgElo, hours: t.members.length ? t.totalHours / t.members.length : 0 }) }))
      .filter((x) => x.d <= TEAM_MATCH_LIMIT)
      .sort((a, b) => a.d - b.d);
    if (ranked[0]) return { kind: 'team', team: ranked[0].t };

    // 2) A new squad: me + the closest free player for every other slot.
    const pool = (await this.listPlayers(userId, {})).filter((p) => !skipped.has(p.userId));
    const asRow = (p: TeamFinderPlayer) => ({ ...p, level: p.faceitLevel, elo: p.faceitElo });
    const self = (await this.playersOf([userId])).get(userId)!;
    const squad = pickSquad(asRow(self), pool.map(asRow));
    if (squad) {
      // pickSquad works on scoring rows (level/elo added); hand back the original player objects.
      const byId = new Map(pool.map((p) => [p.userId, p]));
      return { kind: 'squad', players: [self, ...squad.map((row) => byId.get(row.userId)!)] };
    }

    // 3) Nobody close enough — still offer the nearest team with my slot open, if any.
    const any = teams
      .map((t) => ({ t, d: distance(mine, { level: t.avgLevel, elo: t.avgElo, hours: t.totalHours / Math.max(1, t.members.length) }) }))
      .sort((a, b) => a.d - b.d)[0];
    return any ? { kind: 'team', team: any.t } : { kind: 'none' };
  }

  // Accept a suggested squad: create the team (caller = captain) and invite the four players.
  async acceptSquad(userId: string, name: string, userIds: string[]): Promise<TeamFinderMe> {
    const me = await this.requireProfile(userId);
    await this.requireNoTeam(userId);
    const ids = [...new Set(userIds.filter((id) => id !== userId))];
    const players = await this.playersOf(ids);
    const roles: TeamFinderRole[] = [me.role];
    for (const id of ids) {
      const p = players.get(id);
      if (!p || p.teamId) throw new ConflictException('A suggested player is no longer available — search again');
      roles.push(p.role);
    }
    if (roles.length > TEAM_FINDER_SIZE || TEAM_FINDER_ROLES.some((r) => roles.filter((x) => x === r).length > TEAM_FINDER_SLOTS[r])) {
      throw new BadRequestException('A team is 1 AWP, 1 IGL and 3 riflers');
    }
    const team = await this.createTeamRow(userId, me.role, { name });
    for (const id of ids) await this.createInvite(team, id, 'invite');
    return this.me(userId);
  }

  // ---------- teams ----------

  private async createTeamRow(userId: string, role: TeamFinderRole, dto: TeamFinderTeamDto): Promise<TeamFinderTeamEntity> {
    this.checkLevels(dto);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const team = await manager.save(
          manager.create(TeamFinderTeamEntity, {
            name: dto.name,
            tag: dto.tag ? dto.tag.toUpperCase() : null,
            description: dto.description || null,
            captainId: userId,
            levelMin: dto.levelMin ?? null,
            levelMax: dto.levelMax ?? null,
            trainingTime: dto.trainingTime || null,
            status: dto.status ?? 'recruiting',
          }),
        );
        await manager.save(manager.create(TeamFinderMemberEntity, { teamId: team.id, userId, role }));
        await this.cancelOpenFor(manager, userId);
        return team;
      });
    } catch (err) {
      throw this.uniqueError(err);
    }
  }

  private checkLevels(dto: TeamFinderTeamDto) {
    if (dto.levelMin != null && dto.levelMax != null && dto.levelMin > dto.levelMax) {
      throw new BadRequestException('The lowest level is higher than the highest');
    }
  }

  private uniqueError(err: unknown): Error {
    const e = err as { code?: string; constraint?: string; detail?: string };
    if (e?.code === '23505') {
      if (`${e.constraint ?? ''}${e.detail ?? ''}`.includes('tname') || `${e.detail ?? ''}`.includes('lower(name')) {
        return new ConflictException('A team with this name already exists');
      }
      return new ConflictException('You are already on a team');
    }
    return err as Error;
  }

  async createTeam(userId: string, dto: TeamFinderTeamDto): Promise<TeamFinderMe> {
    const me = await this.requireProfile(userId);
    await this.requireNoTeam(userId);
    await this.createTeamRow(userId, me.role, dto);
    return this.me(userId);
  }

  private async myTeam(userId: string, captainOnly: boolean): Promise<TeamFinderTeamEntity> {
    const membership = await this.members.findOne({ where: { userId } });
    if (!membership) throw new NotFoundException('You are not on a team');
    const team = await this.teams.findOneOrFail({ where: { id: membership.teamId } });
    if (captainOnly && team.captainId !== userId) throw new ForbiddenException('Only the team captain can do this');
    return team;
  }

  async updateTeam(userId: string, dto: TeamFinderTeamDto): Promise<TeamFinderMe> {
    const team = await this.myTeam(userId, true);
    this.checkLevels(dto);
    try {
      await this.teams.update(team.id, {
        name: dto.name,
        tag: dto.tag ? dto.tag.toUpperCase() : null,
        description: dto.description || null,
        levelMin: dto.levelMin ?? null,
        levelMax: dto.levelMax ?? null,
        trainingTime: dto.trainingTime || null,
        ...(dto.status ? { status: dto.status } : {}),
      });
    } catch (err) {
      throw this.uniqueError(err);
    }
    return this.me(userId);
  }

  async setLogo(userId: string, file: Uploaded | undefined): Promise<TeamFinderMe> {
    const team = await this.myTeam(userId, true);
    if (!file) throw new BadRequestException('No file uploaded');
    if (!IMAGE_TYPES.includes(file.mimetype)) throw new BadRequestException('Only JPG, PNG or WEBP images are allowed');
    if (file.size > MAX_LOGO_BYTES) throw new BadRequestException('The logo is larger than 2MB');
    const stored = await this.storage.save(file.buffer, file.originalname, 'image');
    await this.teams.update(team.id, { logoUrl: stored.url });
    return this.me(userId);
  }

  // ---------- invites / requests ----------

  private async createInvite(team: TeamFinderTeamEntity, userId: string, kind: 'invite' | 'request'): Promise<void> {
    const open = await this.invites.findOne({ where: { teamId: team.id, userId, status: 'pending' } });
    if (open) {
      // A pending request answered by an invite (or the other way round) is a yes from both sides.
      if (open.kind !== kind) {
        await this.join(open.id);
        return;
      }
      throw new ConflictException(kind === 'invite' ? 'This player is already invited' : 'You already asked to join this team');
    }
    await this.invites.save(this.invites.create({ teamId: team.id, userId, kind, status: 'pending' }));
    const player = await this.users.findOne({ where: { id: userId }, select: { id: true, username: true } });
    if (kind === 'invite') {
      await this.notify(userId, NotificationType.TeamFinderInvite, 'მოწვევა გუნდში', `„${team.name}“ გიწვევს გუნდში.`);
    } else {
      await this.notify(team.captainId, NotificationType.TeamFinderRequest, 'გაწევრიანების მოთხოვნა', `${player?.username ?? 'მოთამაშე'} ითხოვს „${team.name}“-ში გაწევრიანებას.`);
    }
  }

  private async assertCanJoin(team: TeamFinderTeamEntity, userId: string): Promise<TeamFinderProfileEntity> {
    const profile = await this.profiles.findOne({ where: { userId } });
    if (!profile) throw new BadRequestException('This player has no Team Finder profile');
    const user = await this.users.findOne({ where: { id: userId }, select: { id: true, status: true } });
    if (user?.status !== UserStatus.Active) throw new BadRequestException('This account is not active');
    if (await this.members.findOne({ where: { userId } })) throw new ConflictException('This player is already on a team');
    const roles = (await this.members.find({ where: { teamId: team.id } })).map((m) => m.role);
    if (roles.length >= TEAM_FINDER_SIZE) throw new ConflictException('The team is full (5/5)');
    if (!openRoles(roles).includes(profile.role)) throw new ConflictException(`The team has no free ${profile.role.toUpperCase()} slot`);
    return profile;
  }

  async invite(captainId: string, userId: string): Promise<TeamFinderMe> {
    const team = await this.myTeam(captainId, true);
    if (userId === captainId) throw new BadRequestException('You are already on this team');
    await this.assertCanJoin(team, userId);
    await this.createInvite(team, userId, 'invite');
    return this.me(captainId);
  }

  async request(userId: string, teamId: string): Promise<TeamFinderMe> {
    await this.requireProfile(userId);
    await this.requireNoTeam(userId);
    const team = await this.teams.findOne({ where: { id: teamId } });
    if (!team) throw new NotFoundException('Team not found');
    if (team.status !== 'recruiting') throw new ConflictException('This team is not looking for players');
    await this.assertCanJoin(team, userId);
    await this.createInvite(team, userId, 'request');
    return this.me(userId);
  }

  // accept: an invite by its player, a request by the captain. decline: the other side.
  // cancel: whoever sent it.
  async respond(actorId: string, inviteId: string, action: 'accept' | 'decline' | 'cancel'): Promise<TeamFinderMe> {
    const row = await this.invites.findOne({ where: { id: inviteId } });
    if (!row || row.status !== 'pending') throw new NotFoundException('This invitation is no longer open');
    const team = await this.teams.findOneOrFail({ where: { id: row.teamId } });
    const isPlayer = row.userId === actorId;
    const isCaptain = team.captainId === actorId;
    const receiver = row.kind === 'invite' ? isPlayer : isCaptain;
    const sender = row.kind === 'invite' ? isCaptain : isPlayer;
    if (action === 'cancel' ? !sender : !receiver) throw new ForbiddenException('Not your invitation');
    if (action === 'accept') {
      await this.join(row.id);
    } else {
      await this.invites.update(row.id, { status: action === 'cancel' ? 'cancelled' : 'declined' });
    }
    return this.me(actorId);
  }

  // Adds the invite's player to its team under a lock on the team row (two accepts can't overfill it).
  private async join(inviteId: string): Promise<void> {
    let teamName = '';
    let notifyId = '';
    let joined = '';
    try {
      await this.dataSource.transaction(async (manager) => {
        const invite = await manager.findOne(TeamFinderInviteEntity, { where: { id: inviteId }, lock: { mode: 'pessimistic_write' } });
        if (!invite || invite.status !== 'pending') throw new NotFoundException('This invitation is no longer open');
        const team = await manager.findOne(TeamFinderTeamEntity, { where: { id: invite.teamId }, lock: { mode: 'pessimistic_write' } });
        if (!team) throw new NotFoundException('Team not found');
        const profile = await manager.findOne(TeamFinderProfileEntity, { where: { userId: invite.userId } });
        if (!profile) throw new BadRequestException('This player has no Team Finder profile');
        if (await manager.findOne(TeamFinderMemberEntity, { where: { userId: invite.userId } })) throw new ConflictException('This player is already on a team');
        const roles = (await manager.find(TeamFinderMemberEntity, { where: { teamId: team.id } })).map((m) => m.role);
        if (roles.length >= TEAM_FINDER_SIZE) throw new ConflictException('The team is full (5/5)');
        if (!openRoles(roles).includes(profile.role)) throw new ConflictException(`The team has no free ${profile.role.toUpperCase()} slot`);
        await manager.save(manager.create(TeamFinderMemberEntity, { teamId: team.id, userId: invite.userId, role: profile.role }));
        await manager.update(TeamFinderInviteEntity, invite.id, { status: 'accepted' });
        await this.cancelOpenFor(manager, invite.userId);
        if (roles.length + 1 >= TEAM_FINDER_SIZE) {
          await manager.update(TeamFinderInviteEntity, { teamId: team.id, status: 'pending' }, { status: 'cancelled' });
        }
        teamName = team.name;
        notifyId = invite.kind === 'invite' ? team.captainId : invite.userId;
        const u = await manager.findOne(User, { where: { id: invite.userId }, select: { id: true, username: true } });
        joined = u?.username ?? '';
      });
    } catch (err) {
      throw this.uniqueError(err);
    }
    await this.notify(notifyId, NotificationType.TeamFinderAccepted, 'გუნდი შეივსო ახალი წევრით', `${joined} შეუერთდა „${teamName}“-ს.`);
  }

  // The player joined a team: their other open invites / requests are void.
  private async cancelOpenFor(manager: EntityManager, userId: string): Promise<void> {
    await manager.update(TeamFinderInviteEntity, { userId, status: 'pending' }, { status: 'cancelled' });
  }

  async leave(userId: string): Promise<TeamFinderMe> {
    const team = await this.myTeam(userId, false);
    await this.dataSource.transaction(async (manager) => {
      await manager.delete(TeamFinderMemberEntity, { userId });
      const rest = await manager.find(TeamFinderMemberEntity, { where: { teamId: team.id }, order: { joinedAt: 'ASC' } });
      if (!rest.length) {
        await manager.delete(TeamFinderTeamEntity, { id: team.id });
      } else if (team.captainId === userId) {
        await manager.update(TeamFinderTeamEntity, team.id, { captainId: rest[0].userId });
      }
    });
    return this.me(userId);
  }

  async kick(captainId: string, userId: string): Promise<TeamFinderMe> {
    const team = await this.myTeam(captainId, true);
    if (userId === captainId) throw new BadRequestException('Use "leave team" to leave');
    const res = await this.members.delete({ teamId: team.id, userId });
    if (!res.affected) throw new NotFoundException('This player is not on your team');
    return this.me(captainId);
  }

  // ---------- chat ----------

  async listMessages(userId: string): Promise<TeamFinderMessage[]> {
    const team = await this.myTeam(userId, false);
    const rows = await this.messages.find({ where: { teamId: team.id }, relations: { user: true }, order: { createdAt: 'DESC' }, take: 100 });
    return rows.reverse().map((m) => ({ id: m.id, username: m.user.username, avatarUrl: m.user.avatarUrl ?? null, body: m.body, createdAt: m.createdAt.toISOString() }));
  }

  async postMessage(userId: string, body: string): Promise<TeamFinderMessage[]> {
    const team = await this.myTeam(userId, false);
    await this.messages.save(this.messages.create({ teamId: team.id, userId, body }));
    return this.listMessages(userId);
  }

  // ---------- tournaments ----------

  // The captain registers the full team (5/5) into a tournament: every member as a linked account,
  // their FACEIT nickname as in-game name and Steam ID64 as in-game id; the logo is carried over.
  async registerTournament(userId: string, tournamentId: string, consents: { ageConsent?: boolean; rulesConsent?: boolean } = {}): Promise<PublicTournamentTeam> {
    const team = await this.myTeam(userId, true);
    const rows = await this.members.find({ where: { teamId: team.id }, order: { joinedAt: 'ASC' } });
    if (rows.length < TEAM_FINDER_SIZE) throw new BadRequestException('Only a full team (5/5) can register');
    const profiles = new Map((await this.profiles.find({ where: { userId: In(rows.map((r) => r.userId)) } })).map((p) => [p.userId, p]));
    const captain = profiles.get(userId)!;
    const registered = await this.tournaments.registerTeam(tournamentId, userId, {
      ...consents,
      name: team.name,
      tag: team.tag || undefined,
      discord: captain.discord,
      players: rows.map((r) => {
        const p = profiles.get(r.userId)!;
        return { player: r.userId, inGameName: p.faceitNickname.slice(0, 30), inGameId: p.steamId64 };
      }),
    });
    if (team.logoUrl) await this.tournaments.adoptTeamLogo(registered.id, team.logoUrl);
    return { ...registered, logoUrl: team.logoUrl ?? registered.logoUrl };
  }

  private async notify(userId: string, type: NotificationType, title: string, body: string): Promise<void> {
    if (!userId) return;
    try {
      await this.notifications?.emit(userId, type, title, body, { link: LINK });
    } catch (err) {
      this.logger.warn(`Team Finder notification failed: ${(err as Error).message}`);
    }
  }
}
