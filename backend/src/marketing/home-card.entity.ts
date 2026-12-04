import { Column, CreateDateColumn, Entity, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { HomeCardFeature, HomeCardTone } from '@wavehub/shared-types';

// A home page service picture card (Admin → Home page; marketing/CLAUDE.md "Home page CMS").
@Entity('home_service_cards')
export class HomeServiceCard {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 40 })
  title: string;

  @Column({ type: 'varchar', length: 60, default: '' })
  subtitle: string;

  // A site path ("/coaching") or an https URL — same rule as banner links.
  @Column({ type: 'varchar', length: 300 })
  linkUrl: string;

  // An upload (StorageService) or a bundled /assets path from the seed.
  @Column({ type: 'varchar', length: 300, nullable: true })
  imageUrl: string | null;

  // 'chest' draws the Rewards chest when the card has no photo.
  @Column({ type: 'varchar', length: 10, nullable: true })
  art: 'chest' | null;

  @Column({ type: 'varchar', length: 10, default: 'pink' })
  tone: HomeCardTone;

  @Column({ type: 'boolean', default: false })
  wide: boolean;

  @Column({ type: 'varchar', length: 20, nullable: true })
  requiresFeature: HomeCardFeature | null;

  @Column({ type: 'boolean', default: true })
  visible: boolean;

  @Column({ type: 'integer', default: 0 })
  sortOrder: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

// Show / hide per home section. A key without a row is visible.
@Entity('home_sections')
export class HomeSection {
  @PrimaryColumn({ type: 'varchar', length: 30 })
  key: string;

  @Column({ type: 'boolean', default: true })
  visible: boolean;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
