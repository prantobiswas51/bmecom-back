import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ILike, IsNull, Not, Repository } from 'typeorm';
import type { AuthUser } from '../auth/auth-user.js';
import { PasswordService } from '../auth/password.service.js';
import type { CreateUserDto, ListUsersDto, UpdateUserDto } from './dto/user.dto.js';
import { ADMIN_PANEL_ROLES, User, UserRole } from './user.entity.js';

const view = (u: User) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  emailVerified: u.emailVerifiedAt !== null,
  createdAt: u.createdAt,
});

/**
 * Only a superadmin may manage staff accounts or hand out a staff role. Without this an admin could
 * demote the owner, or change their email and take the account over with "Forgot password".
 */
function assertMayManage(me: AuthUser, ...roles: (UserRole | undefined)[]) {
  if (me.role !== UserRole.Superadmin && roles.some((r) => r && ADMIN_PANEL_ROLES.includes(r))) {
    throw new ForbiddenException('Only a superadmin can manage admin accounts');
  }
}

/** Admin-side management of accounts. Passwords are never read or written here. */
@Injectable()
export class UsersAdminService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly passwords: PasswordService,
  ) {}

  async list(query: ListUsersDto) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const term = query.q?.trim();
    const like = term ? `%${term.replace(/[\\%_]/g, '\\$&')}%` : null;

    const [rows, total] = await this.users.findAndCount({
      where: like
        ? [
            { email: ILike(like), ...(query.role && { role: query.role }) },
            { name: ILike(like), ...(query.role && { role: query.role }) },
          ]
        : query.role
          ? { role: query.role }
          : {},
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return { items: rows.map(view), total, page, limit };
  }

  async get(id: string) {
    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException('User not found');
    return view(user);
  }

  async create(dto: CreateUserDto, me: AuthUser) {
    assertMayManage(me, dto.role);
    await this.assertEmailFree(dto.email);
    // A random password nobody knows: the person sets theirs with "Forgot password".
    const passwordHash = await this.passwords.hash(randomBytes(24).toString('hex'));
    const user = await this.users.save(
      this.users.create({
        email: dto.email,
        passwordHash,
        name: dto.name ?? null,
        role: dto.role ?? UserRole.Customer,
        emailVerifiedAt: dto.emailVerified ? new Date() : null,
      }),
    );
    return view(user);
  }

  async update(id: string, dto: UpdateUserDto, me: AuthUser) {
    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException('User not found');

    if (dto.role !== undefined && dto.role !== user.role && id === me.id) {
      throw new BadRequestException('You cannot change your own role');
    }
    // Editing your own details stays open to every admin.
    if (id !== me.id) assertMayManage(me, user.role, dto.role);
    if (dto.email !== undefined && dto.email !== user.email) {
      await this.assertEmailFree(dto.email, id);
      user.email = dto.email;
    }
    if (dto.name !== undefined) user.name = dto.name ?? null;
    if (dto.role !== undefined) user.role = dto.role;
    if (dto.emailVerified !== undefined && dto.emailVerified !== (user.emailVerifiedAt !== null)) {
      if (dto.emailVerified && (await this.users.existsBy({ email: user.email, emailVerifiedAt: Not(IsNull()), id: Not(id) }))) {
        throw new ConflictException('Another account already verified this email');
      }
      user.emailVerifiedAt = dto.emailVerified ? new Date() : null;
    }
    return view(await this.users.save(user));
  }

  async remove(id: string, me: AuthUser) {
    if (id === me.id) throw new BadRequestException('You cannot delete your own account');
    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException('User not found');
    assertMayManage(me, user.role);
    // Sessions and tokens go with the account; their past orders stay, just unlinked.
    const result = await this.users.delete({ id });
    if (!result.affected) throw new NotFoundException('User not found');
  }

  private async assertEmailFree(email: string, selfId?: string) {
    const taken = await this.users.existsBy({ email, ...(selfId && { id: Not(selfId) }) });
    if (taken) throw new ConflictException(`"${email}" already has an account`);
  }
}
