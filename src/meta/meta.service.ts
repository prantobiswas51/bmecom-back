import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SettingsService } from '../settings/settings.service.js';
import type { Order } from '../orders/entities/order.entity.js';

const GRAPH = 'https://graph.facebook.com/v26.0';

/** What the shopper's browser told us at checkout, kept so later events can be matched to the same ad click. */
export type AdContext = { ip?: string; userAgent?: string; fbp?: string; fbc?: string; url?: string };

/** Meta wants personal details trimmed, lowercased and SHA-256 hashed. */
const hash = (value: string | null | undefined) => {
  const clean = value?.trim().toLowerCase();
  return clean ? [createHash('sha256').update(clean).digest('hex')] : undefined;
};

/** 01712345678 or +8801712345678 as 8801712345678. */
const withCountry = (phone: string) => `88${phone.replace(/\D/g, '').replace(/^88/, '')}`;

/**
 * Meta Conversions API: tells Meta about orders from the server, which ad blockers cannot stop.
 * Off until META_PIXEL_ID and META_CAPI_TOKEN are set. Sending never delays or fails an order.
 */
@Injectable()
export class MetaService {
  private readonly logger = new Logger(MetaService.name);
  private readonly pixelId: string;
  private readonly token: string;
  private readonly testCode: string;

  constructor(
    config: ConfigService,
    private readonly settings: SettingsService,
  ) {
    this.pixelId = config.get<string>('META_PIXEL_ID', '').trim();
    this.token = config.get<string>('META_CAPI_TOKEN', '').trim();
    this.testCode = config.get<string>('META_TEST_EVENT_CODE', '').trim();
  }

  get enabled() {
    return !!this.pixelId && !!this.token;
  }

  /**
   * The browser's Pixel must send Purchase with the same event id, `purchase_<order number>`,
   * so that Meta counts the two as one.
   */
  purchase(order: Order, context: AdContext | null) {
    this.send(order, context, 'Purchase', `purchase_${order.orderNumber}`, 'website');
  }

  /** What became of a cash-on-delivery order. These are our own event names. */
  outcome(order: Order, context: AdContext | null, event: 'OrderDelivered' | 'OrderCancelled' | 'OrderReturned') {
    this.send(order, context, event, `${event}_${order.orderNumber}`, 'system_generated');
  }

  private send(order: Order, context: AdContext | null, name: string, eventId: string, source: 'website' | 'system_generated') {
    if (!this.enabled) return;
    void this.post(order, context ?? {}, name, eventId, source).catch((e: unknown) => {
      this.logger.warn(`${name} for ${order.orderNumber} was not accepted: ${e instanceof Error ? e.message : String(e)}`);
    });
  }

  private async post(order: Order, context: AdContext, name: string, eventId: string, source: string) {
    const { currency } = await this.settings.get();
    const [first, ...rest] = order.customerName.trim().split(/\s+/);
    const event = {
      event_name: name,
      event_time: Math.floor(Date.now() / 1000),
      event_id: eventId,
      action_source: source,
      event_source_url: context.url,
      user_data: {
        ph: hash(withCountry(order.phone)),
        em: hash(order.email),
        fn: hash(first),
        ln: hash(rest.join(' ')),
        country: hash('bd'),
        external_id: hash(order.userId),
        client_ip_address: context.ip,
        client_user_agent: context.userAgent,
        fbp: context.fbp,
        fbc: context.fbc,
      },
      custom_data: {
        currency: currency.code,
        value: order.total,
        order_id: order.orderNumber,
        content_type: 'product',
        content_ids: order.items.map((i) => i.productId ?? i.id),
        contents: order.items.map((i) => ({ id: i.productId ?? i.id, quantity: i.quantity, item_price: i.unitPrice })),
      },
    };
    const res = await fetch(`${GRAPH}/${encodeURIComponent(this.pixelId)}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The token goes in the body, never in the address, so it cannot end up in a log.
      body: JSON.stringify({ data: [event], access_token: this.token, ...(this.testCode && { test_event_code: this.testCode }) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    }
  }
}
