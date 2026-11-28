import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn } from 'typeorm';
import { IdentityStatus, WithdrawMethod, WithdrawStatus } from '@wavehub/shared-types';
import { User } from '../users/user.entity';

// A seller's payout request. `amountWaveCoin` is debited from `users.wavecoinBalance` the moment
// this row (and its matching WalletService.holdForWithdrawal ledger entry) is created — see
// withdrawals.service.ts and wallet/CLAUDE.md — not deferred until an admin approves it.
@Entity('withdraw_requests')
export class WithdrawRequest {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  sellerId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'sellerId' })
  seller: User;

  @Column({ type: 'integer' })
  amountWaveCoin: number;

  @Column({ type: 'varchar' })
  method: WithdrawMethod;

  // Free-form payout details matching `method` (PayPal email, Wise account, or bank account +
  // IBAN + SWIFT per SPECIFICATION.md §5.6) — not broken into typed columns since the shape
  // genuinely varies by method and there's no seller-profile payout-details table yet to source
  // this from instead; the seller supplies it fresh on each request for now.
  @Column({ type: 'jsonb' })
  payoutDetails: Record<string, string>;

  // Bank transfer details as typed columns (round 10); `payoutDetails` keeps the same values for
  // older readers and carries the email for PayPal / Wise.
  @Column({ type: 'varchar', length: 120, nullable: true })
  accountHolderName: string | null;

  @Column({ type: 'varchar', length: 34, nullable: true })
  iban: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  bankName: string | null;

  // The seller's identity status at the moment they asked.
  @Column({ type: 'varchar', length: 12, nullable: true })
  identityStatusAtRequest: IdentityStatus | null;

  // The bank's transaction number, required when staff mark a bank transfer completed.
  @Column({ type: 'varchar', length: 80, nullable: true })
  bankTransactionRef: string | null;

  @Column({ type: 'varchar', default: WithdrawStatus.Pending })
  status: WithdrawStatus;

  // Required for a Rejected outcome per the source spec ("required reject reason") — also used
  // for a Completed note (e.g. a payout reference) though that's optional in practice.
  @Column({ type: 'text', nullable: true })
  adminNote: string | null;

  @Column({ type: 'uuid', nullable: true })
  processedBy: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  processedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
