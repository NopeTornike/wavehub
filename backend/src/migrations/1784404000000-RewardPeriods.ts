import { MigrationInterface, QueryRunner } from 'typeorm';

// User Hub leaderboard periods (owner 2026-12-04: "the leaderboard should run for a month — this one
// until 25 January"). The leaderboard and its Top 3 prizes used to settle every Monday–Sunday week;
// now each competition is a row here (Tbilisi days, `endDay` inclusive). The first one takes over
// the current week (started Monday 2026-11-30) and runs through 2027-01-25; after that the service
// opens the next one automatically, one calendar month long. `reward_wins.weekStart` now holds the
// period's start day (old rows keep their week).
export class RewardPeriods1784404000000 implements MigrationInterface {
  name = 'RewardPeriods1784404000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "reward_periods" (
      "startDay" date PRIMARY KEY,
      "endDay" date NOT NULL,
      "finalizedAt" TIMESTAMP WITH TIME ZONE,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "CHK_reward_periods_range" CHECK ("endDay" >= "startDay")
    )`);
    await queryRunner.query(`INSERT INTO "reward_periods" ("startDay", "endDay") VALUES ('2026-11-30', '2027-01-25')`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "reward_periods"`);
  }
}
