import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Not, In, Repository } from 'typeorm';
import { DisputeStatus, IdentityStatus, NotificationType, WithdrawMethod, WithdrawStatus } from '@wavehub/shared-types';
import type { AdminWithdrawRequestSummary, PublicWalletBalance, PublicWithdrawRequest } from '@wavehub/shared-types';
import { WithdrawRequest } from './withdraw-request.entity';
import { Dispute } from '../disputes/dispute.entity';
import { assertValidTransition } from './withdraw-lifecycle';
import { CreateWithdrawRequestDto } from './dto/create-withdraw-request.dto';
import { WalletService } from '../wallet/wallet.service';
import { roundMoney } from '../wallet/money';
import { NotificationsService } from '../notifications/notifications.service';
import { PlatformSettingsService } from '../settings/platform-settings.service';
import { withTransactionRetry } from '../wallet/transaction-retry.util';
import { User } from '../users/user.entity';

// IBAN: strip spaces, upper-case, then the ISO 13616 mod-97 check (move the first four characters
// to the end, letters → 10..35, remainder must be 1). Returns the normalised IBAN or null.
export function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(iban)) return null;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of moved) {
    const digits = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1 ? iban : null;
}

const STATUS_LABELS_KA: Record<WithdrawStatus, string> = {
  [WithdrawStatus.Pending]: 'მოლოდინში',
  [WithdrawStatus.Processing]: 'განხილვაშია',
  [WithdrawStatus.Completed]: 'შესრულებულია',
  [WithdrawStatus.Rejected]: 'უარყოფილია',
  [WithdrawStatus.Cancelled]: 'გაუქმებულია',
};

