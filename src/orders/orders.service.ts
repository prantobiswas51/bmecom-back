import { MetaService } from '../meta/meta.service.js';
import { randomBytes, randomInt } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import { User } from '../users/user.entity.js';
import { Product, ProductVisibility } from '../products/entities/product.entity.js';
import { sellPrice } from '../products/price.js';
import { takeStock } from '../products/stock.js';
import type { CartItemDto, PlaceOrderDto } from './dto/order.dto.js';
import { OrderItem } from './entities/order-item.entity.js';
import { Order } from './entities/order.entity.js';

/** One flat delivery charge (taka) for every order, wherever it goes. */
export const SHIPPING_FEE = 120;

/** Orders a shopper without an account may place in an hour, counted by address and by mobile number. */
const GUEST_ORDERS_PER_HOUR = 5;

export type PricedLine = {
  productId: string;
  variantId: string | null;
  slug: string;
  name: string;
  variantLabel: string | null;
  sku: string | null;
  image: string | null;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
  /** Units in stock, or null when stock isn't tracked for this item. */
  available: number | null;
};

/** A cart line the shop can no longer sell: removed, hidden, or its variant is gone. */
export type UnavailableLine = { productId: string; variantId: string | null; unavailable: true };

@Injectable()
export class OrdersService {
  constructor(
    private readonly ds: DataSource,
    @InjectRepository(Product) private readonly products: Repository<Product>,
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    private readonly meta: MetaService,
  ) {}

  /** Prices a cart from the database. The browser's idea of prices is never trusted. */
  async quote(items: CartItemDto[]) {
    // The same product and variant twice is one line.
    const merged = new Map<string, CartItemDto>();
    for (const item of items) {
      const key = `${item.productId}:${item.variantId ?? ''}`;
      const seen = merged.get(key);
      merged.set(key, seen ? { ...seen, quantity: Math.min(99, seen.quantity + item.quantity) } : { ...item });
    }

    const rows = await this.products.find({
      where: { id: In([...new Set(items.map((i) => i.productId))]), visibility: ProductVisibility.Live },
      relations: { variants: true, images: true },
    });
    const byId = new Map(rows.map((p) => [p.id, p]));

    const lines: PricedLine[] = [];
    const unavailable: UnavailableLine[] = [];
    for (const item of merged.values()) {
      const line = this.priceLine(byId.get(item.productId), item);
      if (line) lines.push(line);
      else unavailable.push({ productId: item.productId, variantId: item.variantId ?? null, unavailable: true });
    }

    const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    return { lines, unavailable, subtotal };
  }

  /** Prices one product (and variant) from the database at the current retail price. */
  priceLine(p: Product | undefined, item: CartItemDto): PricedLine | null {
    if (!p) return null;
    const grouped = p.variants.length > 0;
    const variant = grouped ? p.variants.find((v) => v.id === item.variantId) : undefined;
    if (grouped ? !variant : item.variantId) return null;

    const unitPrice = Math.round(sellPrice(p, variant).price); // the sale price while one is set
    const shared = p.images.filter((i) => !i.variantId).sort((a, b) => a.sortOrder - b.sortOrder);
    const own = variant ? p.images.filter((i) => i.variantId === variant.id).sort((a, b) => a.sortOrder - b.sortOrder) : [];
    const lead = own[0] ?? shared.find((i) => i.isPrimary) ?? shared[0] ?? p.images[0];

    return {
      productId: p.id,
      variantId: variant?.id ?? null,
      slug: p.slug,
      name: p.name,
      variantLabel: variant ? Object.values(variant.attributes).join(' / ') : null,
      sku: variant?.sku ?? p.sku,
      image: lead?.url ?? null,
      unitPrice,
      quantity: item.quantity,
      lineTotal: unitPrice * item.quantity,
      available: variant ? variant.stock : p.stock,
    };
  }

  private async checkGuestLimit(m: EntityManager, phone: string, ip: string | null) {
    // One guest order at a time, so requests sent together can't all slip under the limit.
    await m.query(`SELECT pg_advisory_xact_lock(hashtext('guest-orders'))`);
    const [{ n }] = await m.query<{ n: number }[]>(
      `SELECT COUNT(*)::int AS n FROM orders
       WHERE "userId" IS NULL AND "createdAt" > now() - interval '1 hour'
         AND (right(phone, 11) = right($1, 11) OR "placedIp" = $2)`,
      [phone, ip],
    );
    if (n >= GUEST_ORDERS_PER_HOUR) {
      throw new ForbiddenException(
        `You have reached the limit of ${GUEST_ORDERS_PER_HOUR} orders an hour. If you want to order more, please create and verify your account.`,
      );
    }
  }

