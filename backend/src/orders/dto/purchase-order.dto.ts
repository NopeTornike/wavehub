import { Equals, IsBoolean, IsObject, IsOptional, IsUUID } from 'class-validator';

export class PurchaseOrderDto {
  @IsUUID()
  listingId: string;

  // Required for service listings, ignored for item listings — validated imperatively in
  // OrdersService, not here, matching the pattern in listings/dto/create-listing.dto.ts.
  @IsOptional()
  @IsUUID()
  packageId?: string;

  @IsOptional()
  @IsObject()
  requirementsAnswers?: Record<string, unknown>;

  // Round 10 (owner): the buyer ticks "delivery starts right away" before paying; stored with its
  // text version in consent_records.
  @IsBoolean()
  @Equals(true, { message: 'Please agree to the delivery terms' })
  deliveryConsent: boolean;
}
