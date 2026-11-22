import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PlatformSettings, PLATFORM_SETTINGS_SINGLETON_ID } from './platform-settings.entity';
import { UpdatePlatformSettingsDto } from './dto/update-platform-settings.dto';
import { AdminRole } from '@wavehub/shared-types';
import type { PlatformFeatures, PlatformTimings, StaffPermissions, SupportPermissions } from '@wavehub/shared-types';

const NO_SUPPORT_PERMISSIONS: SupportPermissions = { walletAdjust: false, walletAdjustMax: 100, suspendUsers: false };

const MAINTENANCE_CACHE_TTL_MS = 5_000;
const FEATURES_CACHE_TTL_MS = 15_000;
export const DEFAULT_FEATURES: PlatformFeatures = { tournamentLeaderboard: true, sellerLeaderboard: true, rewardsHub: true, homeCountdown: true, homeActivity: true, teamFinder: true };

@Injectable()
export class PlatformSettingsService {
  private maintenanceCache?: { value: boolean; expiresAt: number };
  private featuresCache?: { value: PlatformFeatures; expiresAt: number };

  constructor(@InjectRepository(PlatformSettings) private readonly repo: Repository<PlatformSettings>) {}

  // The migration seeds the one row this table will ever have — a missing row means the migration
  // never ran, which is a deployment bug worth failing loudly on, not silently re-creating a
  // default row for (that would mask the real problem).
  async get(): Promise<PlatformSettings> {
    const row = await this.repo.findOne({ where: { id: PLATFORM_SETTINGS_SINGLETON_ID } });
    if (!row) {
      throw new InternalServerErrorException('Platform settings row is missing — migrations may not have run');
    }
    return row;
  }

  async getPlatformFeePercent(): Promise<number> {
    return (await this.get()).platformFeePercent;
  }

  // Coaching sessions' fee — its own setting since 2026-10-04 (client feedback #16).
  async getCoachingFeePercent(): Promise<number> {
    return (await this.get()).coachingFeePercent;
  }

  // Auto-accept windows (Admin → Settings, owner 2026-10-07).
  async getOrderAutoCompleteHours(): Promise<number> {
    return (await this.get()).orderAutoCompleteHours;
  }

  async getSessionAutoConfirmHours(): Promise<number> {
    return (await this.get()).sessionAutoConfirmHours;
  }

  // The public, non-sensitive slice the site shows buyers up front ("auto-completes after N hours").
  async getTimings(): Promise<PlatformTimings> {
    const s = await this.get();
    return { orderAutoCompleteHours: s.orderAutoCompleteHours, sessionAutoConfirmHours: s.sessionAutoConfirmHours };
  }

  // Public show/hide switches, read by public pages on every visit — cached a few seconds; a
  // change through setFeatures/update refreshes it at once.
  async getFeatures(): Promise<PlatformFeatures> {
    const now = Date.now();
    if (this.featuresCache && this.featuresCache.expiresAt > now) return this.featuresCache.value;
    const value = { ...DEFAULT_FEATURES, ...((await this.get()).features ?? {}) };
    this.featuresCache = { value, expiresAt: now + FEATURES_CACHE_TTL_MS };
    return value;
  }

  async setFeatures(patch: Partial<PlatformFeatures>): Promise<PlatformFeatures> {
    const current = await this.get();
    const features = { ...DEFAULT_FEATURES, ...(current.features ?? {}), ...patch };
    await this.repo.update(PLATFORM_SETTINGS_SINGLETON_ID, { features });
    this.featuresCache = undefined;
    return features;
  }

  async getMinWithdrawalWaveCoin(): Promise<number> {
    return (await this.get()).minWithdrawalWaveCoin;
  }

  // Read on every non-GET request by MaintenanceGuard, so it's cached for a few seconds instead of
  // costing a DB round-trip per request. `update()` refreshes the cache immediately, so the
  // instance that flips the flag reacts at once; this is a single-instance deployment (see root
  // CLAUDE.md), and any other instance would converge within MAINTENANCE_CACHE_TTL_MS. Fails OPEN
  // (returns false) if the settings row can't be read — a DB blip must not turn into a
  // self-inflicted outage on top of the blip; the request would fail on its own DB access anyway.
  async isMaintenanceMode(): Promise<boolean> {
    const now = Date.now();
    if (this.maintenanceCache && this.maintenanceCache.expiresAt > now) {
      return this.maintenanceCache.value;
    }
    try {
      const value = (await this.get()).maintenanceMode === true;
      this.maintenanceCache = { value, expiresAt: now + MAINTENANCE_CACHE_TTL_MS };
      return value;
    } catch {
      return false;
    }
  }

  async getSupportPermissions(): Promise<SupportPermissions> {
    return { ...NO_SUPPORT_PERMISSIONS, ...((await this.get()).supportPermissions ?? {}) };
  }

  // What the given staff role may do among the Super-Admin-controlled powers. Super Admin: all, no
  // cap. Support Specialist: whatever the Super Admin switched on. Any other role: none (their
  // fixed role permissions are unchanged).
  async staffPermissions(role: AdminRole | null): Promise<StaffPermissions> {
    if (role === AdminRole.SuperAdmin) return { walletAdjust: true, walletAdjustMax: null, suspendUsers: true };
    if (role === AdminRole.SupportSpecialist) {
      const p = await this.getSupportPermissions();
      return { walletAdjust: p.walletAdjust, walletAdjustMax: p.walletAdjustMax, suspendUsers: p.suspendUsers };
    }
    return { walletAdjust: false, walletAdjustMax: null, suspendUsers: false };
  }

  async update(patch: UpdatePlatformSettingsDto): Promise<PlatformSettings> {
    const { supportPermissions, features, ...rest } = patch;
    if (features) await this.setFeatures(features);
    if (Object.keys(rest).length || supportPermissions) await this.repo.update(PLATFORM_SETTINGS_SINGLETON_ID, {
      ...rest,
      ...(supportPermissions ? { supportPermissions: { ...supportPermissions } } : {}),
    });
    this.maintenanceCache = undefined;
    const row = await this.get();
    this.maintenanceCache = { value: row.maintenanceMode === true, expiresAt: Date.now() + MAINTENANCE_CACHE_TTL_MS };
    return row;
  }
}
