# orders

## Purpose
The structural core of the marketplace — the purchase flow, delivery lifecycle, and the only thing
that actually triggers WaveCoin movement between buyer and seller. Reviews, disputes, chat, and
seller payouts (withdrawals, still a future phase) all hang off an Order existing.

## Key files
- `order.entity.ts` — `Order`: buyer/seller/listing/package refs, a `status` (`OrderStatus`), and
  **snapshots** of everything agreed at purchase time (price, fee, delivery deadline) — never
  re-derived from the live listing/package afterward
- `order-delivery-file.entity.ts` — files a seller attaches when delivering
- `order-lifecycle.ts` — `assertValidTransition(from, to)`, the only place order status transitions
  are validated (same pattern as `backend/src/listings/listing-lifecycle.ts`)
- `requirements-validator.ts` — `validateRequirementsAnswers(schema, answers)`, checks a buyer's
  submitted requirements-form answers against a service listing's required fields at purchase time
- `orders.service.ts` — everything: `purchase`, `startOrder`, `deliverOrder`, `addDeliveryFile`,
  `requestRevision`, `acceptDelivery`, `cancelByBuyer`, `cancelBySeller`, `getRevealedKey`
  (DigitalKey orders only — see the gotcha below), the 24h (was 72h until 2026-10-07) `autoCompleteDueOrders` cron, and
  `listMessages`/`sendMessage` (thin ownership-checked wrappers around `backend/src/chat/`'s
  `ChatService` — see that module's doc for why chat's own routes live here instead of a separate
  controller)
- `orders.controller.ts` — all routes guarded, ownership-checked per action (buyer-only vs
  seller-only) inside the service, not the controller; also exposes
  `GET`/`POST /orders/:id/messages` and `GET /orders/:id/key`

## Data model
`orders`, `order_delivery_files` (migration: `CreateOrdersSchema`, which also adds the `orderId` FK
onto `wallet_ledger_entries` that was left bare when the wallet ledger was built ahead of Orders).
`orderNumber` (e.g. `WH-000123`) comes from a real Postgres sequence (`order_number_seq`) for
gap-minimal, race-free numbering — not a UUID, not app-side counting.

## Conventions & gotchas
- **`completeOrder`/`cancelOrder` re-check status under a row lock** (`lockOrderExpecting`): the
  status check in `acceptDelivery`/`cancelBy*` is an unlocked fast path, so concurrent cancels each
  refunded and an accept racing a dispute could pay a disputed order. The loser now gets a 409.
  Covered by `test/order-races.e2e-spec.ts`. Illegal lifecycle transitions in general answer 409 via
  `InvalidTransitionFilter` (`backend/src/invalid-transition.filter.ts`), not 500.
- **Checkout is one atomic transaction, not a multi-step payment flow.** Under the WaveCoin payment
  model (see root `CLAUDE.md`), there's no external payment-gateway redirect to wait on — `purchase()`
  creates the `Order` row and calls `WalletService.debitForOrder` **inside the same
  `dataSource.transaction()`**, passing the transaction's `manager` through. If the debit throws
  (insufficient balance), the whole transaction rolls back and the Order row never persists — there
  is deliberately no "pending_payment" order ever visible to anyone. This is why `WalletService`'s
  methods all accept an optional `manager` param (see `backend/src/wallet/CLAUDE.md`).
  **The transaction's first statement is `WalletService.lockAccount(buyerId, manager)`** (locks the
  buyer's `users` row before the Order insert's FK takes a shared lock on it) and the whole
  transaction runs inside `withTransactionRetry` (retries on `40P01`/`40001`) — together these fix
  the former same-buyer concurrent-purchase deadlock/500; don't reorder the lock after the insert.
  See `backend/src/wallet/CLAUDE.md`.
  `OrderStatus.PendingPayment`/`Expired` exist in `@wavehub/shared-types` but are unreachable in
  `order-lifecycle.ts` on purpose — there's no server-side "awaiting payment" window to expire.
