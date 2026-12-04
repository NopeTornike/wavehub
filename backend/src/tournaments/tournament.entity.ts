import { moneyTransformer } from '../wallet/money';
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn } from 'typeorm';
import { TournamentStatus } from '@wavehub/shared-types';
import type { TournamentFeePer, TournamentFormat, TournamentPrizes } from '@wavehub/shared-types';
import { Game } from '../listings/game.entity';

// Admin-managed tournaments — teams register, staff verify teams and record matches/results (see
// CLAUDE.md). No automated matchmaking or prize payout.
@Entity('tournaments')
export class Tournament {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  gameId: string;

  @ManyToOne(() => Game)
  @JoinColumn({ name: 'gameId' })
  game: Game;

  @Column({ length: 70 })
  name: string;

  @Column({ type: 'text' })
  description: string;

  // Free text, not a structured amount — matches the static prototype's own flexible "5,000 GEL"
  // field. WaveHub doesn't automate tournament prize payouts (see Status); an admin who wants to
  // actually pay a winner does it through the existing withdrawal/admin-adjustment tooling.
  @Column({ length: 60 })
  prize: string;

  @Column({ type: 'varchar', default: TournamentStatus.Upcoming })
  status: TournamentStatus;

  @Column({ type: 'date' })
  startDate: string;

  @Column({ type: 'integer', default: 64 })
  maxPlayers: number;

  @Column({ type: 'varchar', nullable: true })
  coverImageUrl: string | null;

  // Admin-entered facts shown on the tournament page (format, mode, region, platform, times,
  // deadline, entry fee, team size, minimum rank, bracket, matches, eligibility, communication,
  // organizer) — a flat string bag, see TOURNAMENT_DETAIL_KEYS in shared-types.
  @Column({ type: 'jsonb', default: {} })
  details: Record<string, string>;

  @Column({ type: 'text', nullable: true })
  rules: string | null;

  // Players per team; 1 = solo. Capacity is `maxPlayers` players = floor(maxPlayers / teamSize) teams.
  @Column({ type: 'integer', default: 1 })
  teamSize: number;

  @Column({ type: 'jsonb', default: { places: [], specialRewards: [], note: null } })
  prizes: TournamentPrizes;

  // Group-table points (owner 2026-11-10): per recorded group win / loss, and the points a team needs
  // to leave the group (null = not announced). Shown on the hub's "my team" card and group tables.
  @Column({ type: 'integer', default: 3 })
  pointsPerWin: number;

  @Column({ type: 'integer', default: 0 })
  pointsPerLoss: number;

  @Column({ type: 'integer', nullable: true })
  qualifyPoints: number | null;

  // Owner 2026-11-14: versus (CS2) or battle_royale (PUBG) — see TournamentFormat.
  @Column({ type: 'varchar', length: 20, default: 'versus' })
  format: TournamentFormat;

  @Column({ type: 'integer', default: 2 })
  groupAdvance: number;

  @Column({ type: 'integer', default: 4 })
  semifinalAdvance: number;

  // Entry fee in GEL charged from the captain's balance (owner 2026-12-04); 0 = free.
  @Column({ type: 'numeric', precision: 10, scale: 2, default: 0, transformer: moneyTransformer })
  entryFeeGel: number;

  // 'player' = fee × teamSize, 'team' = one flat fee (shared-types tournamentEntryTotal).
  @Column({ type: 'varchar', length: 10, default: 'player' })
  entryFeePer: TournamentFeePer;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
