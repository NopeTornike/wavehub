import { MigrationInterface, QueryRunner } from 'typeorm';

// Paid tournament entry (owner 2026-12-04): the entry fee becomes a real amount charged from the
// captain's WaveCoin balance at registration. The fee used to be only staff text in
// details.entryFee ("25 ლარი / ადამიანზე"); its number is copied into entryFeeGel (per person unless
// the text says "team" / "გუნდ…"). Teams already registered for a paid tournament that hasn't
// started owe the fee: they become `unpaid` and wait (pending) until the captain pays.
export class TournamentEntryFees1784403000000 implements MigrationInterface {
  name = 'TournamentEntryFees1784403000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tournaments"
      ADD "entryFeeGel" numeric(10,2) NOT NULL DEFAULT 0,
      ADD "entryFeePer" character varying(10) NOT NULL DEFAULT 'player'`);
    await queryRunner.query(`ALTER TABLE "tournament_teams"
      ADD "paymentStatus" character varying(16) NOT NULL DEFAULT 'not_required',
      ADD "entryFeePaid" numeric(10,2),
      ADD "paidAt" TIMESTAMP WITH TIME ZONE,
      ADD "verifyOnPayment" boolean NOT NULL DEFAULT false`);

    await queryRunner.query(`UPDATE "tournaments" SET
      "entryFeeGel" = COALESCE(NULLIF(replace(substring("details"->>'entryFee' from '([0-9]+(?:[.,][0-9]{1,2})?)'), ',', '.'), '')::numeric, 0),
      "entryFeePer" = CASE WHEN lower("details"->>'entryFee') ~ '(გუნდ|team)' THEN 'team' ELSE 'player' END
      WHERE coalesce(trim("details"->>'entryFee'), '') <> ''`);

    // Only tournaments that haven't started: finished / running ones are history.
    await queryRunner.query(`UPDATE "tournament_teams" tt SET "paymentStatus" = 'unpaid'
      FROM "tournaments" t
      WHERE t."id" = tt."tournamentId" AND t."entryFeeGel" > 0 AND tt."status" <> 'rejected'
        AND t."status" IN ('draft', 'upcoming', 'open')`);
    // A team staff already verified (and every solo player) goes back to verified once it pays.
    await queryRunner.query(`UPDATE "tournament_teams" tt SET "status" = 'pending', "verifyOnPayment" = true
      FROM "tournaments" t
      WHERE t."id" = tt."tournamentId" AND tt."paymentStatus" = 'unpaid' AND (tt."status" = 'verified' OR t."teamSize" = 1)`);
    await queryRunner.query(`CREATE INDEX "IDX_tournament_teams_unpaid" ON "tournament_teams" ("captainUserId") WHERE "paymentStatus" = 'unpaid'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_tournament_teams_unpaid"`);
    await queryRunner.query(`ALTER TABLE "tournament_teams" DROP COLUMN "verifyOnPayment", DROP COLUMN "paidAt", DROP COLUMN "entryFeePaid", DROP COLUMN "paymentStatus"`);
    await queryRunner.query(`ALTER TABLE "tournaments" DROP COLUMN "entryFeePer", DROP COLUMN "entryFeeGel"`);
  }
}
