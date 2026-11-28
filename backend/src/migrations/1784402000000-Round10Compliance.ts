import { MigrationInterface, QueryRunner } from 'typeorm';

// Owner round 10 (2026-11-28): date of birth + accepted terms version, staff-set identity status and
// seller type on users; an append-only consent history; typed bank fields + the bank's transaction
// number on withdrawals.
export class Round10Compliance1784402000000 implements MigrationInterface {
  name = 'Round10Compliance1784402000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users"
      ADD "dateOfBirth" date,
      ADD "termsVersion" character varying(20),
      ADD "identityStatus" character varying(12) NOT NULL DEFAULT 'unverified',
      ADD "sellerType" character varying(12) NOT NULL DEFAULT 'private',
      ADD "sellerTypeVerified" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(`CREATE TABLE "consent_records" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "userId" uuid NOT NULL,
      "kind" character varying(24) NOT NULL,
      "version" character varying(20) NOT NULL,
      "orderId" uuid,
      "tournamentId" uuid,
      "listingId" uuid,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_consent_records" PRIMARY KEY ("id"),
      CONSTRAINT "FK_consent_records_user" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await queryRunner.query(`CREATE INDEX "IDX_consent_records_user" ON "consent_records" ("userId", "createdAt")`);
    await queryRunner.query(`CREATE INDEX "IDX_consent_records_order" ON "consent_records" ("orderId") WHERE "orderId" IS NOT NULL`);
    await queryRunner.query(`CREATE INDEX "IDX_consent_records_tournament" ON "consent_records" ("tournamentId") WHERE "tournamentId" IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE "withdraw_requests"
      ADD "accountHolderName" character varying(120),
      ADD "iban" character varying(34),
      ADD "bankName" character varying(80),
      ADD "identityStatusAtRequest" character varying(12),
      ADD "bankTransactionRef" character varying(80)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "withdraw_requests" DROP COLUMN "bankTransactionRef", DROP COLUMN "identityStatusAtRequest", DROP COLUMN "bankName", DROP COLUMN "iban", DROP COLUMN "accountHolderName"`);
    await queryRunner.query(`DROP TABLE "consent_records"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "sellerTypeVerified", DROP COLUMN "sellerType", DROP COLUMN "identityStatus", DROP COLUMN "termsVersion", DROP COLUMN "dateOfBirth"`);
  }
}
