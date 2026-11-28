import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsObject, IsOptional, IsString, Length, Matches, Min, ValidateIf } from 'class-validator';
import { WithdrawMethod } from '@wavehub/shared-types';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value);

export class CreateWithdrawRequestDto {
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  amountWaveCoin: number;

  @IsEnum(WithdrawMethod)
  method: WithdrawMethod;

  // PayPal / Wise contact details — loose, as before. Bank transfers use the typed fields below.
  @IsOptional()
  @IsObject()
  payoutDetails?: Record<string, string>;

  // Round 10 (owner): bank transfers need the account holder's full name, IBAN and bank name.
  @ValidateIf((dto: CreateWithdrawRequestDto) => dto.method === WithdrawMethod.BankTransfer)
  @Transform(trim)
  @IsString()
  @Length(3, 120, { message: 'Enter the account holder’s full name' })
  accountHolderName?: string;

  // Spaces allowed on input; the service normalises and checks the IBAN checksum (mod 97).
  @ValidateIf((dto: CreateWithdrawRequestDto) => dto.method === WithdrawMethod.BankTransfer)
  @IsString()
  @Matches(/^[A-Za-z]{2}[0-9]{2}[A-Za-z0-9 ]{10,40}$/, { message: 'Enter a valid IBAN' })
  iban?: string;

  @ValidateIf((dto: CreateWithdrawRequestDto) => dto.method === WithdrawMethod.BankTransfer)
  @Transform(trim)
  @IsString()
  @Length(2, 80, { message: 'Enter the bank name' })
  bankName?: string;
}
