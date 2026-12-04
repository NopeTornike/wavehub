import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { HOME_CARD_FEATURES, HOME_CARD_TONES, HOME_SECTION_KEYS, type HomeCardFeature, type HomeCardTone, type HomeSectionKey } from '@wavehub/shared-types';
import { BANNER_LINK } from './marketing.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const LINK_MESSAGE = 'Link: a site path like /coaching or an https:// address';

export class UpdateHomeCardDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  title?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  subtitle?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  @Matches(BANNER_LINK, { message: LINK_MESSAGE })
  linkUrl?: string;

  @IsOptional()
  @IsIn(HOME_CARD_TONES)
  tone?: HomeCardTone;

  @IsOptional()
  @IsBoolean()
  wide?: boolean;

  @IsOptional()
  @IsBoolean()
  visible?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsIn(HOME_CARD_FEATURES)
  requiresFeature?: HomeCardFeature | null;
}

export class CreateHomeCardDto extends UpdateHomeCardDto {
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  declare title: string;

  @Transform(trim)
  @IsString()
  @MaxLength(300)
  @Matches(BANNER_LINK, { message: LINK_MESSAGE })
  declare linkUrl: string;
}

export class HomeCardOrderDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  ids: string[];
}

class HomeSectionSwitch {
  @IsIn(HOME_SECTION_KEYS)
  key: HomeSectionKey;

  @IsBoolean()
  visible: boolean;
}

export class HomeSectionsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(HOME_SECTION_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => HomeSectionSwitch)
  sections: HomeSectionSwitch[];
}
