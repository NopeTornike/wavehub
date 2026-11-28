import { Equals, IsBoolean } from 'class-validator';

// Round 10 (owner): before confirming receipt the buyer ticks "I checked the product, I have access
// and it matches the description"; stored with its text version in consent_records.
export class AcceptOrderDto {
  @IsBoolean()
  @Equals(true, { message: 'Please confirm you checked the product' })
  receiptConsent: boolean;
}
