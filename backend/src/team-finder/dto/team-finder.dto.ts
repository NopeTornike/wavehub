import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { TEAM_FINDER_ROLES } from '@wavehub/shared-types';
import type { TeamFinderRole, TeamFinderTeamStatus } from '@wavehub/shared-types';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class TeamFinderProfileDto {
  @IsIn(TEAM_FINDER_ROLES)
  role: TeamFinderRole;

  @IsInt()
  @Min(0)
  @Max(50000)
  hours: number;

  @Transform(trim)
  @IsString()
  @MaxLength(200)
  @Matches(/^https?:\/\/(?:www\.)?faceit\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?players\/[A-Za-z0-9_.-]{2,32}(?:[/?#].*)?$/, {
    message: 'Enter your FACEIT profile link (https://www.faceit.com/en/players/NickName)',
  })
  faceitUrl: string;

  // The level the player chose; replaced by FACEIT's when the server can check it.
  @IsInt()
  @Min(1)
  @Max(10)
  faceitLevel: number;

  @Transform(trim)
  @IsString()
  @Matches(/^7656119\d{10}$/, { message: 'Steam ID64 is 17 digits and starts with 7656119' })
  steamId64: string;

  // A Discord username (same rule as tournament registration).
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @Matches(/^[a-z0-9_.]{2,32}$/, { message: 'Enter your Discord username (letters, digits, _ and .)' })
  discord: string;
}

export class TeamFinderTeamDto {
  @Transform(trim)
  @IsString()
  @Length(2, 30)
  name: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9]{0,6}$/, { message: 'Tag must be up to 6 letters or digits' })
  tag?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  levelMin?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  levelMax?: number | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  trainingTime?: string;

  @IsOptional()
  @IsIn(['recruiting', 'closed'])
  status?: TeamFinderTeamStatus;
}

// "Find another": the ids already suggested (teams and players) are skipped.
export class TeamFinderMatchDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  skip?: string[];
}

// Accepting a suggested squad: the four players to invite and the new team's name.
export class TeamFinderSquadDto {
  @Transform(trim)
  @IsString()
  @Length(2, 30)
  name: string;

  @IsArray()
  @ArrayMaxSize(4)
  @IsUUID('all', { each: true })
  userIds: string[];
}

export class TeamFinderInviteDto {
  @IsUUID()
  userId: string;
}

export class TeamFinderMessageDto {
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  body: string;
}

export class TeamFinderRegisterDto {
  @IsUUID()
  tournamentId: string;

  // Paid tournaments only (round 10) — passed through to TournamentsService.registerTeam.
  @IsOptional()
  @IsBoolean()
  ageConsent?: boolean;

  @IsOptional()
  @IsBoolean()
  rulesConsent?: boolean;
}

export class TeamFinderListQueryDto {
  @IsOptional()
  @IsIn(TEAM_FINDER_ROLES)
  role?: TeamFinderRole;

  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)))
  @IsInt()
  @Min(1)
  @Max(10)
  minLevel?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(40)
  q?: string;
}
