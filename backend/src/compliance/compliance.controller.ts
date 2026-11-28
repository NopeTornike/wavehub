import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Equals, IsBoolean, IsString, Matches } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { AdminRole } from '@wavehub/shared-types';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUserId } from '../auth/current-user.decorator';
import { AdminGuard } from '../admin/admin-role.guard';
import { RequireAdminRole } from '../admin/require-admin-role.decorator';
import { ComplianceService } from './compliance.service';
import { CREATE_THROTTLE } from '../common/throttle';

export class CompleteComplianceDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Enter your date of birth' })
  dateOfBirth: string;

  @IsBoolean()
  @Equals(true, { message: 'Please accept the updated terms' })
  acceptTerms: boolean;

  @IsBoolean()
  @Equals(true, { message: 'Please confirm your information is correct' })
  confirmAccuracy: boolean;
}

@Controller()
@UseGuards(AuthGuard)
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  @Get('compliance/me')
  status(@CurrentUserId() userId: string) {
    return this.compliance.status(userId);
  }

  @Post('compliance/me')
  @HttpCode(HttpStatus.OK)
  @Throttle(CREATE_THROTTLE)
  complete(@CurrentUserId() userId: string, @Body() dto: CompleteComplianceDto) {
    return this.compliance.complete(userId, dto.dateOfBirth);
  }

  @Get('compliance/me/consents')
  mine(@CurrentUserId() userId: string) {
    return this.compliance.history(userId);
  }

  // Staff: a user's consent history (Admin → Users → detail).
  @Get('admin/users/:id/consents')
  @UseGuards(AdminGuard)
  @RequireAdminRole(AdminRole.OperationLead, AdminRole.MainAdministrator, AdminRole.TrustSafetyOfficer, AdminRole.SupportSpecialist)
  forUser(@Param('id', ParseUUIDPipe) id: string) {
    return this.compliance.history(id);
  }
}
