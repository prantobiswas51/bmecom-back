import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

/** Which app the visitor comes back to; each has its own redirect URI registered with Google. */
export type GoogleApp = 'store' | 'admin';

export interface GoogleProfile {
  /** Google's permanent id for the person; their address can change, this cannot. */
  sub: string;
  email: string;
  name: string | null;
  /** Google runs this mailbox (Gmail or a Workspace domain), so it speaks for who owns it today. */
  authoritative: boolean;
}

interface IdTokenClaims {
  iss?: string;
  aud?: string;
  exp?: number;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  hd?: string;
}

/** "Sign in with Google" (OAuth authorization code flow). Off until both GOOGLE_CLIENT_* values are set. */
@Injectable()
export class GoogleService {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirectUris: Record<GoogleApp, string>;

  constructor(config: ConfigService) {
    this.clientId = config.get<string>('GOOGLE_CLIENT_ID', '').trim();
    this.clientSecret = config.get<string>('GOOGLE_CLIENT_SECRET', '').trim();
    const site = config.get<string>('APP_URL') || config.get<string>('FRONTEND_URL') || 'http://localhost:3000';
    const base = site.replace(/\/$/, '');
    this.redirectUris = { store: `${base}/auth/google/callback`, admin: `${base}/admin/auth/google` };
  }

  get enabled() {
    return !!this.clientId && !!this.clientSecret;
  }

  /** Where to send the visitor. `state` comes back untouched, so the storefront can check it started this. */
  authorizationUrl(state: string, app: GoogleApp = 'store') {
    this.assertEnabled();
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUris[app],
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    return `${AUTH_URL}?${params}`;
  }

  /** Trades the one-time code for the person's identity. */
  async profileFromCode(code: string, app: GoogleApp = 'store'): Promise<GoogleProfile> {
    this.assertEnabled();
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUris[app],
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => null)) as { id_token?: string } | null;
    if (!res.ok || !body?.id_token) throw new UnauthorizedException('Google sign-in failed. Please try again.');

    // The token came straight from Google over TLS in exchange for our secret, so its signature
    // needs no second check (OpenID Connect Core 3.1.3.7); who it is for and how old it is still do.
    const claims = JSON.parse(Buffer.from(body.id_token.split('.')[1] ?? '', 'base64url').toString() || '{}') as IdTokenClaims;
    if (!ISSUERS.has(claims.iss ?? '') || claims.aud !== this.clientId || !claims.exp || claims.exp * 1000 < Date.now() || !claims.sub) {
      throw new UnauthorizedException('Google sign-in failed. Please try again.');
    }
    if (!claims.email || claims.email_verified !== true) {
      throw new UnauthorizedException('Your Google account has no verified email address.');
    }
    const email = claims.email.trim().toLowerCase();
    return {
      sub: claims.sub,
      email,
      name: claims.name?.slice(0, 100) || null,
      authoritative: email.endsWith('@gmail.com') || !!claims.hd,
    };
  }

  private assertEnabled() {
    if (!this.enabled) throw new NotFoundException('Google sign-in is not set up');
  }
}
