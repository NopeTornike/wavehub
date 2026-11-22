import { MigrationInterface, QueryRunner } from 'typeorm';

// CS2 Team Finder (owner 2026-11-22): player profiles (role, hours, FACEIT, Steam ID64, Discord),
// teams with one membership per account, invites / join requests and a team chat.
export class TeamFinder1784400000000 implements MigrationInterface {
  name = 'TeamFinder1784400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "team_finder_profiles" (
      "userId" uuid NOT NULL,
      "role" character varying(10) NOT NULL,
      "hours" integer NOT NULL,
      "faceitUrl" character varying(200) NOT NULL,
      "faceitNickname" character varying(40) NOT NULL,
      "faceitPlayerId" character varying(64),
      "faceitLevel" integer,
      "faceitElo" integer,
      "faceitVerified" boolean NOT NULL DEFAULT false,
      "checkedAt" TIMESTAMP WITH TIME ZONE,
      "steamId64" character varying(17) NOT NULL,
      "discord" character varying(40) NOT NULL,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_team_finder_profiles" PRIMARY KEY ("userId"),
      CONSTRAINT "CHK_team_finder_profiles_role" CHECK ("role" IN ('awp', 'igl', 'rifle')),
      CONSTRAINT "FK_team_finder_profiles_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await queryRunner.query(`CREATE TABLE "team_finder_teams" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "name" character varying(30) NOT NULL,
      "tag" character varying(6),
      "description" character varying(200),
      "logoUrl" character varying,
      "captainId" uuid NOT NULL,
      "levelMin" integer,
      "levelMax" integer,
      "trainingTime" character varying(40),
      "status" character varying(12) NOT NULL DEFAULT 'recruiting',
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_team_finder_teams" PRIMARY KEY ("id"),
      CONSTRAINT "CHK_team_finder_teams_status" CHECK ("status" IN ('recruiting', 'closed')),
      CONSTRAINT "FK_team_finder_teams_captain" FOREIGN KEY ("captainId") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_team_finder_teams_tname" ON "team_finder_teams" (lower("name"))`);
    await queryRunner.query(`CREATE TABLE "team_finder_members" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "teamId" uuid NOT NULL,
      "userId" uuid NOT NULL,
      "role" character varying(10) NOT NULL,
      "joinedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_team_finder_members" PRIMARY KEY ("id"),
      CONSTRAINT "FK_team_finder_members_team" FOREIGN KEY ("teamId") REFERENCES "team_finder_teams"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_team_finder_members_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_team_finder_members_user" ON "team_finder_members" ("userId")`);
    await queryRunner.query(`CREATE INDEX "IDX_team_finder_members_team" ON "team_finder_members" ("teamId")`);
    await queryRunner.query(`CREATE TABLE "team_finder_invites" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "teamId" uuid NOT NULL,
      "userId" uuid NOT NULL,
      "kind" character varying(10) NOT NULL,
      "status" character varying(12) NOT NULL DEFAULT 'pending',
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_team_finder_invites" PRIMARY KEY ("id"),
      CONSTRAINT "CHK_team_finder_invites_kind" CHECK ("kind" IN ('invite', 'request')),
      CONSTRAINT "FK_team_finder_invites_team" FOREIGN KEY ("teamId") REFERENCES "team_finder_teams"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_team_finder_invites_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    // At most one open invite / request per team and player.
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_team_finder_invites_open" ON "team_finder_invites" ("teamId", "userId") WHERE "status" = 'pending'`);
    await queryRunner.query(`CREATE INDEX "IDX_team_finder_invites_user" ON "team_finder_invites" ("userId", "status")`);
    await queryRunner.query(`CREATE TABLE "team_finder_messages" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "teamId" uuid NOT NULL,
      "userId" uuid NOT NULL,
      "body" character varying(500) NOT NULL,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_team_finder_messages" PRIMARY KEY ("id"),
      CONSTRAINT "FK_team_finder_messages_team" FOREIGN KEY ("teamId") REFERENCES "team_finder_teams"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_team_finder_messages_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await queryRunner.query(`CREATE INDEX "IDX_team_finder_messages_team" ON "team_finder_messages" ("teamId", "createdAt")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "team_finder_messages"`);
    await queryRunner.query(`DROP TABLE "team_finder_invites"`);
    await queryRunner.query(`DROP TABLE "team_finder_members"`);
    await queryRunner.query(`DROP TABLE "team_finder_teams"`);
    await queryRunner.query(`DROP TABLE "team_finder_profiles"`);
  }
}
