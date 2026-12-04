import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PromoCode, PromoRedemption } from './promo-code.entity';
import { Banner } from './banner.entity';
import { HomeSection, HomeServiceCard } from './home-card.entity';
import { HomeCmsService } from './home-cms.service';
import { HomeCmsController } from './home-cms.controller';
import { MarketingService } from './marketing.service';
import { MarketingController } from './marketing.controller';
import { AuthModule } from '../auth/auth.module';
import { AdminModule } from '../admin/admin.module';
import { WalletModule } from '../wallet/wallet.module';
import { StorageModule } from '../storage/storage.module';

// Promo codes (spendable WaveCoin credit), homepage banners and the home page CMS (service cards,
// section switches) — see marketing/CLAUDE.md.
@Module({
  imports: [TypeOrmModule.forFeature([PromoCode, PromoRedemption, Banner, HomeServiceCard, HomeSection]), AuthModule, AdminModule, WalletModule, StorageModule],
  controllers: [MarketingController, HomeCmsController],
  providers: [MarketingService, HomeCmsService],
})
export class MarketingModule {}
