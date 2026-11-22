import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, OneToOne, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { TeamFinderInviteKind, TeamFinderInviteStatus, TeamFinderRole, TeamFinderTeamStatus } from '@wavehub/shared-types';
import { User } from '../users/user.entity';

// CS2 Team Finder (owner 2026-11-22). One profile per account; FACEIT numbers are only trusted when
// `faceitVerified` (fetched by the server from the FACEIT Data API).
@Entity('team_finder_profiles')
export class TeamFinderProfileEntity {
  @PrimaryColumn('uuid')
  userId: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'varchar', length: 10 })
  role: TeamFinderRole;

  @Column({ type: 'integer' })
  hours: number;

  @Column({ type: 'varchar', length: 200 })
  faceitUrl: string;

  @Column({ type: 'varchar', length: 40 })
  faceitNickname: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  faceitPlayerId: string | null;

  // Verified: FACEIT's CS2 skill level; otherwise the level the player chose.
  @Column({ type: 'integer', nullable: true })
  faceitLevel: number | null;

  @Column({ type: 'integer', nullable: true })
  faceitElo: number | null;

  @Column({ type: 'boolean', default: false })
  faceitVerified: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  checkedAt: Date | null;

  @Column({ type: 'varchar', length: 17 })
  steamId64: string;

  @Column({ type: 'varchar', length: 40 })
  discord: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('team_finder_teams')
export class TeamFinderTeamEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ length: 30 })
  name: string;

  @Column({ type: 'varchar', length: 6, nullable: true })
  tag: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  description: string | null;

  @Column({ type: 'varchar', nullable: true })
  logoUrl: string | null;

  @Column({ type: 'uuid' })
  captainId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'captainId' })
  captain: User;

  @Column({ type: 'integer', nullable: true })
  levelMin: number | null;

  @Column({ type: 'integer', nullable: true })
  levelMax: number | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  trainingTime: string | null;

  @Column({ type: 'varchar', length: 12, default: 'recruiting' })
  status: TeamFinderTeamStatus;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

// One account is on at most one team (unique userId).
@Entity('team_finder_members')
export class TeamFinderMemberEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  teamId: string;

  @ManyToOne(() => TeamFinderTeamEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'teamId' })
  team: TeamFinderTeamEntity;

  @Index('UQ_team_finder_members_user', { unique: true })
  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'varchar', length: 10 })
  role: TeamFinderRole;

  @CreateDateColumn({ type: 'timestamptz' })
  joinedAt: Date;
}

// invite = the captain asked a player; request = a player asked to join.
@Entity('team_finder_invites')
export class TeamFinderInviteEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  teamId: string;

  @ManyToOne(() => TeamFinderTeamEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'teamId' })
  team: TeamFinderTeamEntity;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'varchar', length: 10 })
  kind: TeamFinderInviteKind;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status: TeamFinderInviteStatus;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('team_finder_messages')
export class TeamFinderMessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  teamId: string;

  @ManyToOne(() => TeamFinderTeamEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'teamId' })
  team: TeamFinderTeamEntity;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'varchar', length: 500 })
  body: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
