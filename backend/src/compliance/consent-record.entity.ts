import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { ConsentKind } from '@wavehub/shared-types';

// Append-only consent history (owner round 10): who agreed to which text version, when, and for
// which order / tournament / listing. Never updated or deleted by the app.
@Entity('consent_records')
export class ConsentRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 24 })
  kind: ConsentKind;

  @Column({ type: 'varchar', length: 20 })
  version: string;

  @Column({ type: 'uuid', nullable: true })
  orderId: string | null;

  @Column({ type: 'uuid', nullable: true })
  tournamentId: string | null;

  @Column({ type: 'uuid', nullable: true })
  listingId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
