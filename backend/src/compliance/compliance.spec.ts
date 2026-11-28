import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ageOn, isPaidTournament } from '@wavehub/shared-types';
import { assertAdultPlayers, tbilisiToday } from './consent.util';
import { validDateOfBirth } from './compliance.service';
import { maskIban, normalizeIban } from '../withdrawals/withdrawals.service';

describe('round 10 compliance helpers', () => {
  const today = '2026-11-28';

  it('computes age on a date, birthday inclusive', () => {
    expect(ageOn('2008-11-28', today)).toBe(18);
    expect(ageOn('2008-11-29', today)).toBe(17);
  });

  it('validates a date of birth', () => {
    expect(validDateOfBirth('2000-02-29', today)).toBe('2000-02-29');
    expect(() => validDateOfBirth('2001-02-29', today)).toThrow(BadRequestException);
    expect(() => validDateOfBirth('2027-01-01', today)).toThrow(BadRequestException);
    expect(() => validDateOfBirth('1890-01-01', today)).toThrow(BadRequestException);
    expect(() => validDateOfBirth('2015-01-01', today)).toThrow(/at least 13/);
  });

  it('blocks minors and missing dates of birth from paid tournaments', () => {
    expect(() => assertAdultPlayers([{ username: 'a', dateOfBirth: '2000-01-01' }], today)).not.toThrow();
    expect(() => assertAdultPlayers([{ username: 'a', dateOfBirth: '2000-01-01' }, { username: 'kid', dateOfBirth: '2010-01-01' }], today)).toThrow(/@kid/);
    expect(() => assertAdultPlayers([{ username: 'nodob', dateOfBirth: null }], today)).toThrow(ForbiddenException);
  });

  it('treats empty / zero / free entry fees as free', () => {
    for (const fee of ['', '0', '0 GEL', '0₾', 'Free', 'უფასო', '—', '0.00']) expect(isPaidTournament({ entryFee: fee })).toBe(false);
    for (const fee of ['10 GEL', '5₾', '20 ლარი']) expect(isPaidTournament({ entryFee: fee })).toBe(true);
    expect(isPaidTournament({})).toBe(false);
  });

  it('normalises and checksums an IBAN', () => {
    expect(normalizeIban('ge29 nb00 0000 0101 9049 17')).toBe('GE29NB0000000101904917');
    expect(normalizeIban('GE29NB0000000101904918')).toBeNull();
    expect(normalizeIban('hello')).toBeNull();
    expect(maskIban('GE29NB0000000101904917')).toBe('GE29 •••• 4917');
  });

  it('gives a Tbilisi calendar date', () => {
    expect(tbilisiToday(Date.parse('2026-11-27T21:00:00Z'))).toBe('2026-11-28');
  });
});
