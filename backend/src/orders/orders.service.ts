import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, LessThanOrEqual, Repository } from 'typeorm';
import { AdminRole, KeyInventoryStatus, ListingStatus, ListingType, NotificationType, OrderStatus, UserStatus, MessageType, ConsentKind } from '@wavehub/shared-types';
import { recordConsent } from '../compliance/consent.util';
import type { AdminOrderPage, AdminOrderParty, OrderQuote, PublicOrderDetail, PublicOrderSummary } from '@wavehub/shared-types';
import { Order } from './order.entity';
import { OrderDeliveryFile } from './order-delivery-file.entity';
import { Listing } from '../listings/listing.entity';
import { Package } from '../listings/package.entity';
import type { ListingImage } from '../listings/listing-image.entity';
import { ServiceDetails } from '../listings/service-details.entity';
import { ItemDetails } from '../listings/item-details.entity';
import { ListingKeyInventory } from '../listings/listing-key-inventory.entity';
import { decryptKeyValue } from '../listings/key-encryption.util';
import { assertValidTransition } from './order-lifecycle';
import { assertValidTransition as assertValidListingTransition } from '../listings/listing-lifecycle';
import { validateRequirementsAnswers } from './requirements-validator';
import { PurchaseOrderDto } from './dto/purchase-order.dto';
import { WalletService } from '../wallet/wallet.service';
import { calculateBuyerFee } from '../wallet/fee.util';
import { formatGel } from '../wallet/money';
import { StorageService } from '../storage/storage.service';
import { ChatService } from '../chat/chat.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PlatformSettingsService } from '../settings/platform-settings.service';
import { withTransactionRetry } from '../wallet/transaction-retry.util';
import { BadgesService } from '../badges/badges.service';

