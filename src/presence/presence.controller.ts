import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Matches } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { UserRole } from '../users/user.entity.js';
import { PresenceService } from './presence.service.js';

export class PingDto {
  /** A random id the browser keeps, so several tabs count as one visitor. Says nothing about who they are. */
  @Matches(/^[\w-]{8,64}$/)
  id: string;
}

@Controller()
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  // Many phones can share one address here, so this gets more room than the default.
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @HttpCode(204)
  @Post('presence')
  ping(@Body() dto: PingDto) {
    this.presence.ping(dto.id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.Admin, UserRole.Superadmin)
  @Get('admin/presence')
  online() {
    return { online: this.presence.online() };
  }
}
