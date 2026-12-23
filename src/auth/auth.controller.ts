import { Body, Controller, Get, HttpCode, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service.js';
import { CurrentUser, type AuthUser } from './auth-user.js';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  GoogleLoginDto,
  GoogleStartDto,
  LoginDto,
  RefreshDto,
  ResetPasswordDto,
  SignupDto,
  TokenDto,
  UpdateProfileDto,
} from './dto/auth.dto.js';
import { GoogleService } from './google.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

// Credential endpoints get a much tighter limit than the global default.
const strict = Throttle({ default: { limit: 5, ttl: 60_000 } });

// Each address may create at most 5 accounts in 30 minutes.
const signupLimit = Throttle({ default: { limit: 5, ttl: 30 * 60_000 } });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly google: GoogleService,
  ) {}

  /** Whether to show the "Continue with Google" button. */
  @Get('google/enabled')
  googleEnabled() {
    return { enabled: this.google.enabled };
  }

  @Get('google')
  googleStart(@Query() dto: GoogleStartDto) {
    return { url: this.google.authorizationUrl(dto.state) };
  }

  /** The admin panel's own "Sign in with Google": staff only, and never creates an account. */
  @Get('google/admin')
  googleAdminStart(@Query() dto: GoogleStartDto) {
    return { url: this.google.authorizationUrl(dto.state, 'admin') };
  }

  @strict
  @HttpCode(200)
  @Post('google/admin')
  async googleAdminLogin(@Body() dto: GoogleLoginDto) {
    return this.auth.googleAdminLogin(await this.google.profileFromCode(dto.code, 'admin'));
  }

  @strict
  @HttpCode(200)
  @Post('google')
  async googleLogin(@Body() dto: GoogleLoginDto) {
    return this.auth.googleLogin(await this.google.profileFromCode(dto.code));
  }

  @signupLimit
  @Post('signup')
  signup(@Body() dto: SignupDto) {
    return this.auth.signup(dto);
  }

  @strict
  @HttpCode(200)
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @HttpCode(200)
  @Post('refresh')
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @HttpCode(204)
  @Post('logout')
  async logout(@Body() dto: RefreshDto) {
    await this.auth.logout(dto.refreshToken);
  }

  @strict
  @HttpCode(204)
  @Post('verify-email')
  async verifyEmail(@Body() dto: TokenDto) {
    await this.auth.verifyEmail(dto.token);
  }

  @strict
  @UseGuards(JwtAuthGuard)
  @HttpCode(204)
  @Post('resend-verification')
  async resendVerification(@CurrentUser() user: AuthUser) {
    await this.auth.resendVerification(user.id);
  }

  @strict
  @HttpCode(202)
  @Post('forgot-password')
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.auth.forgotPassword(dto.email);
    return { message: 'If that email has an account, a reset link has been sent. Please wait a few minutes before asking again.' };
  }

  @strict
  @HttpCode(204)
  @Post('reset-password')
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.auth.resetPassword(dto.token, dto.password);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Patch('me')
  updateProfile(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.auth.updateProfile(user.id, dto);
  }

  @strict
  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user.id, dto.currentPassword, dto.newPassword);
  }
}