- **`Order` always references TWO lifecycle state machines that must stay in sync manually**: its
  own (`order-lifecycle.ts`) and, for item-type orders, the listing's (`listing-lifecycle.ts`) when
  a unique/last-unit item sells out (auto-`Paused`) or a cancelled order restores it (back to
  `Active`). Both call sites in `orders.service.ts` go through `assertValidListingTransition` (an
  aliased import of the listings module's `assertValidTransition`) — never mutate `listing.status`
  directly here.
- **Purchase branches on all three listing types**: service needs `packageId` (price/delivery come
  from the `Package`) and validates `requirementsAnswers` against the listing's
  `ServiceDetails.requirementsSchema`; item needs no package, prices itself directly, and checks
  `stockQuantity` in a pre-transaction guard; DigitalKey also prices itself directly but has no
  pre-transaction stock check at all — its "stock" (`listing_key_inventory` rows) can only be
  checked race-safely *inside* the transaction, see the next gotcha.
- **DigitalKey's stock claim is a real atomic row-lock, not a decrement.** Inside the same
  transaction as the Order insert and wallet debit, `purchase()` runs a
  `manager.createQueryBuilder().update(ListingKeyInventory).set({status: Sold, orderId, soldAt})
  .where('id = (SELECT id ... WHERE listingId = :id AND status = :available ORDER BY createdAt ASC
  FOR UPDATE SKIP LOCKED LIMIT 1)')` — this locks exactly one `available` row per concurrent
  purchaser, so two simultaneous buyers can never both claim the same key (verified with real
  concurrent requests against a live Postgres instance — see `listings/CLAUDE.md`'s Status section
  for the full writeup, including a real bug this surfaced and fixed). **Check
  `UpdateResult.affected`, never a hand-parsed `manager.query()` raw result** — `manager.query()`'s
  return shape for a raw `UPDATE ... RETURNING` is a `[rows, affectedCount]` tuple, not a plain rows
  array, and `array.length` on that tuple is always `2` regardless of whether anything was actually
  claimed. This is exactly the bug that shipped once and was only caught by firing genuinely
  concurrent HTTP requests at a live instance — a unit test with a fake repository has no way to
  exercise real Postgres row-locking semantics, so don't trust one alone to validate a change here.
  On zero rows affected, throws `ForbiddenException('This key listing is out of stock')` — thrown
  *before* the wallet debit, so an out-of-stock buyer's balance is never touched.
- **A DigitalKey order auto-pauses its listing the same way a sold-out Item does** — after a
  successful claim, `purchase()` re-counts `available` rows for the listing and pauses it if that
  count is now zero, via the same `assertValidListingTransition` used for items. Unlike items,
  there's no unpause-on-cancel path for keys (see the cancellation gotcha below — a DigitalKey
  order is never plain-cancelled, so this restock path never applies).
- **A DigitalKey order can never be cancelled by either party through `cancelByBuyer`/
  `cancelBySeller`** — `assertCancellableListingType` throws a `ForbiddenException` up front for
  either method. By the time an order reaches the only cancellable status (`Paid`), the key has
  already been irrevocably claimed and is immediately viewable by the buyer (see `getRevealedKey`
  below), so a no-review automatic refund would either let a buyer keep a revealed secret *and*
  their money back, or let a seller claw back a key the buyer may have already redeemed. "This key
  doesn't work" is a real, legitimate complaint — it goes through `backend/src/disputes/` instead
  (Paid/InProgress/Delivered are already openable there, no changes needed), where an admin actually
  reviews it before any refund happens.
- **`getRevealedKey` is buyer-only, decrypted on demand, and deliberately not part of
  `findForParticipant`'s response.** It's a separate `GET orders/:id/key` pull so the decrypted key
  never rides along with the general order-detail fetch (which the seller and any admin viewing the
  order can also see) — only an explicit buyer request ever reconstructs the plaintext. Revealable
  from `Paid` onward (not gated on the InProgress/Delivered/Completed ceremony a service/item order
  goes through) — LAUNCH_PLAN.md §2d's "the buyer only ever sees the key value after status = paid"
  is a deliberate simplification: there's no real seller "work" to do for a key that already exists
  in inventory, so making the buyer wait for the seller to click through Start/Deliver would just be
  UX friction with no purpose. The seller still goes through that ceremony to mark the order
  `Completed` (for the 7-day payout hold and reviews), it just doesn't gate key visibility.
