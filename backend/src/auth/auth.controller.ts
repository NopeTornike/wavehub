import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';
import { SESSION_COOKIE_NAME, SessionService } from './session.service';
import { CurrentUserId } from './current-user.decorator';
import { UsersService } from '../users/users.service';
import { PASSWORD_MIN_LENGTH, PASSWORD_PATTERN } from './password-policy';
import { validDateOfBirth } from '../compliance/compliance.service';
import { RequireTurnstile, turnstileSiteKey } from './turnstile';
import { EDGE_CACHE_LONG, EdgeCache } from '../common/edge-cache';

class RegisterDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-z0-9_-]+$/, {
    message: 'Username must contain only English letters, numbers, underscore, and hyphen',
  })
  username: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  lastName: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long` })
  @Matches(PASSWORD_PATTERN, { message: 'Password must contain at least one letter and one number' })
  password: string;

  // Round 10: date of birth + the terms / accuracy consents, stored with their versions. Optional
  // here so older clients still register; the site then asks in the "complete your profile" window.
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Enter your date of birth' })
  dateOfBirth?: string;

  @IsOptional()
  @IsBoolean()
  acceptTerms?: boolean;
}

class LoginDto {
  // The username or the account's email address (owner design 2026-10-15: "Email or Username").
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  username: string;

  @IsString()
  @IsNotEmpty()
  password: string;

  // "Remember me": off = a browser-session cookie instead of a 7-day one. Defaults to on.
  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

class VerifyEmailDto {
  @IsString()
  @IsNotEmpty()
  token: string;
}

class VerifyEmailCodeDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'The code is 6 digits' })
  code: string;
}

class RequestPasswordResetDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail()
  email: string;
}

// Stricter than the global 100/60s default (see app.module.ts) — these endpoints are brute-force
// targets (credential guessing, account enumeration via check-username/email, token guessing) and
// legitimate use never needs this much throughput. Keep in sync with any similar decision made in
// backend/src/payments/bog-payments.controller.ts.
const AUTH_THROTTLE = { default: { limit: 5, ttl: 60_000 } };
const USERNAME_CHECK_THROTTLE = { default: { limit: 20, ttl: 60_000 } }; // live-typing feedback, needs more headroom

class ResetPasswordDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH, { message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long` })
  @Matches(PASSWORD_PATTERN, { message: 'Password must contain at least one letter and one number' })
  newPassword: string;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly usersService: UsersService,
  ) {}

  // Public Turnstile site key (null = the bot check is off). Same answer for everyone.
  @Get('turnstile')
  @EdgeCache(EDGE_CACHE_LONG)
  turnstile() {
    return { siteKey: turnstileSiteKey() };
  }

  @Post('register')
  @Throttle(AUTH_THROTTLE)
  @RequireTurnstile('register')
  async register(@Body() body: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // Before creating anything: a bad / under-13 date of birth is a 400, not an account.
    if (body.dateOfBirth) validDateOfBirth(body.dateOfBirth);
    try {
      const user = await this.auth.register(body);
      this.sessions.attach(res, user.id);
      await this.auth.recordLogin({ userId: user.id }, req.ip, req.headers['user-agent'], true);
      return { ok: true, user: this.usersService.toPublicUser(user) };
    } catch (err: any) {
      if (err.message === 'USERNAME_TAKEN') {
        throw new HttpException({ ok: false, error: 'Username already taken' }, HttpStatus.CONFLICT);
      }
      if (err.message === 'EMAIL_TAKEN') {
        throw new HttpException({ ok: false, error: 'Email already registered' }, HttpStatus.CONFLICT);
      }
      throw new HttpException({ ok: false, error: 'Server error' }, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @RequireTurnstile('login')
  async login(@Body() body: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const user = await this.auth.login(body);
      this.sessions.attach(res, user.id, body.remember !== false);
      await this.auth.recordLogin({ userId: user.id }, req.ip, req.headers['user-agent'], true);
      return { ok: true, user: this.usersService.toPublicUser(user) };
    } catch (err: any) {
      if (err.message === 'INVALID_CREDENTIALS') {
        await this.auth.recordLogin({ username: body.username }, req.ip, req.headers['user-agent'], false);
        throw new HttpException({ ok: false, error: 'Invalid username or password' }, HttpStatus.UNAUTHORIZED);
      }
      if (err.message === 'ACCOUNT_SUSPENDED') {
        throw new HttpException({ ok: false, error: 'Account suspended or banned' }, HttpStatus.FORBIDDEN);
      }
      throw new HttpException({ ok: false, error: 'Server error' }, HttpStatus.INTERNAL_SERVER_ERROR);
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@Res({ passthrough: true }) res: Response) {
    this.sessions.clear(res);
    return { ok: true };
  }

  // Signs out every device, this one included (a stolen session cookie stops working at once).
  @Post('logout-all')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  async logoutAll(@CurrentUserId() userId: string, @Res({ passthrough: true }) res: Response) {
    await this.usersService.revokeSessions(userId);
    this.sessions.clear(res);
    return { ok: true };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async me(@CurrentUserId() userId: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new HttpException({ ok: false, error: 'User not found' }, HttpStatus.NOT_FOUND);
    }
    this.sessions.renewIfAged(req.cookies?.[SESSION_COOKIE_NAME], res);
    return { ok: true, user: this.usersService.toPublicUser(user) };
  }

  @Get('check-username')
  @Throttle(USERNAME_CHECK_THROTTLE)
  async checkUsername(@Query('username') username: string) {
    if (!username?.trim()) {
      throw new HttpException({ ok: false, error: 'Username is required' }, HttpStatus.BAD_REQUEST);
    }

    const validUsernamePattern = /^[a-z0-9_-]+$/;
    const normalizedUsername = username.trim().toLowerCase();
    if (!validUsernamePattern.test(normalizedUsername)) {
      return { ok: true, available: false };
    }

    const available = !(await this.auth.usernameExists(normalizedUsername));
    return { ok: true, available };
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  async verifyEmail(@Body() body: VerifyEmailDto) {
    try {
      await this.auth.verifyEmail(body.token);
      return { ok: true };
    } catch {
      throw new HttpException({ ok: false, error: 'Invalid or expired verification link' }, HttpStatus.BAD_REQUEST);
    }
  }

  // The 6-digit code from the verification email, typed by the signed-in pending user.
  @Post('verify-email-code')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  @Throttle(AUTH_THROTTLE)
  async verifyEmailCode(@CurrentUserId() userId: string, @Body() body: VerifyEmailCodeDto) {
    try {
      await this.auth.verifyEmailCode(userId, body.code);
      return { ok: true };
    } catch (err) {
      const locked = (err as Error).message === 'CODE_LOCKED';
      throw new HttpException(
        { ok: false, error: locked ? 'Too many wrong codes — request a new email' : 'Wrong or expired code' },
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  @Throttle(AUTH_THROTTLE)
  async resendVerification(@CurrentUserId() userId: string) {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new HttpException({ ok: false, error: 'User not found' }, HttpStatus.NOT_FOUND);
    }
    await this.auth.sendEmailVerification(user);
    return { ok: true };
  }

  @Post('request-password-reset')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  @RequireTurnstile('password_reset')
  async requestPasswordReset(@Body() body: RequestPasswordResetDto) {
    await this.auth.requestPasswordReset(body.email);
    // Always ok:true regardless of whether the email matched an account — see AuthService for why.
    return { ok: true };
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Throttle(AUTH_THROTTLE)
  async resetPassword(@Body() body: ResetPasswordDto) {
    try {
      await this.auth.resetPassword(body.token, body.newPassword);
      return { ok: true };
    } catch {
      throw new HttpException({ ok: false, error: 'Invalid or expired reset link' }, HttpStatus.BAD_REQUEST);
    }
  }
}