  async place(dto: PlaceOrderDto, userId: string | null = null, ip?: string) {
    const { lines, unavailable, subtotal } = await this.quote(dto.items);
    if (unavailable.length > 0) {
      throw new BadRequestException('Some items in your cart are no longer available. Please review your cart.');
    }

    if (userId && !(await this.ds.getRepository(User).existsBy({ id: userId, emailVerifiedAt: Not(IsNull()) }))) {
      throw new ForbiddenException('Please verify your email before ordering. You can send the link again from My account.');
    }
    // A loopback address is this server itself, not a visitor, so it can't tell shoppers apart.
    const placedIp = ip && !/^(::1|::ffff:127\.|127\.)/.test(ip) ? ip : null;

    const adContext = this.meta.enabled ? { ...dto.tracking, ip } : null;
    const shippingFee = SHIPPING_FEE;
    const accessKey = randomBytes(12).toString('hex');

    const names = new Map(lines.map((l) => [`${l.productId}:${l.variantId ?? ''}`, [l.name, l.variantLabel].filter(Boolean).join(' · ')]));

    // The number is short enough to read out over the phone, so collisions are possible; retry.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        // The order and its stock come out together: if an item has run out, no order is made.
        const order = await this.ds.transaction(async (m) => {
          if (!userId) await this.checkGuestLimit(m, dto.phone, placedIp);
          const saved = await m.save(
            m.create(Order, {
              orderNumber: this.newOrderNumber(),
              accessKey,
              userId,
              customerName: dto.name,
              phone: dto.phone,
              email: dto.email ?? null,
              address: dto.address,
              note: dto.note ?? null,
              subtotal,
              shippingFee,
              total: subtotal + shippingFee,
              stockReserved: true,
              adContext,
              placedIp,
              items: lines.map((l) =>
                m.create(OrderItem, {
                  productId: l.productId,
                  variantId: l.variantId,
                  name: l.name,
                  variantLabel: l.variantLabel,
                  sku: l.sku,
                  image: l.image,
                  unitPrice: l.unitPrice,
                  quantity: l.quantity,
                  lineTotal: l.lineTotal,
                }),
              ),
            }),
          );
          await takeStock(m, lines, saved.orderNumber, names);
          return saved;
        });
        this.meta.purchase(order, adContext);
        return { orderNumber: order.orderNumber, accessKey, total: order.total };
      } catch (e) {
        const duplicate = (e as { code?: string }).code === '23505';
        if (!duplicate) throw e;
      }
    }
    throw new BadRequestException('Could not place the order. Please try again.');
  }

  /** The confirmation page's view of an order; the access key stands in for a login. */
  async get(orderNumber: string, key: string) {
    const order = await this.orders.findOne({ where: { orderNumber }, relations: { items: true } });
    if (!order || order.accessKey !== key) throw new NotFoundException('Order not found');
    const { accessKey: _accessKey, ...rest } = order;
    void _accessKey;
    return rest;
  }

  /** A signed-in customer's own orders, newest first. */
  async mine(userId: string, page = 1) {
    const take = 10;
    const [rows, total] = await this.orders.findAndCount({
      where: { userId },
      relations: { items: true },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * take,
      take,
    });
    return {
      items: rows.map((o) => ({
        orderNumber: o.orderNumber,
        status: o.status,
        total: o.total,
        createdAt: o.createdAt,
        itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
        images: o.items.map((i) => i.image).filter((i): i is string => !!i).slice(0, 4),
      })),
      total,
      page,
      totalPages: Math.max(1, Math.ceil(total / take)),
    };
  }

  async mineOne(userId: string, orderNumber: string) {
    const order = await this.orders.findOne({ where: { orderNumber, userId }, relations: { items: true } });
    if (!order) throw new NotFoundException('Order not found');
    const { accessKey: _accessKey, ...rest } = order;
    void _accessKey;
    return rest;
  }

  private newOrderNumber() {
    const d = new Date();
    const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `BM${stamp}-${randomInt(10000, 100000)}`;
  }
}