- **Both listing types currently go through the same `Paid → InProgress → Delivered → Completed`
  flow**, even though "in progress" is a somewhat artificial step for an item sale (there's no real
  "work" to start). This was a deliberate simplification to avoid building a second state machine
  before there's real usage data suggesting item orders need different treatment — revisit if it
  turns out awkward in practice.
- **Platform fee is now admin-configurable** — `purchase()` reads it from
  `PlatformSettingsService.getPlatformFeePercent()` (`backend/src/settings/`, default 10%) rather
  than a hardcoded constant, but still snapshots the rate it read onto each order
  (`platformFeePercentSnapshot`) so a later admin rate change never retroactively changes an
  existing order's math. Read `backend/src/settings/CLAUDE.md` before touching fee calculation.
- **The buyer pays the marketplace fee on top (owner decision 2026-10-03).** `purchase()` computes
  `calculateBuyerFee(price, feePercent)` (`wallet/fee.util.ts`) — **exact to the tetri, never
  rounded to whole coins** (owner, 2026-10-03): 80 at 6% → 4.80, total 84.80. `platformFeeWaveCoin`
  and `buyerTotalWaveCoin` are `numeric(14,2)` (migration `1784378000000-DecimalWallet`); price and
  seller payout stay whole GEL and stores `buyerTotalWaveCoin = price + fee`,
  `sellerPayoutWaveCoin = price`, `feePaidBy = 'buyer'`. The escrow debit, every refund (buyer cancel,
  seller cancel, dispute refund/cancel) and analytics `inEscrow` use `buyerTotalWaveCoin`; a release
  pays `sellerPayoutWaveCoin`. Orders before migration `1784377000000-BuyerPaidFee` were backfilled
  `feePaidBy = 'seller'`, `buyerTotalWaveCoin = priceWaveCoin` (fee came out of the payout) — both
  shapes stay correct because every money path reads these two columns, never re-derives them.
  `PublicOrderDetail` exposes `platformFeePercent`, `buyerTotalWaveCoin`, `feePaidBy`; the order page
  shows price / fee / total paid (buyer) or you receive (seller). The `order_placed` notification
  states the total with the breakdown. Coaching sessions are unchanged (fixed package price, fee
  taken from the coach).
