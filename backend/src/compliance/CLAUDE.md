# compliance

## Purpose
Round 10 (owner, 2026-11-28): stored consent history, date of birth, and the 18+ rule for paid
tournaments. Every required tick on the site writes one `consent_records` row with the version of
the text the person saw, the user id and the related order / tournament / listing id.

## Key files
- `consent-record.entity.ts` — `consent_records` (`userId` FK cascade, `kind`, `version`,
  `orderId`, `tournamentId`, `listingId`, `createdAt`). Migration `1784402000000-Round10Compliance`
  (also adds `users.dateOfBirth/termsVersion/identityStatus/sellerType/sellerTypeVerified` and the
  withdrawal bank columns).
- `consent.util.ts` — `recordConsent(manager, userId, kind, refs)` (inside the caller's transaction)
  and the pure `assertAdultPlayers(users, today)` + `tbilisiToday()`. Modules that can't import
  `ComplianceModule` (auth, orders, listings, tournaments — circular imports) use these directly.
- `compliance.service.ts` — `validDateOfBirth` (YYYY-MM-DD, real date, not future, ≤120, ≥13 =
  `MIN_ACCOUNT_AGE`), `status`, `complete`, `history`, `assertAdults`.
- `compliance.controller.ts` — `GET/POST /compliance/me` (DOB + `acceptTerms` + `confirmAccuracy`,
  both `Equals(true)`), `GET /compliance/me/consents`, `GET /admin/users/:id/consents` (Operation
  Lead, Main Administrator, Trust & Safety, Support).
- Texts and versions: `CONSENT_TEXTS` / `CONSENT_VERSIONS` / `TERMS_VERSION` in shared-types — change
  a text → bump its version, so old rows still say which text was accepted.

## Where each consent is recorded
| Kind | Where | Refs |
|---|---|---|
| `terms`, `profile_accuracy` | registration (DOB + `acceptTerms`), `POST /compliance/me` | — |
| `digital_delivery` | `POST /orders` (`deliveryConsent: true` required) | orderId |
| `order_receipt` | `POST /orders/:id/accept` (`receiptConsent: true` required) | orderId |
| `seller_listing` | `POST /listings` (`sellerTermsConsent: true` required) | listingId |
| `tournament_age`, `tournament_rules` | paid tournament registration — one row each per player | tournamentId |

## Behaviour
- **Existing users**: `needsUpdate` when there's no DOB or `termsVersion !== TERMS_VERSION`; the
  frontend `ComplianceGate` blocks every page except `/pages/*` until done. The DOB can be set once by
  the user; a different later date → 403 "contact support"; staff correct it in Admin → Users
  (`POST /admin/users/:id/compliance`, audited `user.set_compliance` with a reason).
- **Paid tournaments** (`isPaidTournament(details)` — entry fee not empty / 0 / free / უფასო):
  `ageConsent` + `rulesConsent` required (400), and every player (captain + all linked teammates)
  must have a DOB showing 18+ (403 naming them). Free tournaments need neither.

## Status
Unit: `compliance.spec.ts`. E2E: `test/compliance.e2e-spec.ts`. The e2e `Client.post` adds the three
order/listing consent flags automatically (`postRaw` to test without); `registerUser` registers adults.
