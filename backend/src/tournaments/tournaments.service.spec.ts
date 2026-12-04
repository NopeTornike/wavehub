import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { tournamentEntryTotal, TournamentMatchStage, TournamentPaymentStatus, TournamentStatus, TournamentTeamStatus } from '@wavehub/shared-types';
import { TournamentTeam } from './tournament-team.entity';
import { TournamentsService } from './tournaments.service';
import { Tournament } from './tournament.entity';
import { TournamentRegistration } from './tournament-registration.entity';
import { User } from '../users/user.entity';

// Registration concurrency and the real SQL are covered by the Postgres e2e suite
// (test/social.e2e-spec.ts, test/tournaments.e2e-spec.ts); this spec pins the rules.
describe('TournamentsService', () => {
  const tournamentId = 'tournament-1';
  const userId = 'user-1';
  const gameRow = { id: 'game-1', name: 'PUBG Mobile' };

  function fakeTournament(overrides: any = {}) {
    return {
      id: tournamentId,
      gameId: gameRow.id,
      game: gameRow,
      name: 'WaveHub Cup',
      description: 'A'.repeat(20),
      prize: '1,000 GEL',
      status: TournamentStatus.Open,
      startDate: '2026-12-01',
      maxPlayers: 8,
      teamSize: 1,
      prizes: { places: [], specialRewards: [], note: null },
      coverImageUrl: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    };
  }

  function build(opts: { tournament?: any; players?: number; teams?: number; registeredUserIds?: string[]; teamRows?: any[]; takenRows?: any[]; balance?: number } = {}) {
    const tournamentRow = opts.tournament === null ? null : opts.tournament ?? fakeTournament();
    const registered = new Set(opts.registeredUserIds ?? []);
    const saved: any[] = [];
    const countsRow = { teams: opts.teams ?? 0, players: opts.players ?? 0 };

    // Active accounts a captain can add, by username (findPlayer's query builder is faked below).
    const accounts = new Map(['player_one', 'b', 'c', 'd', 'ana2'].map((name, i) => [name, { id: i === 0 ? userId : `user-${name}`, username: name, avatarUrl: null }]));
    const qb: any = {
      params: {} as Record<string, string>,
      where: jest.fn(function (this: any) { return this; }),
      andWhere: jest.fn(function (this: any, _sql: string, params: any) { Object.assign(qb.params, params); return this; }),
      getOne: jest.fn(async () => {
        const found = qb.params.username ? accounts.get(qb.params.username.toLowerCase()) : [...accounts.values()].find((a) => a.id === qb.params.id);
        qb.params = {};
        return found ?? null;
      }),
    };
    const manager: any = {
      query: jest.fn(async () => [countsRow]),
      getRepository: jest.fn(() => ({ createQueryBuilder: () => qb, insert: jest.fn(async () => undefined) })),
      update: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
      find: jest.fn(async () => opts.takenRows ?? []),
      findOne: jest.fn(async (entity: any, { where }: any) => {
        if (entity === Tournament) return tournamentRow;
        if (entity === TournamentRegistration) return registered.has(where.userId) ? { id: 'r' } : null;
        return null;
      }),
      findOneOrFail: jest.fn(async (entity: any) => (entity === User ? { id: userId, username: 'player_one', dateOfBirth: '1990-01-01' } : {})),
      create: jest.fn((_entity: any, data: any) => ({ id: `row-${saved.length + 1}`, createdAt: new Date(), ...data })),
      save: jest.fn(async (row: any) => {
        if (Array.isArray(row)) saved.push(...row);
        else saved.push(row);
        return row;
      }),
    };
    const dataSource: any = { manager, transaction: jest.fn(async (cb: any) => cb(manager)), getRepository: () => ({ findOne: jest.fn(async () => null) }) };

    const tournaments = {
      findOne: jest.fn(async () => tournamentRow),
      create: jest.fn((data: any) => ({ id: tournamentId, createdAt: new Date(), updatedAt: new Date(), game: gameRow, ...data })),
      save: jest.fn(async (entity: any) => entity),
      update: jest.fn(async () => undefined),
      delete: jest.fn(async () => undefined),
    } as any;
    const registrations = {
      find: jest.fn(async () => [...registered].map((id) => ({ tournamentId, userId: id }))),
    } as any;
    const teamRows = opts.teamRows ?? [];
    const teams = {
      findOneOrFail: jest.fn(async () => ({ ...saved.find((r) => r.members), captain: { username: 'player_one' } })),
      findOne: jest.fn(async () => teamRows[0] ?? null),
      count: jest.fn(async ({ where }: any) => teamRows.filter((t) => where.id.value.includes(t.id)).length),
      delete: jest.fn(async () => ({ affected: 1 })),
    } as any;
    const matches = {
      create: jest.fn((data: any) => ({ ...data })),
      save: jest.fn(async (m: any) => ({ id: 'match-1', ...m })),
      findOne: jest.fn(async () => null),
      createQueryBuilder: jest.fn(),
    } as any;
    const storage = { save: jest.fn(async () => ({ url: 'http://x/uploads/file.png' })) } as any;
    const members = { find: jest.fn(async () => []) } as any;
    const notifications = { emit: jest.fn(async () => ({})), notifyStaff: jest.fn(async () => undefined) } as any;

    const wallet = {
      lockAccount: jest.fn(async () => undefined),
      debitForTournament: jest.fn(async () => {
        if (opts.balance !== undefined && opts.balance < tournamentEntryTotal(tournamentRow ?? {})) throw new Error('INSUFFICIENT_BALANCE');
        return {};
      }),
      refundTournamentEntry: jest.fn(async () => ({})),
    };

    const service = new TournamentsService(tournaments, registrations, teams, matches, members, dataSource, storage, notifications, wallet as never);
    return { service, saved, tournaments, teams, matches, notifications, wallet, manager };
  }

  const solo = { inGameName: 'PlayerOne', inGameId: '5123456789', discord: 'player_one' };

  describe('register (solo)', () => {
    it('rejects a tournament that does not exist', async () => {
      const { service } = build({ tournament: null });
      await expect(service.register(tournamentId, userId, solo)).rejects.toThrow(NotFoundException);
    });

    it('rejects registration when the tournament is not Open', async () => {
      const { service } = build({ tournament: fakeTournament({ status: TournamentStatus.Upcoming }) });
      await expect(service.register(tournamentId, userId, solo)).rejects.toThrow(ForbiddenException);
    });

    it('rejects registration once the tournament is full', async () => {
      const { service } = build({ tournament: fakeTournament({ maxPlayers: 2 }), players: 2 });
      await expect(service.register(tournamentId, userId, solo)).rejects.toThrow('This tournament is full');
    });

    it('rejects a duplicate registration from the same user', async () => {
      const { service } = build({ registeredUserIds: [userId] });
      await expect(service.register(tournamentId, userId, solo)).rejects.toThrow('You are already registered for this tournament');
    });

    it('sends squad tournaments to team registration', async () => {
      const { service } = build({ tournament: fakeTournament({ teamSize: 4 }) });
      await expect(service.register(tournamentId, userId, solo)).rejects.toThrow(BadRequestException);
    });

    it('creates a verified one-player team named after the user, its member row and a registration', async () => {
      const { service, saved } = build();
      await service.register(tournamentId, userId, solo);
      const team = saved.find((row) => row.members);
      expect(team).toMatchObject({ name: 'player_one', members: ['PlayerOne'], status: TournamentTeamStatus.Verified, captainUserId: userId });
      expect(saved.find((row) => row.teamId === team.id && row.inGameId)).toMatchObject({ userId, inGameName: 'PlayerOne', inGameId: '5123456789', position: 0 });
      expect(saved.find((row) => row.teamId === team.id && !row.inGameId)).toMatchObject({ tournamentId, userId });
    });

    it('charges the entry fee from the balance and marks the team paid', async () => {
      const { service, wallet, manager } = build({ tournament: fakeTournament({ entryFeeGel: 15, entryFeePer: 'player' }) });
      await service.register(tournamentId, userId, { ...solo, ageConsent: true, rulesConsent: true });
      expect(wallet.lockAccount).toHaveBeenCalledWith(userId, manager);
      expect(wallet.debitForTournament).toHaveBeenCalledWith(userId, expect.any(String), 15, manager);
      expect(manager.update).toHaveBeenCalledWith(TournamentTeam, expect.any(String), expect.objectContaining({ paymentStatus: TournamentPaymentStatus.Paid, entryFeePaid: 15 }));
    });

    it('refuses a paid registration without enough balance (no team is kept)', async () => {
      const { service } = build({ tournament: fakeTournament({ entryFeeGel: 15 }), balance: 10 });
      await expect(service.register(tournamentId, userId, { ...solo, ageConsent: true, rulesConsent: true })).rejects.toThrow('Insufficient WaveCoin balance for the entry fee');
    });

    it('asks for the 18+ and rules ticks when the tournament has a fee', async () => {
      const { service } = build({ tournament: fakeTournament({ entryFeeGel: 15 }) });
      await expect(service.register(tournamentId, userId, solo)).rejects.toThrow(BadRequestException);
    });

    it('charges nothing for a free tournament', async () => {
      const { service, wallet } = build();
      await service.register(tournamentId, userId, solo);
      expect(wallet.lockAccount).not.toHaveBeenCalled();
      expect(wallet.debitForTournament).not.toHaveBeenCalled();
    });

    it('requires the in-game name and ID', async () => {
      const { service } = build();
      await expect(service.register(tournamentId, userId, { inGameName: ' ', inGameId: '12345', discord: 'player_one' })).rejects.toThrow(BadRequestException);
    });
  });

  describe('registerTeam (squad)', () => {
    const squad = () => fakeTournament({ teamSize: 4, maxPlayers: 16 });
    // Players by WaveHub username; in-game names default to the upper-cased username.
    const dto = (names: string[], inGame?: string[]) => ({
      name: 'Wave Riders',
      discord: 'https://discord.gg/waveriders',
      tag: 'wrd',
      players: names.map((player, i) => ({ player, inGameName: inGame?.[i] ?? player.toUpperCase(), inGameId: `id-${i}0000` })),
    });

    it('requires exactly teamSize players', async () => {
      const { service } = build({ tournament: squad() });
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one', 'b', 'c']))).rejects.toThrow('A team needs exactly 4 players');
    });

    it('rejects duplicate player names (case-insensitive)', async () => {
      const { service } = build({ tournament: squad() });
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one', 'b', 'c', 'd'], ['Ana', 'ana', 'x', 'y']))).rejects.toThrow('Player names must be different');
    });

    it('rejects a team that would exceed the player capacity', async () => {
      const { service } = build({ tournament: squad(), players: 13 });
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one', 'b', 'c', 'd']))).rejects.toThrow('This tournament is full');
    });

    it('is refused for a solo tournament', async () => {
      const { service } = build();
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one']))).rejects.toThrow(BadRequestException);
    });

    it('saves a pending team (captain first), one member row per account, and notifies teammates', async () => {
      const { service, saved, notifications } = build({ tournament: squad() });
      await service.registerTeam(tournamentId, userId, dto(['b', 'player_one', 'c', 'd']));
      const team = saved.find((row) => row.members);
      expect(team).toMatchObject({ status: TournamentTeamStatus.Pending, tag: 'WRD', members: ['PLAYER_ONE', 'B', 'C', 'D'] });
      const rows = saved.filter((row) => row.inGameId);
      expect(rows.map((r) => [r.userId, r.position])).toEqual([
        [userId, 0],
        ['user-b', 1],
        ['user-c', 2],
        ['user-d', 3],
      ]);
      expect(notifications.emit).toHaveBeenCalledTimes(3);
    });

    it('rejects an unknown or inactive account', async () => {
      const { service } = build({ tournament: squad() });
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one', 'b', 'c', 'ghost']))).rejects.toThrow('No active WaveHub account "ghost"');
    });

    it('requires the captain to be on the team', async () => {
      const { service } = build({ tournament: squad() });
      await expect(service.registerTeam(tournamentId, userId, dto(['ana2', 'b', 'c', 'd']))).rejects.toThrow('captain plays too');
    });

    it('rejects the same account twice', async () => {
      const { service } = build({ tournament: squad() });
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one', 'b', 'B', 'd'], ['p', 'x', 'y', 'z']))).rejects.toThrow('only be added once');
    });

    it('rejects a player already on another team in this tournament', async () => {
      const { service } = build({ tournament: squad(), takenRows: [{ user: { username: 'c' } }] });
      await expect(service.registerTeam(tournamentId, userId, dto(['player_one', 'b', 'c', 'd']))).rejects.toThrow('@c is already on a team');
    });
  });

  describe('update', () => {
    it('refuses to change the team size once teams have registered', async () => {
      const { service } = build({ teams: 1 });
      await expect(service.update(tournamentId, { teamSize: 4 })).rejects.toThrow(ConflictException);
    });
  });

  describe('entry fee', () => {
    it('totals per player × team size, or the flat team fee', () => {
      expect(tournamentEntryTotal({ entryFeeGel: 10, entryFeePer: 'player', teamSize: 4 })).toBe(40);
      expect(tournamentEntryTotal({ entryFeeGel: 25, entryFeePer: 'team', teamSize: 4 })).toBe(25);
      expect(tournamentEntryTotal({ entryFeeGel: 0, teamSize: 5 })).toBe(0);
    });

    it('cannot change once a team has paid', async () => {
      const { service, teams } = build({ tournament: fakeTournament({ entryFeeGel: 10 }) });
      teams.count = jest.fn(async () => 1);
      await expect(service.update(tournamentId, { entryFeeGel: 20 })).rejects.toThrow('The entry fee cannot change after a team has paid it');
    });

    it('will not verify a team that has not paid', async () => {
      const unpaid = { id: 'team-1', tournamentId, captainUserId: userId, status: TournamentTeamStatus.Pending, paymentStatus: TournamentPaymentStatus.Unpaid };
      const { service, manager } = build({ tournament: fakeTournament({ entryFeeGel: 10 }), teamRows: [unpaid] });
      manager.findOneOrFail = jest.fn(async () => ({ ...unpaid }));
      await expect(service.adminSetTeamStatus(tournamentId, 'team-1', TournamentTeamStatus.Verified)).rejects.toThrow('This team has not paid the entry fee yet');
    });

    it('refunds exactly what was paid when staff reject a paid team', async () => {
      const paid = { id: 'team-1', tournamentId, captainUserId: userId, name: 'W', status: TournamentTeamStatus.Pending, paymentStatus: TournamentPaymentStatus.Paid, entryFeePaid: 40 };
      const { service, manager, wallet, teams } = build({ tournament: fakeTournament({ entryFeeGel: 10, teamSize: 4 }), teamRows: [paid] });
      manager.findOneOrFail = jest.fn(async () => ({ ...paid }));
      teams.findOneOrFail = jest.fn(async () => ({ ...paid, captain: { username: 'player_one' }, roster: [], createdAt: new Date() }));
      await service.adminSetTeamStatus(tournamentId, 'team-1', TournamentTeamStatus.Rejected);
      expect(wallet.refundTournamentEntry).toHaveBeenCalledWith(userId, 'team-1', 40, manager);
      expect(manager.update).toHaveBeenCalledWith(TournamentTeam, 'team-1', expect.objectContaining({ paymentStatus: TournamentPaymentStatus.Refunded }));
    });
  });

  describe('withdraw', () => {
    it('is refused once the tournament is in progress', async () => {
      const { service } = build({ tournament: fakeTournament({ status: TournamentStatus.InProgress }) });
      await expect(service.withdraw(tournamentId, userId)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('matches', () => {
    it('rejects a team playing itself', async () => {
      const { service } = build();
      await expect(service.adminCreateMatch(tournamentId, { teamAId: 'team-1', teamBId: 'team-1' })).rejects.toThrow('A team cannot play itself');
    });

    it('rejects teams from another tournament', async () => {
      const { service } = build({ teamRows: [{ id: 'team-1' }] });
      await expect(service.adminCreateMatch(tournamentId, { teamAId: 'team-1', teamBId: 'team-2', stage: TournamentMatchStage.Final })).rejects.toThrow(
        'Both teams must be registered in this tournament',
      );
    });
  });

  describe('create', () => {
    it('defaults status to Upcoming, team size to solo and an empty prize breakdown', async () => {
      const { service } = build();
      const tournament = await service.create({
        gameId: gameRow.id,
        name: 'New Cup',
        description: 'B'.repeat(20),
        prize: '500 GEL',
        startDate: '2026-12-01',
        maxPlayers: 32,
      });
      expect(tournament.status).toBe(TournamentStatus.Upcoming);
      expect(tournament.teamSize).toBe(1);
      expect(tournament.prizes).toEqual({ places: [], specialRewards: [], note: null });
    });
  });

  describe('findPublicById', () => {
    it('reports players, teams and max teams', async () => {
      const { service } = build({ tournament: fakeTournament({ teamSize: 4, maxPlayers: 64 }), players: 8, teams: 2 });
      const result = await service.findPublicById(tournamentId);
      expect(result).toMatchObject({ gameName: 'PUBG Mobile', registeredCount: 8, teamCount: 2, maxTeams: 16, teamSize: 4 });
    });
  });
});