- **`GET /order-quote?listingId&packageId`** (public, `OrderQuoteController` — separate from the
  AuthGuard'd `OrdersController`) returns `OrderQuote {priceWaveCoin, feePercent, feeWaveCoin,
  totalWaveCoin}` for an *active* listing (service: the package is required) using the same
  `effectiveFeePercent` as `purchase()`. The listing page, Steam key page and cart show it
  (`frontend/components/FeeBreakdown.tsx`) and check the balance against the total.
- **`listing.ordersCount` increments on order *completion*, not on purchase** — it's meant to reflect
  "orders completed" (what marketplace cards show per the spec), not "orders placed." Don't move this
  increment earlier.
- **The auto-complete cron (`@Cron('0 * * * *')`) runs hourly**, not continuously — a 24h window
  doesn't need per-minute precision. It's a single in-process `@nestjs/schedule` job; if this backend
  ever runs as more than one instance, add a distributed lock before scaling out, or every instance
  will try to auto-complete the same due orders redundantly (harmless today since
  `releaseSellerEarnings`/order-save aren't idempotent against a second call on an
  already-`Completed` order — `assertValidTransition` would just throw and the cron logs it — but
  still wasteful and worth fixing properly if/when multi-instance happens).
- **Revision history is a single field, not a log.** `order.revisionReason` holds only the latest
  request. Order Chat (`backend/src/chat/`) now exists and every revision request also posts a
  system message with the reason into the conversation, so a *readable* history does exist there —
  but `order.revisionReason` itself is still overwritten on each new request, not appended to.
  Don't build a parallel `order_revisions` table; if a structured (not just chat-log) revision
  history is ever needed, that's a new decision, not an oversight to silently fix.
- **Every lifecycle mutation posts a system message via chat** (`postSystemMessage`, a private
  helper wrapping `ChatService` in a try/catch — see `backend/src/chat/CLAUDE.md`). It's
  best-effort by design: a chat failure never blocks or rolls back the real state change. If you
  add a new lifecycle mutation, decide whether it needs one too — don't assume it's automatic.
- **Delivery files accept a broader format set than listing images** (JPG/PNG/WEBP/PDF/ZIP, 20MB —
  matching the source spec's file-upload spec for order/chat context) vs listings' JPG/PNG/WEBP-only,
  2MB. Don't unify these two limits without checking both specs again.
- **Buyer cancellation is only allowed from `Paid`** (before the seller starts work) — enforced with
  an explicit status check in `cancelByBuyer` *in addition to* `assertValidTransition`, since the
  state machine alone would also structurally allow other buyer-initiated-shaped cancellations if
  called wrong; the extra check is deliberate belt-and-suspenders for a money-moving action, not
  redundant.
- **`WalletService.debitForOrder`'s `INSUFFICIENT_BALANCE`/`USER_NOT_FOUND` are plain `Error`s, not
  `HttpException`s** — `purchase()` catches `INSUFFICIENT_BALANCE` specifically and rethrows as
  `ForbiddenException` so a real buyer sees a clean 4xx instead of an unhandled 500 (found and fixed
  while wiring the frontend checkout flow — nothing had ever exercised this path with a real
  insufficient-balance buyer before). Any other error from the wallet call still propagates
  unmodified (real bug, should 500).
- **`findMineAsBuyer`/`findMineAsSeller`/`findForParticipant` return `PublicOrderSummary`/
  `PublicOrderDetail` (from `@wavehub/shared-types`), not bare `Order` rows** — joins
  `listing`/`package`/`buyer`/`seller` (same N+1-avoidance reasoning as
  `ListingsService#browseActive`) and, for the detail call, a separate `deliveryFiles` query. The
  private `toSummary(order)` mapper is the one place that shapes an `Order` entity into the public
  response — update it (and the matching shared-types interface) together if either changes.

## Related modules
- `backend/src/wallet/` — every money-moving action here (`debitForOrder`, `releaseSellerEarnings`,
  `refundBuyer`) goes through it, always composed into this module's own transaction via the
  `manager` param.
- `backend/src/listings/` — the listing/package data this module reads at purchase time, and the
  listing lifecycle this module drives for item sell-outs/restocks.
- `backend/src/storage/` — delivery file persistence, same interface as listing images.
- `backend/src/auth/` — every route is `AuthGuard`-protected; ownership (`buyerId`/`sellerId` match)
  is checked in the service layer, not the controller.
- `backend/src/reviews/` gates review creation on `order.status === Completed` and denormalizes
  `listingId`/`sellerId` from the order onto each review.
- `backend/src/chat/` — order-scoped chat, auto-created in `purchase()` and posted to at every
  lifecycle transition. `ChatModule` has no dependency on this module (methods take plain
  `orderId`/`buyerId`/`sellerId` params) so the import direction is one-way (`orders → chat`) with
  no risk of a circular dependency.
- `backend/src/disputes/` — the only other module allowed to drive `Order.status` into/out of
  `Disputed`, `Refunded`, or a dispute-driven `Cancelled`. Unlike chat, `DisputesService` depends
  directly on this module's `Order` repo (it needs to read/write order status itself), so the
  dependency direction is `disputes → orders`, not the other way — this module has zero awareness
  of disputes existing, by design (see `order-lifecycle.ts`'s own comment on why `Disputed` is
  reachable but this module never triggers it).
