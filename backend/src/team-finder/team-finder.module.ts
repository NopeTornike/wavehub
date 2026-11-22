import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StorageModule } from '../storage/storage.module';
import { TournamentsModule } from '../tournaments/tournaments.module';
import { User } from '../users/user.entity';
import { FaceitService } from './faceit.service';
import { TeamFinderController } from './team-finder.controller';
import {
  TeamFinderInviteEntity,
  TeamFinderMemberEntity,
  TeamFinderMessageEntity,
  TeamFinderProfileEntity,
  TeamFinderTeamEntity,
} from './team-finder.entities';
import { TeamFinderService } from './team-finder.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([TeamFinderProfileEntity, TeamFinderTeamEntity, TeamFinderMemberEntity, TeamFinderInviteEntity, TeamFinderMessageEntity, User]),
    AuthModule,
    NotificationsModule,
    StorageModule,
    TournamentsModule,
  ],
  controllers: [TeamFinderController],
  providers: [TeamFinderService, FaceitService],
})
export class TeamFinderModule {}
