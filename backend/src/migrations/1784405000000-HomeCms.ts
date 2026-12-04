import { MigrationInterface, QueryRunner } from 'typeorm';

// Home page CMS (owner 2026-12-04): the service picture cards become rows staff edit (image, texts,
// link, colour, wide / square, hide, order) and each home section can be hidden. The seed is the
// home page as it is today — the same 7 cards with the bundled art — so nothing changes on deploy.
export class HomeCms1784405000000 implements MigrationInterface {
  name = 'HomeCms1784405000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "home_service_cards" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "title" character varying(40) NOT NULL,
      "subtitle" character varying(60) NOT NULL DEFAULT '',
      "linkUrl" character varying(300) NOT NULL,
      "imageUrl" character varying(300),
      "art" character varying(10),
      "tone" character varying(10) NOT NULL DEFAULT 'pink',
      "wide" boolean NOT NULL DEFAULT false,
      "requiresFeature" character varying(20),
      "visible" boolean NOT NULL DEFAULT true,
      "sortOrder" integer NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_home_service_cards" PRIMARY KEY ("id"),
      CONSTRAINT "CHK_home_service_cards_tone" CHECK ("tone" IN ('pink', 'violet', 'cyan', 'gold')),
      CONSTRAINT "CHK_home_service_cards_art" CHECK ("art" IS NULL OR "art" = 'chest'),
      CONSTRAINT "CHK_home_service_cards_feature" CHECK ("requiresFeature" IS NULL OR "requiresFeature" IN ('rewardsHub', 'teamFinder'))
    )`);
    await queryRunner.query(`INSERT INTO "home_service_cards" ("title", "subtitle", "linkUrl", "imageUrl", "art", "tone", "wide", "requiresFeature", "sortOrder") VALUES
      ('Marketplace', 'Accounts • Items', '/marketplace', '/assets/sell/account-card.jpg', NULL, 'pink', false, NULL, 10),
      ('Tournaments', 'Compete • Win', '/tournaments', '/assets/pubg-mobile-marketplace-cover.webp', NULL, 'violet', false, NULL, 20),
      ('Coaching', 'Learn • Improve', '/coaching', '/assets/cs2-marketplace-photo.webp', NULL, 'cyan', false, NULL, 30),
      ('Rewards', 'Tasks • Earn', '/hub', NULL, 'chest', 'gold', false, 'rewardsHub', 40),
      ('Team Finder', 'CS2 • 5v5', '/team-finder', '/assets/cs2-marketplace-cover.webp', NULL, 'violet', false, 'teamFinder', 50),
      ('CS2 SKINS', 'Skins • Knives • Gloves', '/marketplace?type=skin&game=cs2', '/assets/sell/cs2-skins-card.jpg', NULL, 'gold', true, NULL, 60),
      ('Individual Services', 'Boosting • Custom', '/services', '/assets/sell/services-card.jpg', NULL, 'pink', true, NULL, 70)`);
    await queryRunner.query(`CREATE TABLE "home_sections" (
      "key" character varying(30) NOT NULL,
      "visible" boolean NOT NULL DEFAULT true,
      "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_home_sections" PRIMARY KEY ("key")
    )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "home_sections"`);
    await queryRunner.query(`DROP TABLE "home_service_cards"`);
  }
}
