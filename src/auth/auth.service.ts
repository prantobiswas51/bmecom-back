import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes } from 'node:crypto';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { MailService } from '../mail/mail.service.js';
import { appName } from '../mail/app-name.js';
import { actionEmail } from '../mail/templates.js';
import { ADMIN_PANEL_ROLES, type User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import type { LoginDto, SignupDto, UpdateProfileDto } from './dto/auth.dto.js';
import { AuthToken, AuthTokenType } from './entities/auth-token.entity.js';
import { RefreshToken } from './entities/refresh-token.entity.js';
import type { GoogleProfile } from './google.service.js';
import { PasswordService } from './password.service.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** Most emails of one kind (verify, reset) a person can be sent in the window. */
const EMAIL_LIMIT = 3;
const EMAIL_WINDOW_MS = 20 * 60_000;

const EMAIL_TOKEN_TTL: Record<AuthTokenType, number> = {
  [AuthTokenType.VerifyEmail]: 24 * HOUR,
  [AuthTokenType.ResetPassword]: HOUR,
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlMs: number;
  private readonly frontendUrl: string;

  constructor(
    config: ConfigService,
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
    @InjectRepository(RefreshToken) private readonly refreshTokens: Repository<RefreshToken>,
    @InjectRepository(AuthToken) private readonly authTokens: Repository<AuthToken>,
  ) {
    this.accessTtlSeconds = Number(config.get('JWT_ACCESS_TTL_SECONDS', 900));
    this.refreshTtlMs = Number(config.get('REFRESH_TTL_DAYS', 30)) * DAY;
    const appUrl = config.get<string>('APP_URL') || config.get<string>('FRONTEND_URL');
    if (!appUrl && config.get('NODE_ENV') === 'production') {
      this.logger.error('APP_URL is not set: links in verification and reset mails will not work');
    }
    this.frontendUrl = (appUrl || 'http://localhost:3000').replace(/\/$/, '');
  }

  async signup(dto: SignupDto) {
    if (await this.users.findVerifiedByEmail(dto.email)) {
      throw new ConflictException('An account with this email already exists');
    }
    const user = await this.users.create({
      email: dto.email,
      passwordHash: await this.passwords.hash(dto.password),
      name: dto.name,
    });
    void this.sendVerificationEmail(user);
    return this.issueSession(user);
  }

  async login(dto: LoginDto) {
    // Unverified sign-ups can share an address, so try each until the password fits.
    const candidates = await this.users.findAllByEmailWithPassword(dto.email);
    let user: User | undefined;
    for (const candidate of candidates) {
      if (await this.passwords.verify(dto.password, candidate.passwordHash)) {
        user = candidate;
        break;
      }
    }
    if (candidates.length === 0) await this.passwords.verifyDummy(dto.password);
    if (!user) throw new UnauthorizedException('Invalid email or password');
    return this.issueSession(user);
  }

  /**
   * Signs in the person Google vouched for. Their Google-verified address counts as verified here, so the
   * "first to verify owns it" rule applies. Unverified sign-ups with the same address are never taken over:
   * whoever made them knows their password.
   */
  async googleLogin(profile: GoogleProfile) {
    const linked = await this.users.findByGoogleSub(profile.sub);
    if (linked) return this.issueSession(linked);

    const owner = await this.users.findVerifiedByEmail(profile.email);
    if (owner) {
      // An address Google does not run may have changed hands since Google checked it.
      if (!profile.authoritative) {
        throw new ConflictException('An account with this email already exists. Sign in with your password.');
      }
      await this.users.setGoogleSub(owner.id, profile.sub);
      return this.issueSession(owner);
    }

    try {
      const user = await this.users.create({
        email: profile.email,
        // Nobody knows this password; "Forgot password" sets a real one if they ever want it.
        passwordHash: await this.passwords.hash(newToken()),
        name: profile.name,
        googleSub: profile.sub,
        emailVerifiedAt: new Date(),
      });
      return this.issueSession(user);
    } catch (err) {
      // Two sign-ins at once, or someone verified the address in the meantime.
      if ((err as { code?: string }).code === '23505') {
        throw new ConflictException('That did not go through. Please try again.');
      }
      throw err;
    }
  }

  /**
   * Google sign-in for the admin panel. Only an existing staff account gets in: nothing is created, and
   * an address Google does not run cannot be used to claim an account it is not already linked to.
   */
  async googleAdminLogin(profile: GoogleProfile) {
    const linked = await this.users.findByGoogleSub(profile.sub);
    const user = linked ?? (profile.authoritative ? await this.users.findVerifiedByEmail(profile.email) : null);
    if (!user || !ADMIN_PANEL_ROLES.includes(user.role)) {
      throw new ForbiddenException('This Google account does not have admin access.');
    }
    if (!linked) await this.users.setGoogleSub(user.id, profile.sub);
    return this.issueSession(user);
  }

  /** Rotates the refresh token: the presented one is revoked and a new pair is issued. */
  async refresh(refreshToken: string) {
    const row = await this.refreshTokens.findOneBy({ tokenHash: sha256(refreshToken) });
    if (!row) throw new UnauthorizedException('Invalid refresh token');

    if (row.revokedAt) {
      // A rotated token was presented again: assume it leaked and end every session.
      await this.revokeAllSessions(row.userId);
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (row.expiresAt <= new Date()) throw new UnauthorizedException('Invalid refresh token');

    // Atomic, so two concurrent refreshes cannot both succeed.
    const claimed = await this.refreshTokens.update(
      { id: row.id, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (claimed.affected !== 1) throw new UnauthorizedException('Invalid refresh token');

    const user = await this.users.findById(row.userId);
    if (!user) throw new UnauthorizedException('Invalid refresh token');
    return this.issueSession(user);
  }

  async logout(refreshToken: string) {
    await this.refreshTokens.update(
      { tokenHash: sha256(refreshToken), revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
  }

  async verifyEmail(token: string) {
    const userId = await this.consumeToken(token, AuthTokenType.VerifyEmail);
    try {
      await this.users.markEmailVerified(userId);
    } catch (err) {
      // The unique index on verified addresses: someone else verified this email first.
      if ((err as { code?: string }).code === '23505') {
        throw new ConflictException('This email was already verified on another account, so it cannot be used here.');
      }
      throw err;
    }
  }

  async resendVerification(userId: string) {
    const user = await this.users.findById(userId);
    if (user && !user.emailVerifiedAt && !(await this.askedTooOften(user.id, AuthTokenType.VerifyEmail))) {
      await this.sendVerificationEmail(user);
    }
  }

  /** Never reveals whether the email has an account. */
  async forgotPassword(email: string) {
    const [user] = await this.users.findAllByEmail(email); // the verified account if there is one
    if (!user) return;
    // Over the limit: send nothing, and say nothing different, so the answer never hints that the account exists.
    if (await this.askedTooOften(user.id, AuthTokenType.ResetPassword)) return;
    const token = await this.createEmailToken(user.id, AuthTokenType.ResetPassword);
    const link = `${this.frontendUrl}/auth/reset-password?token=${token}`;
    await this.mail
      .send({
        to: user.email,
        subject: `Reset your ${appName()} password`,
        ...actionEmail({
          siteUrl: this.frontendUrl,
          heading: 'Reset your password',
          intro: `We got a request to set a new password for your ${appName()} account. Press the button to choose one.`,
          buttonLabel: 'Choose a new password',
          link,
          note: 'This link works for 1 hour. If you did not ask for this, you can ignore this email and your password stays as it is.',
        }),
      })
      .catch((err: Error) => this.logger.error(`Password reset email failed: ${err.message}`));
  }

  async resetPassword(token: string, password: string) {
    const userId = await this.consumeToken(token, AuthTokenType.ResetPassword);
    await this.users.setPasswordHash(userId, await this.passwords.hash(password));
    await this.revokeAllSessions(userId);
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    await this.users.updateProfile(userId, { name: dto.name ?? null });
    return this.me(userId);
  }

  /** Checks the current password, then signs every other device out and returns a fresh session for this one. */
  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await this.users.findByIdWithPassword(userId);
    if (!user || !(await this.passwords.verify(currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Your current password is not right');
    }
    await this.users.setPasswordHash(userId, await this.passwords.hash(newPassword));
    await this.revokeAllSessions(userId);
    return this.issueSession(user);
  }

  async me(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthorizedException();
    return this.toPublic(user);
  }

  private toPublic(user: User) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      emailVerified: !!user.emailVerifiedAt,
    };
  }

  private async issueSession(user: User) {
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, role: user.role },
      { expiresIn: this.accessTtlSeconds },
    );
    const refreshToken = newToken();
    await this.refreshTokens.save(
      this.refreshTokens.create({
        userId: user.id,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + this.refreshTtlMs),
      }),
    );
    return {
      user: this.toPublic(user),
      accessToken,
      refreshToken,
      expiresIn: this.accessTtlSeconds,
    };
  }

  private revokeAllSessions(userId: string) {
    return this.refreshTokens.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
  }

  /** Creates a single-use token and voids the user's older unused ones of the same type. */
  private async createEmailToken(userId: string, type: AuthTokenType) {
    await this.authTokens.update({ userId, type, usedAt: IsNull() }, { usedAt: new Date() });
    const token = newToken();
    await this.authTokens.save(
      this.authTokens.create({
        userId,
        type,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + EMAIL_TOKEN_TTL[type]),
      }),
    );
    return token;
  }

  /**
   * True once this person has already been emailed a link of this kind {@link EMAIL_LIMIT} times in the
   * last {@link EMAIL_WINDOW_MS}. Each email carries a stored token, so counting tokens counts emails
   * (and it holds across restarts and several server processes).
   */
  private async askedTooOften(userId: string, type: AuthTokenType) {
    const recent = await this.authTokens.countBy({ userId, type, createdAt: MoreThan(new Date(Date.now() - EMAIL_WINDOW_MS)) });
    return recent >= EMAIL_LIMIT;
  }

  /** Marks the token used and returns its user. Fails if unknown, expired or already used. */
  private async consumeToken(token: string, type: AuthTokenType) {
    const now = new Date();
    const row = await this.authTokens.findOneBy({
      tokenHash: sha256(token),
      type,
      usedAt: IsNull(),
      expiresAt: MoreThan(now),
    });
    if (!row) throw new UnauthorizedException('This link is invalid or has expired');

    const claimed = await this.authTokens.update({ id: row.id, usedAt: IsNull() }, { usedAt: now });
    if (claimed.affected !== 1) throw new UnauthorizedException('This link is invalid or has expired');
    return row.userId;
  }

  private async sendVerificationEmail(user: User) {
    try {
      const token = await this.createEmailToken(user.id, AuthTokenType.VerifyEmail);
      const link = `${this.frontendUrl}/auth/verify-email?token=${token}`;
      await this.mail.send({
        to: user.email,
        subject: `Verify your email for ${appName()}`,
        ...actionEmail({
          siteUrl: this.frontendUrl,
          heading: 'Verify your email',
          intro: `Welcome to ${appName()}! Confirm this email address to unlock your account and your orders.`,
          buttonLabel: 'Verify my email',
          link,
          note: 'This link works for 24 hours. If you did not create an account, you can ignore this email.',
        }),
      });
    } catch (err) {
      this.logger.error(`Verification email failed: ${(err as Error).message}`);
    }
  }
}
