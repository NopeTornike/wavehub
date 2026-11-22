import { Injectable, Logger } from '@nestjs/common';

// A player's CS2 numbers as FACEIT reports them.
export interface FaceitPlayer {
  playerId: string;
  nickname: string;
  steamId64: string | null;
  level: number | null;
  elo: number | null;
}

export type FaceitLookup =
  | { status: 'found'; player: FaceitPlayer }
  | { status: 'not_found' }
  | { status: 'unavailable' }; // no API key, FACEIT down or rate-limited

// `https://www.faceit.com/en/players/NickName` (any language segment, optional trailing path).
const FACEIT_URL = /^https?:\/\/(?:www\.)?faceit\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?players\/([A-Za-z0-9_.-]{2,32})(?:[/?#].*)?$/;

export function faceitNicknameFromUrl(url: string): string | null {
  return FACEIT_URL.exec(url.trim())?.[1] ?? null;
}

// FACEIT Data API v4 (https://open.faceit.com). Needs a server-side API key (`FACEIT_API_KEY`,
// created at developers.faceit.com). Without it every lookup is `unavailable` and Team Finder falls
// back to the level the player chose, shown as not verified — never an invented ELO (rule #6).
@Injectable()
export class FaceitService {
  private readonly logger = new Logger(FaceitService.name);

  get available(): boolean {
    return Boolean(process.env.FACEIT_API_KEY?.trim());
  }

  async lookup(nickname: string): Promise<FaceitLookup> {
    const key = process.env.FACEIT_API_KEY?.trim();
    if (!key) return { status: 'unavailable' };
    try {
      const res = await fetch(`https://open.faceit.com/data/v4/players?nickname=${encodeURIComponent(nickname)}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      if (res.status === 404) return { status: 'not_found' };
      if (!res.ok) {
        this.logger.warn(`FACEIT lookup failed with HTTP ${res.status}`);
        return { status: 'unavailable' };
      }
      const body = (await res.json()) as {
        player_id?: string;
        nickname?: string;
        steam_id_64?: string;
        games?: Record<string, { skill_level?: number; faceit_elo?: number; game_player_id?: string } | undefined>;
      };
      if (!body.player_id) return { status: 'not_found' };
      const cs2 = body.games?.cs2 ?? body.games?.csgo;
      const level = Number(cs2?.skill_level);
      const elo = Number(cs2?.faceit_elo);
      return {
        status: 'found',
        player: {
          playerId: body.player_id,
          nickname: body.nickname ?? nickname,
          steamId64: body.steam_id_64 ?? cs2?.game_player_id ?? null,
          level: Number.isFinite(level) && level > 0 ? level : null,
          elo: Number.isFinite(elo) && elo > 0 ? elo : null,
        },
      };
    } catch (err) {
      this.logger.warn(`FACEIT lookup error: ${(err as Error).name}`);
      return { status: 'unavailable' };
    }
  }
}