@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);

  constructor(
    @InjectRepository(WithdrawRequest) private readonly withdrawals: Repository<WithdrawRequest>,
    @InjectRepository(Dispute) private readonly disputes: Repository<Dispute>,
    private readonly dataSource: DataSource,
    private readonly wallet: WalletService,
    private readonly notifications: NotificationsService,
    private readonly platformSettings: PlatformSettingsService,
  ) {}

  // Gated on: amount >= the admin-configured minimum (backend/src/settings/), no active dispute
  // for this seller (any status that isn't Resolved/Closed — a fresh Open dispute should block
  // just as much as one already UnderReview), and amount <= the derived availableToWithdraw
  // ceiling (see WalletService#getBalanceSummary for why that's capped at the current wallet
  // balance, not just cleared earnings). The WithdrawRequest insert and the wallet hold happen in
  // one transaction — same "atomic, not compensated after the fact" principle as
  // OrdersService.purchase.
  async request(sellerId: string, dto: CreateWithdrawRequestDto): Promise<PublicWithdrawRequest> {
    const minWithdrawal = await this.platformSettings.getMinWithdrawalWaveCoin();
    if (dto.amountWaveCoin < minWithdrawal) {
      throw new ForbiddenException(`Minimum withdrawal is ${minWithdrawal} WaveCoin`);
    }

    const activeDispute = await this.disputes.findOne({
      where: { sellerId, status: Not(In([DisputeStatus.Resolved, DisputeStatus.Closed])) },
    });
    if (activeDispute) {
      throw new ForbiddenException('Withdrawals are blocked while you have an active dispute');
    }

    let bank: { accountHolderName: string; iban: string; bankName: string } | null = null;
    if (dto.method === WithdrawMethod.BankTransfer) {
      const iban = normalizeIban(dto.iban ?? '');
      if (!iban) throw new BadRequestException('Enter a valid IBAN');
      bank = { accountHolderName: (dto.accountHolderName ?? '').trim(), iban, bankName: (dto.bankName ?? '').trim() };
    }

    const summary = await this.wallet.getBalanceSummary(sellerId);
    if (dto.amountWaveCoin > summary.availableToWithdraw) {
      throw new ForbiddenException('Requested amount exceeds your available balance');
    }

    const saved = await withTransactionRetry(() => this.dataSource.transaction(async (manager) => {
      // Lock the seller's row before the request insert's FK takes a shared lock on it — see
      // WalletService.lockAccount (prevents same-user 40P01 deadlocks).
      await this.wallet.lockAccount(sellerId, manager);
      // Identity status as it was when the request was made — staff see both it and today's.
      const seller = await manager.findOne(User, { where: { id: sellerId }, select: { id: true, identityStatus: true } });
      const request = manager.create(WithdrawRequest, {
        sellerId,
        amountWaveCoin: dto.amountWaveCoin,
        method: dto.method,
        payoutDetails: bank ? {} : (dto.payoutDetails ?? {}),
        accountHolderName: bank?.accountHolderName ?? null,
        iban: bank?.iban ?? null,
        bankName: bank?.bankName ?? null,
        identityStatusAtRequest: (seller?.identityStatus as IdentityStatus) ?? IdentityStatus.Unverified,
        status: WithdrawStatus.Pending,
      });
      const savedRequest = await manager.save(request);
      await this.wallet.holdForWithdrawal(sellerId, dto.amountWaveCoin, savedRequest.id, manager);
      return savedRequest;
    }));

    // Payouts are processed by Super Admin only (withdrawals.controller).
    await this.notifications.notifyStaff([], 'გატანის ახალი მოთხოვნა', `${saved.amountWaveCoin} GEL`, '/admin/withdrawals', `withdrawal:${saved.id}`);
    return this.toPublic(saved);
  }

  async listMine(sellerId: string): Promise<PublicWithdrawRequest[]> {
    const rows = await this.withdrawals.find({ where: { sellerId }, order: { createdAt: 'DESC' } });
    return rows.map((row) => this.toPublic(row));
  }

  // Backs the admin `GET withdrawals/pending` route: the open queue — Pending and Processing
  // ("under review", round 10), oldest first.
  async listPending(): Promise<AdminWithdrawRequestSummary[]> {
    const rows = await this.withdrawals.find({
      where: { status: In([WithdrawStatus.Pending, WithdrawStatus.Processing]) },
      relations: ['seller'],
      order: { createdAt: 'ASC' },
    });
    return this.toAdminRows(rows);
  }

  // Round 10 (owner): transfer history — processed requests (completed / rejected / cancelled),
  // newest first, with who processed them and the bank transaction number.
  async listHistory(limit = 200): Promise<AdminWithdrawRequestSummary[]> {
    const rows = await this.withdrawals.find({
      where: { status: In([WithdrawStatus.Completed, WithdrawStatus.Rejected, WithdrawStatus.Cancelled]) },
      relations: ['seller'],
      order: { processedAt: 'DESC', createdAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), 500),
    });
    return this.toAdminRows(rows);
  }

  private async toAdminRows(rows: WithdrawRequest[]): Promise<AdminWithdrawRequestSummary[]> {
    const staffIds = [...new Set(rows.map((r) => r.processedBy).filter((id): id is string => !!id))];
    const staff = staffIds.length
      ? await this.dataSource.getRepository(User).find({ where: { id: In(staffIds) }, select: { id: true, username: true } })
      : [];
    const staffName = new Map(staff.map((u) => [u.id, u.username]));
    return rows.map((row) => ({
      id: row.id,
      sellerId: row.sellerId,
      sellerUsername: row.seller.username,
      sellerName: [row.seller.firstName, row.seller.lastName].filter(Boolean).join(' ') || null,
      amountWaveCoin: row.amountWaveCoin,
      method: row.method,
      payoutDetails: row.payoutDetails ?? {},
      accountHolderName: row.accountHolderName ?? null,
      iban: row.iban ?? null,
      bankName: row.bankName ?? null,
      identityStatusAtRequest: (row.identityStatusAtRequest as IdentityStatus) ?? null,
      identityStatus: (row.seller.identityStatus as IdentityStatus) ?? IdentityStatus.Unverified,
      status: row.status,
      adminNote: row.adminNote ?? null,
      bankTransactionRef: row.bankTransactionRef ?? null,
      processedByUsername: row.processedBy ? staffName.get(row.processedBy) ?? null : null,
      processedAt: row.processedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async cancel(sellerId: string, id: string): Promise<PublicWithdrawRequest> {
    const request = await this.getOwnedOrThrow(sellerId, id);
    assertValidTransition(request.status, WithdrawStatus.Cancelled);

    await this.dataSource.transaction(async (manager) => {
      await manager.update(WithdrawRequest, id, { status: WithdrawStatus.Cancelled, processedAt: new Date() });
      await this.wallet.reverseWithdrawal(sellerId, request.amountWaveCoin, id, manager);
    });

    return this.toPublic({ ...request, status: WithdrawStatus.Cancelled });
  }

  // Admin-only — reached via a guarded route (backend/src/admin/CLAUDE.md); this method itself
  // does no role checking. `Rejected` reverses the held funds back to the seller; `Processing`
  // and `Completed` are administrative status updates only — the money already left the seller's
  // spendable balance the moment the request was created.
  async process(adminId: string, id: string, status: WithdrawStatus, note?: string, bankTransactionRef?: string): Promise<PublicWithdrawRequest> {
    const request = await this.withdrawals.findOne({ where: { id } });
    if (!request) {
      throw new NotFoundException('Withdrawal request not found');
    }
    assertValidTransition(request.status, status);
    const ref = bankTransactionRef?.trim() || null;
    if (status === WithdrawStatus.Completed && request.method === WithdrawMethod.BankTransfer && !ref) {
      throw new BadRequestException('Enter the bank transaction number to complete a bank transfer');
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.update(WithdrawRequest, id, {
        status,
        adminNote: note ?? null,
        ...(status === WithdrawStatus.Completed && ref ? { bankTransactionRef: ref } : {}),
        processedBy: adminId,
        // "Under review" isn't a final decision: it records who picked it up, not a processed time.
        processedAt: status === WithdrawStatus.Processing ? null : new Date(),
      });
      if (status === WithdrawStatus.Rejected) {
        await this.wallet.reverseWithdrawal(request.sellerId, request.amountWaveCoin, id, manager);
      }
    });

    try {
      await this.notifications.emit(
        request.sellerId,
        NotificationType.WithdrawalStatusChanged,
        'გატანის მოთხოვნის სტატუსი შეიცვალა',
        `თქვენი გატანის მოთხოვნა (${request.amountWaveCoin} GEL) ${STATUS_LABELS_KA[status]}${note ? `: ${note}` : ''}`,
        { withdrawRequestId: id },
      );
    } catch (err) {
      this.logger.error(`Failed to notify seller ${request.sellerId} of withdrawal status change`, err as Error);
    }

    const updated = await this.withdrawals.findOne({ where: { id } });
    return this.toPublic(updated!);
  }

  // Composes WalletService's ledger-derived numbers with this module's own WithdrawRequest sums
  // into the full PublicWalletBalance the frontend renders — see wallet/CLAUDE.md for why that
  // composition happens here and not in WalletService itself (dependency direction: this module
  // depends on wallet, not the other way around).
  async getBalanceSummary(sellerId: string): Promise<PublicWalletBalance> {
    const base = await this.wallet.getBalanceSummary(sellerId);
    const pendingWithdrawal = await this.sumWithdrawRequests(sellerId, [
      WithdrawStatus.Pending,
      WithdrawStatus.Processing,
    ]);
    const totalWithdrawn = await this.sumWithdrawRequests(sellerId, [WithdrawStatus.Completed]);
    // Wallet page cards (owner 2026-10-15: "the information must be real"). Escrow = what the user
    // paid for orders / sessions that are still open (the buyer fee is part of what's held);
    // deposited = every BOG top-up credited. Both straight from the rows, never from a page of
    // transactions.
    const [money] = await this.withdrawals.query(
      `SELECT
         COALESCE((SELECT SUM("buyerTotalWaveCoin") FROM "orders" WHERE "buyerId" = $1 AND "status" IN ('paid', 'in_progress', 'delivered', 'disputed')), 0)
           + COALESCE((SELECT SUM("priceWaveCoin") FROM "coaching_sessions" WHERE "buyerId" = $1 AND "status" IN ('scheduled', 'in_progress', 'awaiting_confirmation', 'disputed')), 0) AS "inEscrow",
         COALESCE((SELECT SUM("amountWaveCoin") FROM "wallet_ledger_entries" WHERE "userId" = $1 AND "type" = 'topup'), 0) AS "totalToppedUp"`,
      [sellerId],
    );
    return { ...base, pendingWithdrawal, totalWithdrawn, inEscrow: roundMoney(Number(money.inEscrow)), totalToppedUp: roundMoney(Number(money.totalToppedUp)) };
  }

  private async sumWithdrawRequests(sellerId: string, statuses: WithdrawStatus[]): Promise<number> {
    const result = await this.withdrawals
      .createQueryBuilder('w')
      .select('COALESCE(SUM(w.amountWaveCoin), 0)', 'sum')
      .where('w.sellerId = :sellerId', { sellerId })
      .andWhere('w.status IN (:...statuses)', { statuses })
      .getRawOne<{ sum: string }>();
    return Number(result?.sum ?? 0);
  }

  private async getOwnedOrThrow(sellerId: string, id: string): Promise<WithdrawRequest> {
    const request = await this.withdrawals.findOne({ where: { id } });
    if (!request) {
      throw new NotFoundException('Withdrawal request not found');
    }
    if (request.sellerId !== sellerId) {
      throw new ForbiddenException("This withdrawal request doesn't belong to you");
    }
    return request;
  }

  private toPublic(request: WithdrawRequest): PublicWithdrawRequest {
    return {
      id: request.id,
      amountWaveCoin: request.amountWaveCoin,
      method: request.method,
      status: request.status,
      adminNote: request.adminNote,
      accountHolderName: request.accountHolderName ?? null,
      iban: request.iban ? maskIban(request.iban) : null,
      bankName: request.bankName ?? null,
      bankTransactionRef: request.bankTransactionRef ?? null,
      createdAt: request.createdAt.toISOString(),
      processedAt: request.processedAt?.toISOString() ?? null,
    };
  }
}

// The seller's own list shows the IBAN's country + last four only (it's on their screen, maybe shared).
export function maskIban(iban: string): string {
  return iban.length <= 8 ? iban : `${iban.slice(0, 4)} •••• ${iban.slice(-4)}`;
}
