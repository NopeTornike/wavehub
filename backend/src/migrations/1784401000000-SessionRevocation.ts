import { MigrationInterface, QueryRunner } from 'typeorm';

// Session revocation (2026-11-28): tokens issued before users."sessionsValidAfter" are rejected by
// AuthGuard. Set by a password reset and by POST /auth/logout-all.
export class SessionRevocation1784401000000 implements MigrationInterface {
  name = 'SessionRevocation1784401000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" ADD "sessionsValidAfter" TIMESTAMP WITH TIME ZONE`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "sessionsValidAfter"`);
  }
}