- `backend/src/notifications/` — every lifecycle mutation notifies the relevant party via a private
  `notify` helper (mirrors `postSystemMessage`'s shape) — see `notifications/CLAUDE.md` for the
  full hook-point list across all five modules that use it.
- `backend/src/settings/` — `purchase()` reads the current platform fee percent from here.

## Status
Full purchase-to-completion flow implemented and unit-tested at the validation/lifecycle layer
(guard clauses, state machine, requirements validation, and the INSUFFICIENT_BALANCE translation).
**Verified against a real, running Postgres instance** (this repo now has one — see root
`CLAUDE.md`'s "Real-database verification" section), including a real buyer+seller browser
click-through of the full purchase→deliver→accept→review lifecycle. Frontend exists for checkout,
order management, chat, and disputes: `frontend/pages/listings/[id].tsx` (including the
requirements-form for service listings), an order list at `frontend/pages/orders/index.tsx`
(buyer/seller tabs), and an order detail/actions page at `frontend/pages/orders/[id].tsx`
(start/deliver/accept/revision/cancel + delivery-file upload + leave-a-review once completed + a
polling chat panel + an open-dispute form and dispute panel) — see `frontend/CLAUDE.md`.
`order-lifecycle.ts`'s `Disputed`/`Refunded` targets are now real (see `backend/src/disputes/
CLAUDE.md`). The platform fee rate is now admin-configurable (`backend/src/settings/`). Still
deferred: multi-instance-safe cron.

**DigitalKey purchase + key reveal (2026-09-17) — shipped and verified, including real concurrent
purchases against a live Postgres instance.** See `backend/src/listings/CLAUDE.md`'s Status section
for the full writeup: the race-safe claim query, the real correctness bug found and fixed in it
during verification (a `manager.query()` return-shape misunderstanding that let the "out of stock"
check silently never fire), the pre-existing same-buyer wallet-lock deadlock this testing also
surfaced (unrelated to this change; since fixed, see `backend/src/wallet/CLAUDE.md`), and the full real
two-account browser click-through (create → upload keys → submit → admin-approve → two real
purchases → two real key reveals → live balance updates → auto-pause on sellout).

**A second, separate real bug was found and fixed during this same verification pass, unrelated to
Steam Keys specifically**: `frontend/pages/listings/[id].tsx`'s buy handler never called
`useAuth()`'s `refresh()` after a successful purchase, so the topbar WaveCoin balance display went
stale until a hard reload — the exact same class of bug already found and fixed for coaching-session
booking (see `backend/src/coaching/CLAUDE.md`), just never applied to the original marketplace
purchase flow it was copied from. Fixed the same way: `await refresh()` before `router.push`. This
means every listing type's purchase flow (not just DigitalKey) now updates the header balance live.

## Subscription perk: fee discount
`purchase()` snapshots `SubscriptionsService.effectiveFeePercent(listing.sellerId, baseFee)` — the
seller's plan `platformFeeDiscountPercent` (percentage points, floored at 0) off the global fee.
Verified live: base 10%, discount 3 → snapshot 7; in-flight orders keep their snapshot. Since the
buyer pays the fee (2026-10-03), the discount lowers the *buyer's* fee on that seller's listings —
the member's listings are cheaper to buy, the perk still benefits the seller.

## 2026-09 order card fields
`PublicOrderSummary.listing` now also has `gameName`, `gameSlug` and `imageUrl` (the listing's first
approved image) so the orders page can render the prototype's `.order-thumb` without an N+1; the
three list/detail queries join `listing.game` + `listing.images`.

## 2026-10-02 Digital-key orders start at `Delivered`
Supersedes the gotchas above that describe key orders sitting at `Paid` and the seller clicking
through Start/Deliver.
- In `purchase()`, right after the key claim, a DigitalKey order is set to `Delivered` with
  `deliveredAt = now` and `autoCompleteAt = now + AUTO_COMPLETE_HOURS` (same transaction). The buyer reveals the
  key, then confirms (`acceptDelivery` → `Completed`, seller payout, review) — or the hourly
  auto-complete cron does it after the window (24h since 2026-10-07). Before this, nobody ever "started" a key order, so it could
  never complete, pay out or be reviewed.
- Migration `DeliverKeyOrders1784364000000` moves existing key orders stuck at `paid`/`in_progress`
  to `delivered` with a fresh 72h window — **except orders that have a dispute row**. Not reversible.
- `requestRevision` on a key order → 400 (a key can't be reworked; a bad key goes to a dispute, which
  is still openable from `Delivered`). Cancellation stays forbidden as before.
- A second chat system message ("key delivered") is posted for key orders.
- **New notification**: the buyer gets `order_placed` on every purchase; `order_completed` to the
  buyer now asks for a review. See `backend/src/notifications/CLAUDE.md`.
- Unit: `orders.service.spec.ts` asserts the key order's own `Delivered` update and that the listing
  isn't paused while keys remain. e2e: `digital-keys.e2e-spec.ts`.

## 2026-10-04 client feedback
- **Chat attachments**: `POST orders/:id/messages/attachment` (multipart `file`).
  - Guards: participants only, `UPLOAD_THROTTLE`, `ParseUUIDPipe`, 10MB (`MAX_CHAT_FILE_BYTES`).
  - The file goes through `StorageService.save('attachment')`, which identifies it by content (an
    HTML file labelled PNG → 415).
  - It is posted as a `MessageType.Image` or `File` chat message whose body is the stored URL. The
    notification reads "📷 ფოტო" / "📎 ფაილი".
- **Parties**: `PublicOrderParty` gains `avatarUrl` and `verified` (Verified badge, batched via
  `BadgesService.verifiedSet`).
- **Badges**: `completeOrder` and a dispute's ReleaseToSeller call `BadgesService.onOrdersCompleted`
  (first-order / orders-100).

## 2026-10-07: 24h auto-complete (client decision)
- The window is `orderAutoCompleteHours` in Admin → Settings (default 24; was the constant 72, then
  24): a delivered order completes itself that many hours after delivery unless the buyer confirms
  or opens a dispute first. `autoCompleteAt` is stored at delivery, so later changes don't move it.
- Only new deliveries get 24h. Orders delivered before the deploy keep the deadline they were shown.
- The buyer is told in advance in three places:
  - the `order_delivered` notification (and its email copy) carries the warning;
  - the listing page's Escrow explainer;
  - the order page shows an amber warning under the chat for Paid / InProgress / Delivered orders,
    with the exact time once delivered. The seller sees the mirror text.
- Covered by `test/client-feedback.e2e-spec.ts` (delivered + 24h, notification text).

## Super Admin read access (2026-11-09)

`GET /orders/:id` and `GET /orders/:id/messages` also answer a **Super Admin** who isn't a party
(`canStaffRead`), because Admin → Disputes links to the order page and resolving needs the order +
chat. Before this, staff clicking a dispute got "This order doesn't belong to you" and couldn't reach
the resolve buttons (owner report). Read-only: posting, files, the digital key and every lifecycle
action stay buyer/seller-only; other staff roles still get 403. Covered in
`test/owner-2026-11-09.e2e-spec.ts`.

## Admin → Orders + staff sale bell (2026-11-10)

Owner: "orders come in and I can't see whose order sold, so I can warn the seller." `ORDER_STAFF_ROLES`
(`orders.service.ts`: Super Admin, Main Administrator, Operation Lead, Marketplace & Coaching Ops) can:
- `GET /admin/orders?status=&q=&page=` (`admin-orders.controller.ts` → `OrdersService.adminList`):
  every order newest first, 30 per page, `{items: AdminOrderRow[], total}`. `q` matches order number,
  listing title, buyer or seller username (ILIKE, parameterised). Each row carries buyer + seller
  (id/username/name/email/avatar) — staff-only data, the route is role-guarded.
- open any order page read-only (`canStaffRead` widened from Super Admin to `ORDER_STAFF_ROLES`).
- get one bell item per new order (`notifyStaffOfSale`, key `order:<id>`, links to
  `/admin/orders?q=<number>`). Best-effort: a failure is logged and never fails the purchase.
Covered in `test/owner-2026-11-10.e2e-spec.ts`.

## Round 10 consents (2026-11-28)
`POST /orders` requires `deliveryConsent: true` and `POST /orders/:id/accept` requires
`receiptConsent: true` (`AcceptOrderDto`); each writes a `consent_records` row with the order id
inside the same transaction (`backend/src/compliance/CLAUDE.md`). The order page's Support link
passes `?order=<number>` so a completed order can still be raised with support.
