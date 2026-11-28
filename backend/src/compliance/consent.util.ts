import type { EntityManager } from 'typeorm';
import { ForbiddenException } from '@nestjs/common';
import { ageOn, CONSENT_VERSIONS, ConsentKind, PAID_TOURNAMENT_MIN_AGE } from '@wavehub/shared-types';
import { ConsentRecord } from './consent-record.entity';

export interface ConsentRefs {
  orderId?: string | null;
  tournamentId?: string | null;
  listingId?: string | null;
}

// One consent row with the current version of `kind`'s text, inside the caller's transaction so
// the consent and the action it covers commit or roll back together. Used without ComplianceModule
// by modules that can't import it (auth, orders, listings, tournaments — no circular imports).
export async function recordConsent(manager: EntityManager, userId: string, kind: ConsentKind, refs: ConsentRefs = {}): Promise<void> {
  await manager.getRepository(ConsentRecord).insert({
    userId,
    kind,
    version: CONSENT_VERSIONS[kind],
    orderId: refs.orderId ?? null,
    tournamentId: refs.tournamentId ?? null,
    listingId: refs.listingId ?? null,
  });
}

// The 18+ rule for paid tournaments (owner round 10), as a pure check over already-loaded users so
// TournamentsService can run it inside its registration transaction without importing this module.
export function assertAdultPlayers(users: { username: string; dateOfBirth: string | null }[], today: string): void {
  const minors = users.filter((u) => u.dateOfBirth && ageOn(u.dateOfBirth, today) < PAID_TOURNAMENT_MIN_AGE).map((u) => '@' + u.username);
  if (minors.length) throw new ForbiddenException(`Paid tournaments are 18+ only: ${minors.join(', ')}`);
  const missing = users.filter((u) => !u.dateOfBirth).map((u) => '@' + u.username);
  if (missing.length) throw new ForbiddenException(`Date of birth missing for: ${missing.join(', ')} — add it in your profile first`);
}

// Today's date in Tbilisi (UTC+4, no DST) as YYYY-MM-DD.
export function tbilisiToday(now = Date.now()): string {
  return new Date(now + 4 * 3600_000).toISOString().slice(0, 10);
}
