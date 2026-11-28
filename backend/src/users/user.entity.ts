import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';
import { moneyTransformer } from '../wallet/money';
import { AdminRole, IdentityStatus, SellerType, UserStatus } from '@wavehub/shared-types';
import type { StaffGameScopes } from '@wavehub/shared-types';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  username: string;

  @Column({ unique: true })
  email: string;

  @Column()
  firstName: string;

  @Column()
  lastName: string;

  @Column({ select: false })
  passwordHash: string;

  @Column({ default: 'buyer' })
  role: 'buyer' | 'seller';

  @Column({ type: 'varchar', default: UserStatus.PendingVerification })
  status: UserStatus;

  @Column({ type: 'timestamptz', nullable: true })
  emailVerifiedAt: Date | null;

  // Buyer-spendable balance. Never write to this column directly — every change must go through
  // WalletService so a matching wallet_ledger_entries row is written in the same transaction. See
  // backend/src/wallet/CLAUDE.md.
  // numeric(14,2) since 2026-10-03 (exact buyer fees) — see wallet/money.ts.
  @Column({ type: 'numeric', precision: 14, scale: 2, default: 0, transformer: moneyTransformer })
  wavecoinBalance: number;

  // Seller-level rating aggregate — meaningless for a user with no listings, only ever populated
  // for sellers in practice. Lives here as a pragmatic stopgap (there's no `seller_profiles` table
  // yet — see build-plan schema notes); move it there if/when that table gets built rather than
  // adding a second copy. Recomputed by ReviewsService, never edited directly.
  @Column({ type: 'numeric', precision: 3, scale: 2, nullable: true })
  sellerRatingAvg: string | null;

  @Column({ type: 'integer', default: 0 })
  sellerRatingCount: number;

  // Null for every ordinary buyer/seller — only set for staff accounts. Lives directly on `User`
  // as a pragmatic stopgap (same precedent as `wavecoinBalance`/`sellerRatingAvg` above), not a
  // separate `staff` table — SPECIFICATION.md §5.13.7 flagged the separate-table question as
  // genuinely open (unanswered by the client) rather than silently resolving it; revisit if staff
  // accounts ever need fields that don't make sense on a buyer/seller row. Never write to this
  // directly outside an admin-account-management flow (none exists yet — there's no way to grant
  // this role via the API today, only a direct DB update).
  @Column({ type: 'varchar', nullable: true })
  adminRole: AdminRole | null;

  // Game Manager's games, per area (backend/src/admin/staff-scope.ts). Null for everyone else.
  @Column({ type: 'jsonb', nullable: true })
  staffScopes: StaffGameScopes | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  // Free-text reason from the most recent suspend/ban action (or null once unbanned/restored) —
  // shown on the account itself for a quick "why" without joining audit_logs. The full history of
  // every moderation action still lives in audit_logs; this is only ever the latest one.
  @Column({ type: 'varchar', nullable: true })
  moderationReason: string | null;

  // Stamped by AuthGuard (at most once a minute per account — UsersService#touchLastSeen) and only
  // ever read as an aggregate count for the sidebar's "N online" pill (backend/src/community/). Never
  // exposed per-user in any public response.
  @Column({ type: 'timestamptz', nullable: true })
  lastSeenAt: Date | null;

  // Session revocation (2026-11-28): AuthGuard rejects any session token issued before this moment.
  // Set by a password reset and by "log out on all devices", so a stolen cookie dies with them.
  @Column({ type: 'timestamptz', nullable: true, select: false })
  sessionsValidAfter: Date | null;

  // Round 10 compliance (backend/src/compliance/). The date of birth is set once by the user (staff
  // can correct it); `termsVersion` = the last terms version they accepted.
  @Column({ type: 'date', nullable: true })
  dateOfBirth: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  termsVersion: string | null;

  // Staff-set after checking an ID document (Admin → Users); shown on withdrawal requests.
  @Column({ type: 'varchar', length: 12, default: IdentityStatus.Unverified })
  identityStatus: IdentityStatus;

  // Private / Business / Official, shown on the product page; staff manage and verify it.
  @Column({ type: 'varchar', length: 12, default: SellerType.Private })
  sellerType: SellerType;

  @Column({ type: 'boolean', default: false })
  sellerTypeVerified: boolean;

  // Public profile details, edited on the Settings page (users/profile.controller.ts).
  @Column({ type: 'varchar', length: 300, nullable: true })
  bio: string | null;

  // URL returned by StorageService for an uploaded, byte-sniffed image.
  @Column({ type: 'varchar', nullable: true })
  avatarUrl: string | null;

  // Self-entered public "game profile" (docs/design-mockups/12) — shown as the user wrote them.
  @Column({ type: 'varchar', length: 60, nullable: true })
  location: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  tagline: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  platform: string | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  preferredRole: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  achievement: string | null;

  // What the profile's title chip says (owner 2026-10-15). Null = automatic (Coach / Seller /
  // Player from real data). A user may pick Seller / Coach only while they really are one;
  // staff may set anything (`profileTitleByStaff`), which the user can't override.
  @Column({ type: 'varchar', length: 30, nullable: true })
  profileTitle: string | null;

  @Column({ type: 'boolean', default: false })
  profileTitleByStaff: boolean;

  // Email copies of important notifications (NotificationsService#emit); the user can switch them off.
  @Column({ type: 'boolean', default: true })
  emailNotifications: boolean;

  // Trust & Safety watchlist (trust/) — adds to the risk score; staff-only.
  @Column({ type: 'boolean', default: false })
  flagged: boolean;

  // Up to two ids into `games` — the profile's "main games".
  @Column({ type: 'uuid', array: true, default: () => "'{}'" })
  mainGameIds: string[];
}
