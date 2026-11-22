import type { TeamFinderRole } from '@wavehub/shared-types'
import { TEAM_FINDER_ROLES, TEAM_FINDER_SLOTS } from '@wavehub/shared-types'

// Free slots of a 1 AWP / 1 IGL / 3 RIFLE team, one entry per slot (same rule as the backend's openRoles).
export function openRolesFor(memberRoles: TeamFinderRole[]): TeamFinderRole[] {
  const out: TeamFinderRole[] = []
  for (const role of TEAM_FINDER_ROLES) {
    for (let i = memberRoles.filter((r) => r === role).length; i < TEAM_FINDER_SLOTS[role]; i += 1) out.push(role)
  }
  return out
}