// A delivered order completes itself after `orderAutoCompleteHours` (Admin → Settings, default 24)
// unless the buyer confirms or opens a dispute first; the deadline is stored on the order
// (`autoCompleteAt`) when it's delivered, so changing the setting never moves an existing one.
const HOUR_MS = 60 * 60 * 1000;
const ALLOWED_DELIVERY_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
];
const MAX_DELIVERY_FILE_BYTES = 20 * 1024 * 1024;
// Order-chat attachments (photos, PDFs, archives).
export const MAX_CHAT_FILE_BYTES = 10 * 1024 * 1024;
// Staff who see every order (Admin → Orders, read-only order page + chat, a bell item per new order).
// Super Admin + the roles that run the marketplace day to day; Support / Trust & Safety / Game
// Manager are not included.
export const ORDER_STAFF_ROLES: AdminRole[] = [AdminRole.SuperAdmin, AdminRole.MainAdministrator, AdminRole.OperationLead, AdminRole.MarketplaceCoachingOpsManager];
// Every status a DigitalKey order's key is revealable from — see getRevealedKey's own comment.
const KEY_REVEALABLE_STATUSES = [OrderStatus.Paid, OrderStatus.InProgress, OrderStatus.Delivered, OrderStatus.Completed];

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(OrderDeliveryFile) private readonly deliveryFiles: Repository<OrderDeliveryFile>,
    @InjectRepository(Listing) private readonly listings: Repository<Listing>,
    @InjectRepository(Package) private readonly packages: Repository<Package>,
    @InjectRepository(ServiceDetails) private readonly serviceDetails: Repository<ServiceDetails>,
    @InjectRepository(ItemDetails) private readonly itemDetails: Repository<ItemDetails>,
    @InjectRepository(ListingKeyInventory) private readonly keyInventory: Repository<ListingKeyInventory>,
    private readonly dataSource: DataSource,
    private readonly wallet: WalletService,
    private readonly storage: StorageService,
    private readonly chat: ChatService,
    private readonly notifications: NotificationsService,
    private readonly platformSettings: PlatformSettingsService,
    private readonly subscriptions: SubscriptionsService,
    // Optional so unit specs can construct the service without it (badge triggers are best-effort).
    @Optional() private readonly badges?: BadgesService,
  ) {}

  // Every lifecycle system-message post goes through this — chat is a side channel, never allowed
  // to fail or slow down the real state change that triggered it. Failures are logged and
  // swallowed, matching the pattern already established for `Listing.viewsCount` increments.
  private async postSystemMessage(orderId: string, body: string): Promise<void> {
    try {
      await this.chat.postSystemMessage(orderId, body);
    } catch (err) {
      this.logger.error(`Failed to post system message for order ${orderId}`, err as Error);
    }
  }

  // Same best-effort principle as postSystemMessage above — a notification failure must never
  // block the real order state change. No email bundling yet (NotificationsService#emit supports
  // it via `alsoEmail`, but that needs the recipient's address, which would mean pulling
  // UsersService into every hook module — deferred until a real caller needs it, see
  // notifications/CLAUDE.md).
  private async notify(userId: string, type: NotificationType, title: string, body: string, orderId: string): Promise<void> {
    try {
      await this.notifications.emit(userId, type, title, body, { orderId });
    } catch (err) {
      this.logger.error(`Failed to notify user ${userId} for order ${orderId}`, err as Error);
    }
  }

  // The entire purchase flow: validate listing/package/requirements, compute price+fee snapshots,
  // then atomically create the Order row and debit the buyer's WaveCoin balance in ONE transaction
  // — if the debit fails (insufficient balance), the whole transaction rolls back and no Order ever
  // persists. See wallet/CLAUDE.md for why WalletService accepts a manager param for this.
  // What a purchase would cost right now — price, the buyer's fee (rate snapshot rules as in
  // purchase) and the total. Public: the listing page and the cart show it before paying.
  async quote(listingId: string, packageId?: string): Promise<OrderQuote> {
    const listing = await this.listings.findOne({ where: { id: listingId, status: ListingStatus.Active, seller: { status: UserStatus.Active } } });
    if (!listing) throw new NotFoundException('Listing not found');
    if (listing.soldAt) throw new ConflictException('This listing has been sold');
    if (listing.coverOverlay) throw new ConflictException('This listing is not for sale right now');
    let price: number | null = listing.priceWaveCoin;
    if (listing.type === ListingType.Service) {
      const pkg = packageId ? await this.packages.findOne({ where: { id: packageId, listingId: listing.id } }) : null;
      if (!pkg) throw new NotFoundException('Package not found');
      price = pkg.priceWaveCoin;
    }
    if (price == null) throw new ForbiddenException('This listing has no price set');
    const feePercent = await this.subscriptions.effectiveFeePercent(listing.sellerId, await this.platformSettings.getPlatformFeePercent());
    const { feeWaveCoin, buyerTotalWaveCoin } = calculateBuyerFee(price, feePercent);
    return { priceWaveCoin: price, feePercent, feeWaveCoin, totalWaveCoin: buyerTotalWaveCoin };
  }

  async purchase(buyerId: string, dto: PurchaseOrderDto): Promise<Order> {
    const listing = await this.listings.findOne({
      // A suspended/banned seller's listings can't be bought (they're hidden from the marketplace too).
      where: { id: dto.listingId, status: ListingStatus.Active, seller: { status: UserStatus.Active } },
    });
    if (!listing) {
      throw new NotFoundException('Listing not found');
    }
    // Staff marked it SOLD (owner 2026-11-06): shown with the overlay, never purchasable.
    if (listing.soldAt) throw new ConflictException('This listing has been sold');
    // Staff put a cover over it (Tournament Gift or a custom image, owner 2026-11-09): not buyable.
    if (listing.coverOverlay) throw new ConflictException('This listing is not for sale right now');
    if (listing.sellerId === buyerId) {
      throw new ForbiddenException("You can't buy your own listing");
    }

    let priceWaveCoin: number;
    let deliveryTimeDays: number | null = null;
    let pkg: Package | null = null;
    let itemIsUnique = false;

    if (listing.type === ListingType.Service) {
      if (!dto.packageId) {
        throw new ForbiddenException('packageId is required for service listings');
      }
      pkg = await this.packages.findOne({ where: { id: dto.packageId, listingId: listing.id } });
      if (!pkg) {
        throw new NotFoundException('Package not found');
      }
      priceWaveCoin = pkg.priceWaveCoin;
      deliveryTimeDays = pkg.deliveryTimeDays;

      const details = await this.serviceDetails.findOne({ where: { listingId: listing.id } });
      validateRequirementsAnswers(details?.requirementsSchema ?? [], dto.requirementsAnswers);
    } else if (listing.type === ListingType.DigitalKey) {
      if (listing.priceWaveCoin == null) {
        throw new ForbiddenException('This listing has no price set');
      }
      // No stock pre-check here on purpose — DigitalKey stock lives in listing_key_inventory, not
      // a listings column, and any pre-check here would be racy anyway (two buyers could both pass
      // it before either claims a row). The atomic claim inside the transaction below is the real,
      // race-safe gate — see the SELECT ... FOR UPDATE SKIP LOCKED query.
      priceWaveCoin = listing.priceWaveCoin;
    } else {
      if (listing.priceWaveCoin == null) {
        throw new ForbiddenException('This listing has no price set');
      }
      if (listing.stockQuantity != null && listing.stockQuantity < 1) {
        throw new ForbiddenException('This item is out of stock');
      }
      priceWaveCoin = listing.priceWaveCoin;
      const details = await this.itemDetails.findOne({ where: { listingId: listing.id } });
      itemIsUnique = details?.isUnique ?? true;
    }

    const platformFeePercent = await this.subscriptions.effectiveFeePercent(
      listing.sellerId,
      await this.platformSettings.getPlatformFeePercent(),
    );
    // The buyer pays the fee on top; the seller receives the full price (owner decision 2026-10-03).
    const { feeWaveCoin, buyerTotalWaveCoin } = calculateBuyerFee(priceWaveCoin, platformFeePercent);
    // Key orders start out delivered (below), so they need the window up front.
    const autoCompleteHours = await this.platformSettings.getOrderAutoCompleteHours();

    // Retried on Postgres deadlock/serialization aborts (see wallet/transaction-retry.util.ts) —
    // safe because everything in here is DB-only; chat/notifications run after it commits.
    const saved = await withTransactionRetry(() => this.dataSource.transaction(async (manager) => {
      // Lock the buyer's row BEFORE inserting the Order (whose buyerId FK takes a shared lock on
      // that same row) — otherwise concurrent purchases by one buyer deadlock (40P01). See
      // WalletService.lockAccount.
      await this.wallet.lockAccount(buyerId, manager);
      const orderNumber = await this.generateOrderNumber(manager);
      const now = new Date();

      const order = manager.create(Order, {
        orderNumber,
        buyerId,
        sellerId: listing.sellerId,
        listingId: listing.id,
        packageId: pkg?.id ?? null,
        listingType: listing.type,
        status: OrderStatus.Paid,
        requirementsAnswers: listing.type === ListingType.Service ? (dto.requirementsAnswers ?? {}) : null,
        priceWaveCoin,
        platformFeePercentSnapshot: platformFeePercent,
        platformFeeWaveCoin: feeWaveCoin,
        sellerPayoutWaveCoin: priceWaveCoin,
        buyerTotalWaveCoin,
        feePaidBy: 'buyer',
        deliveryDueAt: deliveryTimeDays ? new Date(now.getTime() + deliveryTimeDays * 86_400_000) : null,
      });
      const saved = await manager.save(order);
      // Round 10: the buyer agreed that delivery starts right away (versioned consent record).
      await recordConsent(manager, buyerId, ConsentKind.DigitalDelivery, { orderId: saved.id });

      // The race-safe stock claim: lock exactly one `available` row for this listing (skipping any
      // row a concurrent purchase already has locked, rather than waiting on it) and flip it to
      // `sold` in the same statement. Two simultaneous buyers can never claim the same key — one of
      // them gets a real row, the other's subquery returns nothing (either because every row is
      // locked by the other transaction, or, once that transaction commits, because none are
      // `available` anymore). Done before the wallet debit so an out-of-stock buyer's balance is
      // never touched (the whole transaction still rolls back either way, but this keeps the two
      // failure modes cleanly separated instead of relying on rollback alone to make it "not
      // matter").
      if (listing.type === ListingType.DigitalKey) {
        // Deliberately built on the QueryBuilder's `UpdateResult.affected` (a stable, documented
        // TypeORM number), not a hand-parsed `manager.query()` raw-array result — a real bug here
        // during verification: `manager.query()`'s return value for a raw `UPDATE ... RETURNING`
        // was NOT the plain `Array<{id}>` this code originally assumed, so `claimed.length === 0`
        // silently never evaluated true (comparing `undefined === 0`) and let a purchase through
        // with zero keys actually claimed — caught only by firing real concurrent requests against
        // a live Postgres instance, not by any unit test with a fake repository. `.affected` has no
        // such ambiguity.
        const claimResult = await manager
          .createQueryBuilder()
          .update(ListingKeyInventory)
          .set({ status: KeyInventoryStatus.Sold, orderId: saved.id, soldAt: () => 'now()' })
          .where(
            `id = (
              SELECT id FROM listing_key_inventory
              WHERE "listingId" = :listingId AND status = :availableStatus
              ORDER BY "createdAt" ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            )`,
            { listingId: listing.id, availableStatus: KeyInventoryStatus.Available },
          )
          .execute();
        if (!claimResult.affected) {
          throw new ForbiddenException('This key listing is out of stock');
        }
        // The key is delivered the moment it's claimed (the buyer can reveal it right away), so the
        // order starts at Delivered: the buyer confirms (→ Completed, review, seller payout) or it
        // auto-completes after the configured window like any delivered order; a dispute stays open
        // until then. Before 2026-10-02 key orders sat at Paid forever (nobody "starts" a key), so
        // they could never be reviewed or paid out.
        saved.status = OrderStatus.Delivered;
        saved.deliveredAt = new Date();
        saved.autoCompleteAt = new Date(saved.deliveredAt.getTime() + autoCompleteHours * HOUR_MS);
        await manager.update(Order, saved.id, { status: saved.status, deliveredAt: saved.deliveredAt, autoCompleteAt: saved.autoCompleteAt });
      }

      // WalletService throws a plain Error('INSUFFICIENT_BALANCE') — translate it to a clean 4xx
      // here rather than letting it fall through as an unhandled 500 (rolls back the Order insert
      // either way; this only changes what the caller sees).
      try {
        await this.wallet.debitForOrder(buyerId, saved.id, buyerTotalWaveCoin, manager);
      } catch (err) {
        if (err instanceof Error && err.message === 'INSUFFICIENT_BALANCE') {
          throw new ForbiddenException('Insufficient WaveCoin balance for this purchase');
        }
        throw err;
      }

      if (listing.type === ListingType.Item) {
        if (listing.stockQuantity != null) {
          await manager.decrement(Listing, { id: listing.id }, 'stockQuantity', 1);
        }
        const soldOut = itemIsUnique || (listing.stockQuantity != null && listing.stockQuantity <= 1);
        if (soldOut) {
          assertValidListingTransition(listing.status, ListingStatus.Paused);
          await manager.update(Listing, listing.id, { status: ListingStatus.Paused });
        }
      } else if (listing.type === ListingType.DigitalKey) {
        const remaining = await manager.count(ListingKeyInventory, {
          where: { listingId: listing.id, status: KeyInventoryStatus.Available },
        });
        if (remaining === 0) {
          assertValidListingTransition(listing.status, ListingStatus.Paused);
          await manager.update(Listing, listing.id, { status: ListingStatus.Paused });
        }
      }

      return saved;
    }));

    // Chat is created and posted to outside the money-moving transaction — a chat failure must
    // never roll back a successful purchase. See `postSystemMessage` above.
    try {
      await this.chat.ensureConversation(saved.id, saved.buyerId, saved.sellerId);
      await this.chat.postSystemMessage(saved.id, 'შეკვეთა შექმნილია.');
      if (listing.type === ListingType.DigitalKey) await this.chat.postSystemMessage(saved.id, 'გასაღები მიწოდებულია — მყიდველს შეუძლია მისი ნახვა შეკვეთის გვერდზე.');
    } catch (err) {
      this.logger.error(`Failed to create chat for order ${saved.orderNumber}`, err as Error);
    }
    await this.notify(
      saved.sellerId,
      NotificationType.OrderPaid,
      'ახალი შეკვეთა',
      `თქვენ მიიღეთ ახალი შეკვეთა #${saved.orderNumber}.`,
      saved.id,
    );
    await this.notifyStaffOfSale(saved, listing.title);
    await this.notify(
      saved.buyerId,
      NotificationType.OrderPlaced,
      'შეკვეთა გაფორმდა',
      listing.type === ListingType.DigitalKey
        ? `შეკვეთა #${saved.orderNumber} („${listing.title}“) გადახდილია — ${formatGel(saved.buyerTotalWaveCoin)} GEL (ფასი ${saved.priceWaveCoin} + საკომისიო ${formatGel(saved.platformFeeWaveCoin)}). გასაღები უკვე შენს შეკვეთაშია: გახსენი, გააქტიურე და დაადასტურე მიღება.`
        : `შეკვეთა #${saved.orderNumber} („${listing.title}“) გადახდილია — ${formatGel(saved.buyerTotalWaveCoin)} GEL (ფასი ${saved.priceWaveCoin} + საკომისიო ${formatGel(saved.platformFeeWaveCoin)}). თანხა დაცულია და გამყიდველს ჩაერიცხება მხოლოდ მას შემდეგ, რაც მიღებას დაადასტურებ.`,
      saved.id,
    );

    return saved;
  }

  async startOrder(sellerId: string, orderId: string): Promise<Order> {
    const order = await this.getOrderAsSeller(sellerId, orderId);
    assertValidTransition(order.status, OrderStatus.InProgress);
    order.status = OrderStatus.InProgress;
    const saved = await this.orders.save(order);
    await this.postSystemMessage(orderId, 'გამყიდველმა დაიწყო სამუშაო.');
    await this.notify(
      saved.buyerId,
      NotificationType.OrderStarted,
      'სამუშაო დაიწყო',
      `გამყიდველმა დაიწყო სამუშაო შეკვეთაზე #${saved.orderNumber}.`,
      saved.id,
    );
    return saved;
  }

  async deliverOrder(sellerId: string, orderId: string): Promise<Order> {
    const order = await this.getOrderAsSeller(sellerId, orderId);
    assertValidTransition(order.status, OrderStatus.Delivered);
    order.status = OrderStatus.Delivered;
    const autoCompleteHours = await this.platformSettings.getOrderAutoCompleteHours();
    order.deliveredAt = new Date();
    order.autoCompleteAt = new Date(order.deliveredAt.getTime() + autoCompleteHours * HOUR_MS);
    const saved = await this.orders.save(order);
    await this.postSystemMessage(orderId, 'შეკვეთა მიწოდებულია.');
    await this.notify(
      saved.buyerId,
      NotificationType.OrderDelivered,
      'შეკვეთა მიწოდებულია',
      `თქვენი შეკვეთა #${saved.orderNumber} მიწოდებულია — გადახედეთ და დაადასტურეთ მიღება. თუ ${autoCompleteHours} საათის განმავლობაში არ დაადასტურებთ ან არ გახსნით დავას, შეკვეთა ავტომატურად ჩაითვლება დასრულებულად.`,
      saved.id,
    );
    return saved;
  }

  async addDeliveryFile(
    sellerId: string,
    orderId: string,
    file: { buffer: Buffer; originalname: string; mimetype: string; size: number },
  ): Promise<OrderDeliveryFile> {
    const order = await this.getOrderAsSeller(sellerId, orderId);
    if (order.status !== OrderStatus.InProgress && order.status !== OrderStatus.Delivered) {
      throw new ForbiddenException('Can only attach delivery files while the order is in progress or delivered');
    }
    if (!ALLOWED_DELIVERY_MIME_TYPES.includes(file.mimetype)) {
      throw new ForbiddenException('File type not allowed (JPG, PNG, WEBP, PDF, ZIP only)');
    }
    if (file.size > MAX_DELIVERY_FILE_BYTES) {
      throw new ForbiddenException('File exceeds the 20MB size limit');
    }

    const stored = await this.storage.save(file.buffer, file.originalname);
    const record = this.deliveryFiles.create({
      orderId: order.id,
      uploadedBy: sellerId,
      fileUrl: stored.url,
      fileType: stored.contentType ?? file.mimetype,
    });
    const saved = await this.deliveryFiles.save(record);
    await this.postSystemMessage(orderId, 'გამყიდველმა ატვირთა ფაილი.');
    return saved;
  }

  async requestRevision(buyerId: string, orderId: string, reason: string): Promise<Order> {
    const order = await this.getOrderAsBuyer(buyerId, orderId);
    if (order.listingType === ListingType.DigitalKey) {
      throw new BadRequestException("A key can't be reworked — open a dispute if it doesn't work");
    }
    assertValidTransition(order.status, OrderStatus.InProgress);
    order.status = OrderStatus.InProgress;
    order.revisionReason = reason;
    order.deliveredAt = null;
    order.autoCompleteAt = null;
    const saved = await this.orders.save(order);
    await this.postSystemMessage(orderId, `მყიდველმა მოითხოვა გადამუშავება: ${reason}`);
    await this.notify(
      saved.sellerId,
      NotificationType.OrderRevisionRequested,
      'გადამუშავება მოთხოვნილია',
      `მყიდველმა მოითხოვა გადამუშავება შეკვეთაზე #${saved.orderNumber}: ${reason}`,
      saved.id,
    );
    return saved;
  }

  // `receiptConsent` (round 10): the buyer confirmed they checked the product, have access and it
  // matches the description — required (the DTO refuses false); stored with its version.
  async acceptDelivery(buyerId: string, orderId: string): Promise<Order> {
    const order = await this.getOrderAsBuyer(buyerId, orderId);
    assertValidTransition(order.status, OrderStatus.Completed);
    return this.completeOrder(order, buyerId);
  }

  async cancelByBuyer(buyerId: string, orderId: string): Promise<Order> {
    const order = await this.getOrderAsBuyer(buyerId, orderId);
    this.assertCancellableListingType(order);
    if (order.status !== OrderStatus.Paid) {
      throw new ForbiddenException('You can only cancel before the seller starts work');
    }
    assertValidTransition(order.status, OrderStatus.Cancelled);
    return this.cancelOrder(order, 'Cancelled by buyer before work started');
  }

  async cancelBySeller(sellerId: string, orderId: string, reason: string): Promise<Order> {
    const order = await this.getOrderAsSeller(sellerId, orderId);
    this.assertCancellableListingType(order);
    assertValidTransition(order.status, OrderStatus.Cancelled);
    return this.cancelOrder(order, reason);
  }

  // A DigitalKey order is never plain-cancellable by either party — by the time an order reaches
  // `Paid` (the only status either cancel method allows from), the key has already been claimed
  // and is immediately viewable by the buyer (see getRevealedKey). A no-review cancel-and-refund
  // would let a buyer walk away with a real secret and their WaveCoin back, or let a seller yank
  // back a key the buyer may have already used. "This key doesn't work" is a real, legitimate
  // complaint — it just belongs in `backend/src/disputes/` (Paid/InProgress/Delivered are all
  // openable there already, no changes needed) where an admin actually reviews it, not an
  // automatic refund either party can trigger unilaterally.
  private assertCancellableListingType(order: Order): void {
    if (order.listingType === ListingType.DigitalKey) {
      throw new ForbiddenException(
        'Digital key purchases are final and cannot be cancelled — open a dispute if there is a problem with the key',
      );
    }
  }

  // Relations are joined here (not left as bare FK ids) so a list page can render a card — title,
  // counterparty name, package name — without an N+1 follow-up request per row. See
  // ListingsService#browseActive for the same reasoning applied to listings.
  async findMineAsBuyer(buyerId: string): Promise<PublicOrderSummary[]> {
    const orders = await this.orders.find({
      where: { buyerId },
      relations: ['listing', 'listing.game', 'listing.images', 'package', 'buyer', 'seller'],
      order: { createdAt: 'DESC' },
    });
    const verified = await this.verifiedFor(orders);
    return orders.map((order) => this.toSummary(order, verified));
  }

  async findMineAsSeller(sellerId: string): Promise<PublicOrderSummary[]> {
    const orders = await this.orders.find({
      where: { sellerId },
      relations: ['listing', 'listing.game', 'listing.images', 'package', 'buyer', 'seller'],
      order: { createdAt: 'DESC' },
    });
    const verified = await this.verifiedFor(orders);
    return orders.map((order) => this.toSummary(order, verified));
  }

  // Which buyers/sellers on these orders carry the Verified badge (one query for the page).
  private async verifiedFor(orders: Order[]): Promise<Set<string>> {
    return (await this.badges?.verifiedSet(orders.flatMap((o) => [o.buyerId, o.sellerId]))) ?? new Set();
  }

  async findForParticipant(userId: string, orderId: string): Promise<PublicOrderDetail> {
    const order = await this.orders.findOne({
      where: { id: orderId },
      relations: ['listing', 'listing.game', 'listing.images', 'package', 'buyer', 'seller'],
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.buyerId !== userId && order.sellerId !== userId && !(await this.canStaffRead(userId))) {
      throw new ForbiddenException("This order doesn't belong to you");
    }

    const files = await this.deliveryFiles.find({ where: { orderId }, order: { createdAt: 'ASC' } });

    return {
      ...this.toSummary(order, await this.verifiedFor([order])),
      requirementsAnswers: order.requirementsAnswers,
      platformFeeWaveCoin: order.platformFeeWaveCoin,
      platformFeePercent: order.platformFeePercentSnapshot,
      sellerPayoutWaveCoin: order.sellerPayoutWaveCoin,
      buyerTotalWaveCoin: order.buyerTotalWaveCoin,
      feePaidBy: order.feePaidBy,
      cancelledAt: order.cancelledAt?.toISOString() ?? null,
      cancellationReason: order.cancellationReason,
      revisionReason: order.revisionReason,
      deliveryFiles: files.map((file) => ({
        id: file.id,
        fileUrl: file.fileUrl,
        fileType: file.fileType,
        uploadedBy: file.uploadedBy,
        createdAt: file.createdAt.toISOString(),
      })),
    };
  }

  private toSummary(order: Order, verified: Set<string> = new Set()): PublicOrderSummary {
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      listing: {
        id: order.listing.id,
        title: order.listing.title,
        type: order.listing.type,
        gameName: order.listing.game?.name ?? null,
        gameSlug: order.listing.game?.slug ?? null,
        imageUrl: firstApprovedImageUrl(order.listing.images),
      },
      package: order.package ? { id: order.package.id, name: order.package.name } : null,
      buyer: {
        id: order.buyer.id,
        username: order.buyer.username,
        firstName: order.buyer.firstName,
        lastName: order.buyer.lastName,
        avatarUrl: order.buyer.avatarUrl ?? null,
        verified: verified.has(order.buyer.id),
      },
      seller: {
        id: order.seller.id,
        username: order.seller.username,
        firstName: order.seller.firstName,
        lastName: order.seller.lastName,
        avatarUrl: order.seller.avatarUrl ?? null,
        verified: verified.has(order.seller.id),
      },
      priceWaveCoin: order.priceWaveCoin,
      deliveryDueAt: order.deliveryDueAt?.toISOString() ?? null,
      deliveredAt: order.deliveredAt?.toISOString() ?? null,
      autoCompleteAt: order.autoCompleteAt?.toISOString() ?? null,
      completedAt: order.completedAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
    };
  }

  // Runs hourly — a 24h auto-complete window doesn't need per-minute precision, and hourly keeps
  // this cheap. Not wired to anything user-facing; failures are logged and skipped per-order so one
  // bad row can't block the rest of the batch.
  @Cron('0 * * * *')
  async autoCompleteDueOrders(): Promise<void> {
    const due = await this.orders.find({
      where: { status: OrderStatus.Delivered, autoCompleteAt: LessThanOrEqual(new Date()) },
    });

    for (const order of due) {
      try {
        await this.completeOrder(order);
      } catch (err) {
        this.logger.error(`Auto-complete failed for order ${order.orderNumber}`, err as Error);
      }
    }
  }

  // The status checks done on the unlocked read in acceptDelivery/cancelBy*/autoComplete are only a
  // fast path. Two concurrent requests (double-click, a buyer cancel racing a seller cancel, an
  // accept racing a dispute) can both pass them and each move money — a double refund/payout.
  // Re-read the row under a row lock inside the money transaction and require the status to still
  // be what the caller validated; the loser gets a 409 instead of moving funds a second time.
  private async lockOrderExpecting(manager: EntityManager, order: Order): Promise<void> {
    const locked = await manager.findOne(Order, { where: { id: order.id }, lock: { mode: 'pessimistic_write' } });
    if (!locked || locked.status !== order.status) {
      throw new ConflictException('This order was just updated by another request — reload and try again');
    }
  }

  private async completeOrder(order: Order, receiptConsentBy?: string): Promise<Order> {
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.lockOrderExpecting(manager, order);
      if (receiptConsentBy) await recordConsent(manager, receiptConsentBy, ConsentKind.OrderReceipt, { orderId: order.id });
      await this.wallet.releaseSellerEarnings(
        order.sellerId,
        order.id,
        order.sellerPayoutWaveCoin,
        undefined,
        manager,
      );
      order.status = OrderStatus.Completed;
      order.completedAt = new Date();
      const savedOrder = await manager.save(order);
      await manager.increment(Listing, { id: order.listingId }, 'ordersCount', 1);
      return savedOrder;
    });
    await this.postSystemMessage(order.id, 'შეკვეთა დასრულებულია.');
    await this.badges?.onOrdersCompleted([saved.buyerId, saved.sellerId]);
    await this.notify(
      saved.buyerId,
      NotificationType.OrderCompleted,
      'შეკვეთა დასრულებულია — შეაფასე',
      `შეკვეთა #${saved.orderNumber} დასრულებულია. როგორ მოგეწონა? დატოვე შეფასება — ეს სხვა მყიდველებს ეხმარება.`,
      saved.id,
    );
    await this.notify(
      saved.sellerId,
      NotificationType.OrderCompleted,
      'შეკვეთა დასრულებულია',
      `შეკვეთა #${saved.orderNumber} დასრულებულია და თანხა ჩაირიცხა თქვენს ბალანსზე.`,
      saved.id,
    );
    return saved;
  }

  private async cancelOrder(order: Order, reason: string): Promise<Order> {
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.lockOrderExpecting(manager, order);
      await this.wallet.refundBuyer(order.buyerId, order.id, order.buyerTotalWaveCoin, manager);
      order.status = OrderStatus.Cancelled;
      order.cancelledAt = new Date();
      order.cancellationReason = reason;
      const savedOrder = await manager.save(order);

      if (order.listingType === ListingType.Item) {
        const listing = await manager.findOne(Listing, { where: { id: order.listingId } });
        if (listing) {
          if (listing.stockQuantity != null) {
            await manager.increment(Listing, { id: listing.id }, 'stockQuantity', 1);
          }
          if (listing.status === ListingStatus.Paused && !listing.soldAt) {
            assertValidListingTransition(listing.status, ListingStatus.Active);
            await manager.update(Listing, listing.id, { status: ListingStatus.Active });
          }
        }
      }

      return savedOrder;
    });
    await this.postSystemMessage(order.id, `შეკვეთა გაუქმებულია: ${reason}`);
    await this.notify(
      saved.buyerId,
      NotificationType.OrderCancelled,
      'შეკვეთა გაუქმებულია',
      `შეკვეთა #${saved.orderNumber} გაუქმებულია: ${reason}`,
      saved.id,
    );
    await this.notify(
      saved.sellerId,
      NotificationType.OrderCancelled,
      'შეკვეთა გაუქმებულია',
      `შეკვეთა #${saved.orderNumber} გაუქმებულია: ${reason}`,
      saved.id,
    );
    return saved;
  }

  private async generateOrderNumber(manager: import('typeorm').EntityManager): Promise<string> {
    const result: Array<{ n: string }> = await manager.query(`SELECT nextval('order_number_seq') AS n`);
    return `WH-${result[0].n.padStart(6, '0')}`;
  }

  // Chat routes live on OrdersController (`/orders/:id/messages`) rather than a ChatController,
  // reusing this same participant check rather than duplicating it in a module that doesn't
  // otherwise know about orders — see backend/src/chat/CLAUDE.md.
  async listMessages(userId: string, orderId: string) {
    const order = await this.getOrderOrThrow(orderId);
    if (order.buyerId !== userId && order.sellerId !== userId && !(await this.canStaffRead(userId))) {
      throw new ForbiddenException("This order doesn't belong to you");
    }
    return this.chat.listMessages(orderId);
  }

  async sendMessage(userId: string, orderId: string, body: string) {
    const order = await this.getOrderOrThrow(orderId);
    if (order.buyerId !== userId && order.sellerId !== userId) {
      throw new ForbiddenException("This order doesn't belong to you");
    }
    return this.chat.postMessage(orderId, userId, body);
  }

  // A photo or file in the order chat (design 2026-10-04: the composer's 📎). Participant-only; the
  // type is taken from the file's bytes by StorageService (never the client's label), images show
  // inline, anything else is a download link.
  async sendAttachment(userId: string, orderId: string, file: { buffer: Buffer; originalname: string; size: number } | undefined) {
    if (!file) throw new BadRequestException('No file uploaded');
    const order = await this.getOrderOrThrow(orderId);
    if (order.buyerId !== userId && order.sellerId !== userId) {
      throw new ForbiddenException("This order doesn't belong to you");
    }
    if (file.size > MAX_CHAT_FILE_BYTES) throw new BadRequestException('The file must be 10MB or smaller');
    const stored = await this.storage.save(file.buffer, file.originalname, 'attachment');
    const type = stored.contentType.startsWith('image/') ? MessageType.Image : MessageType.File;
    return this.chat.postMessage(orderId, userId, stored.url, type);
  }

  // Buyer-only, decrypted on demand — the plaintext key is never stored anywhere except this one
  // reconstruction from the encrypted column, and never included in the general order-detail
  // response (findForParticipant) so it can't leak into a listing that both parties (or an admin)
  // can see. Available from `Paid` onward — LAUNCH_PLAN.md §2d's "the buyer only ever sees the key
  // value after status = paid" — deliberately not gated on the InProgress/Delivered/Completed
  // ceremony a service/item order goes through, since there's no real seller action for a key
  // (it's already in inventory). Cancelled/Refunded orders never reach here in practice (see
  // assertCancellableListingType — a DigitalKey order can't be plain-cancelled at all), but the
  // explicit status allowlist below is the actual gate, not an assumption about what else prevents it.
  async getRevealedKey(buyerId: string, orderId: string): Promise<{ key: string }> {
    const order = await this.getOrderAsBuyer(buyerId, orderId);
    if (order.listingType !== ListingType.DigitalKey) {
      throw new ForbiddenException('This order has no digital key');
    }
    if (!KEY_REVEALABLE_STATUSES.includes(order.status)) {
      throw new ForbiddenException('The key for this order is not available');
    }
    const row = await this.keyInventory.findOne({ where: { orderId: order.id, status: KeyInventoryStatus.Sold } });
    if (!row) {
      throw new NotFoundException('Key not found for this order');
    }
    return { key: decryptKeyValue(row.keyValueEncrypted) };
  }

  // Staff see every sale as it happens (owner 2026-11-10: to warn a slow seller) — one bell item per
  // order for ORDER_STAFF_ROLES, linking Admin → Orders. Best-effort: never fails the purchase.
  private async notifyStaffOfSale(order: Order, title: string): Promise<void> {
    try {
      const parties: Array<{ id: string; username: string }> = await this.dataSource.query(
        `SELECT id, username FROM users WHERE id = ANY($1::uuid[])`,
        [[order.buyerId, order.sellerId]],
      );
      const handle = (id: string) => `@${parties.find((p) => p.id === id)?.username ?? '—'}`;
      await this.notifications.notifyStaff(
        ORDER_STAFF_ROLES,
        'ახალი შეკვეთა',
        `#${order.orderNumber} · „${title}“ · მყიდველი ${handle(order.buyerId)} → გამყიდველი ${handle(order.sellerId)} · ${formatGel(order.buyerTotalWaveCoin)} GEL`,
        `/admin/orders?q=${encodeURIComponent(order.orderNumber)}`,
        `order:${order.id}`,
      );
    } catch (err) {
      this.logger.error(`Failed to notify staff of order ${order.orderNumber}`, err as Error);
    }
  }

  // Admin → Orders: newest first, optional status filter and a search over the order number, listing
  // title and buyer/seller usernames. Two indexed queries (rows + count), parameterised.
  async adminList(opts: { status?: string; q?: string; limit: number; offset: number; gameIds?: string[] | null }): Promise<AdminOrderPage> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.status && (Object.values(OrderStatus) as string[]).includes(opts.status)) {
      params.push(opts.status);
      where.push(`o.status = $${params.length}`);
    }
    const q = opts.q?.trim().replace(/^@/, '').slice(0, 80);
    if (q) {
      params.push(`%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
      const n = params.length;
      where.push(`(o."orderNumber" ILIKE $${n} OR l.title ILIKE $${n} OR b.username ILIKE $${n} OR s.username ILIKE $${n})`);
    }
    if (opts.gameIds) {
      params.push(opts.gameIds);
      where.push(`l."gameId" = ANY($${params.length}::uuid[])`);
    }
    const from = `FROM orders o JOIN listings l ON l.id = o."listingId" JOIN users b ON b.id = o."buyerId" JOIN users s ON s.id = o."sellerId" LEFT JOIN games g ON g.id = l."gameId"`;
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Math.floor(opts.limit) || 30, 1), 100);
    const offset = Math.max(Math.floor(opts.offset) || 0, 0);
    const [{ total }] = await this.dataSource.query(`SELECT count(*)::int AS total ${from} ${filter}`, params);
    const rows: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT o.id, o."orderNumber", o.status, o."createdAt", o."priceWaveCoin", o."buyerTotalWaveCoin",
              l.id AS "listingId", l.title, l.type, g.name AS "gameName",
              b.id AS "bId", b.username AS "bUser", b."firstName" AS "bFirst", b."lastName" AS "bLast", b.email AS "bEmail", b."avatarUrl" AS "bAvatar",
              s.id AS "sId", s.username AS "sUser", s."firstName" AS "sFirst", s."lastName" AS "sLast", s.email AS "sEmail", s."avatarUrl" AS "sAvatar"
         ${from} ${filter} ORDER BY o."createdAt" DESC LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const party = (r: Record<string, any>, p: 'b' | 's'): AdminOrderParty => ({
      id: r[`${p}Id`],
      username: r[`${p}User`],
      name: [r[`${p}First`], r[`${p}Last`]].filter(Boolean).join(' ').trim() || r[`${p}User`],
      email: r[`${p}Email`] ?? null,
      avatarUrl: r[`${p}Avatar`] ?? null,
    });
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        orderNumber: r.orderNumber,
        status: r.status,
        createdAt: new Date(r.createdAt).toISOString(),
        priceWaveCoin: Number(r.priceWaveCoin),
        buyerTotalWaveCoin: Number(r.buyerTotalWaveCoin),
        listing: { id: r.listingId, title: r.title, type: r.type, gameName: r.gameName ?? null },
        buyer: party(r, 'b'),
        seller: party(r, 's'),
      })),
    };
  }

  // Order staff (ORDER_STAFF_ROLES) open orders from Admin → Orders / Disputes, so they may
  // read any order and its chat. Read-only: every action on an order stays buyer/seller-only, and the
  // digital key is never part of this response (see getRevealedKey).
  private async canStaffRead(userId: string): Promise<boolean> {
    const rows: Array<{ adminRole: string | null }> = await this.dataSource.query(`SELECT "adminRole" FROM users WHERE id = $1`, [userId]);
    return ORDER_STAFF_ROLES.includes(rows[0]?.adminRole as AdminRole);
  }

  private async getOrderOrThrow(orderId: string): Promise<Order> {
    const order = await this.orders.findOne({ where: { id: orderId } });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    return order;
  }

  private async getOrderAsBuyer(buyerId: string, orderId: string): Promise<Order> {
    const order = await this.getOrderOrThrow(orderId);
    if (order.buyerId !== buyerId) {
      throw new ForbiddenException("This order doesn't belong to you");
    }
    return order;
  }

  private async getOrderAsSeller(sellerId: string, orderId: string): Promise<Order> {
    const order = await this.getOrderOrThrow(orderId);
    if (order.sellerId !== sellerId) {
      throw new ForbiddenException("This order doesn't belong to you");
    }
    return order;
  }
}

// The order card's thumbnail (orders.html's `.order-thumb`): the listing's first approved image, or
// null so the page falls back to the game's cover art.
function firstApprovedImageUrl(images: ListingImage[] | undefined): string | null {
  const approved = (images ?? []).filter((image) => image.moderationStatus === 'approved');
  approved.sort((a, b) => a.sortOrder - b.sortOrder);
  return approved[0]?.url ?? null;
}
