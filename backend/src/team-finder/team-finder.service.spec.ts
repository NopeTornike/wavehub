import { distance, openRoles, pickSquad } from './team-finder.service';
import type { TeamFinderRole } from '@wavehub/shared-types';

const p = (userId: string, role: TeamFinderRole, level: number | null, hours = 2000, elo: number | null = null) => ({ userId, role, level, elo, hours });

describe('team finder matching', () => {
  it('openRoles: 1 AWP, 1 IGL, 3 RIFLE minus who is there', () => {
    expect(openRoles([])).toEqual(['awp', 'igl', 'rifle', 'rifle', 'rifle']);
    expect(openRoles(['rifle', 'awp'])).toEqual(['igl', 'rifle', 'rifle']);
    expect(openRoles(['awp', 'igl', 'rifle', 'rifle', 'rifle'])).toEqual([]);
  });

  it('distance: level counts most, unknown level is a fixed penalty, ELO when both known', () => {
    expect(distance(p('a', 'awp', 8), p('b', 'igl', 8))).toBe(0);
    expect(distance(p('a', 'awp', 8), p('b', 'igl', 5))).toBe(3);
    expect(distance(p('a', 'awp', null), p('b', 'igl', 5))).toBe(2);
    expect(distance(p('a', 'awp', 8, 2000, 1800), p('b', 'igl', 8, 2000, 2100))).toBe(2);
    expect(distance(p('a', 'awp', 8, 2000), p('b', 'igl', 8, 3000))).toBeLessThan(0.5);
  });

  it('pickSquad: never two of a role beyond the slots, closest players win, null when a role is missing', () => {
    const me = p('me', 'awp', 7);
    const pool = [p('x', 'awp', 7), p('i1', 'igl', 2), p('i2', 'igl', 7), p('r1', 'rifle', 7), p('r2', 'rifle', 8), p('r3', 'rifle', 6), p('r4', 'rifle', 1)];
    const squad = pickSquad(me, pool)!;
    expect(squad.map((s) => s.userId).sort()).toEqual(['i2', 'r1', 'r2', 'r3']);
    expect(pickSquad(me, pool.filter((s) => s.role !== 'igl'))).toBeNull();
  });
});
