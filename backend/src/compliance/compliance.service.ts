import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  ageOn,
  ConsentKind,
  MIN_ACCOUNT_AGE,
  PAID_TOURNAMENT_MIN_AGE,
  TERMS_VERSION,
} from '@wavehub/shared-types';
import type { ComplianceStatus, ConsentRecordView } from '@wavehub/shared-types';
import { ConsentRecord } from './consent-record.entity';
import { User } from '../users/user.entity';

import { assertAdultPlayers, recordConsent, tbilisiToday, type ConsentRefs } from './consent.util';

export { tbilisiToday };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Validates a YYYY-MM-DD date of birth: a real calendar date, not in the future, at least
// MIN_ACCOUNT_AGE and at most 120 years old. Returns the normalised string.
export function validDateOfBirth(value: string, today = tbilisiToday()): string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) throw new BadRequestException('Enter your date of birth');
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new BadRequestException('Enter your date of birth');
  const age = ageOn(value, today);
  if (age < 0 || value > today) throw new BadRequestException('Enter your date of birth');
  if (age > 120) throw new BadRequestException('Enter your date of birth');
  if (age < MIN_ACCOUNT_AGE) throw new BadRequestException(`You must be at least ${MIN_ACCOUNT_AGE} years old to use WaveHubX`);
  return value;
}

@Injectable()
export class ComplianceService {
  constructor(
    @InjectRepository(ConsentRecord) private readonly consents: Repository<ConsentRecord>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  // One consent row with the current version of `kind`'s text. Pass the caller's transaction
  // `manager` so the consent and the action it covers commit (or roll back) together.
  async record(userId: string, kind: ConsentKind, refs: ConsentRefs = {}, manager?: EntityManager): Promise<void> {
    await recordConsent(manager ?? this.consents.manager, userId, kind, refs);
  }

  async status(userId: string): Promise<ComplianceStatus> {
    const user = await this.users.findOne({ where: { id: userId }, select: { id: true, dateOfBirth: true, termsVersion: true } });
    if (!user) throw new NotFoundException('User not found');
    return {
      dateOfBirth: user.dateOfBirth ?? null,
      termsVersion: user.termsVersion ?? null,
      currentTermsVersion: TERMS_VERSION,
      needsUpdate: !user.dateOfBirth || user.termsVersion !== TERMS_VERSION,
    };
  }

  // The "complete your profile" window and registration: date of birth (set once — a different
  // date later is refused; support can correct it), current terms, accuracy. Both consents are
  // stored with their versions.
  async complete(userId: string, dateOfBirth: string, manager?: EntityManager): Promise<ComplianceStatus> {
    const dob = validDateOfBirth(dateOfBirth);
    const run = async (m: EntityManager) => {
      const user = await m.findOne(User, { where: { id: userId }, select: { id: true, dateOfBirth: true }, lock: { mode: 'pessimistic_write' } });
      if (!user) throw new NotFoundException('User not found');
      if (user.dateOfBirth && user.dateOfBirth !== dob) {
        throw new ForbiddenException('Your date of birth is already set — contact support to correct it');
      }
      await m.update(User, userId, { dateOfBirth: dob, termsVersion: TERMS_VERSION });
      await this.record(userId, ConsentKind.Terms, {}, m);
      await this.record(userId, ConsentKind.ProfileAccuracy, {}, m);
    };
    if (manager) await run(manager);
    else await this.users.manager.transaction(run);
    return this.status(userId);
  }

  async history(userId: string, limit = 200): Promise<ConsentRecordView[]> {
    const rows = await this.consents.find({ where: { userId }, order: { createdAt: 'DESC' }, take: limit });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      version: r.version,
      orderId: r.orderId,
      tournamentId: r.tournamentId,
      listingId: r.listingId,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  // Paid tournaments: every listed account must have a date of birth and be 18+. Throws with the
  // usernames that block the registration.
  async assertAdults(userIds: string[]): Promise<void> {
    const ids = [...new Set(userIds)];
    if (!ids.length) return;
    const rows = await this.users.find({ where: { id: In(ids) }, select: { id: true, username: true, dateOfBirth: true } });
    assertAdultPlayers(rows, tbilisiToday());
  }

}
