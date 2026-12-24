import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { LOW_STOCK, STOCK_ITEMS } from '../products/stock.service.js';
import { VIEW_TOTALS } from '../products/views.js';

/** The shop's days start at midnight here, wherever the server runs. */
const ZONE = 'Asia/Dhaka';
const TODAY = `(now() AT TIME ZONE '${ZONE}')::date`;
/** The last 30 days, today included. */
const SINCE = `${TODAY} - 29`;
/** `createdAt` columns have no zone: they hold the database session's local time. */
const day = (column: string) => `((${column} AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE '${ZONE}')::date`;
/** Cancelled and returned orders earned nothing. */
const COUNTED = `status NOT IN ('cancelled', 'returned')`;

/** Read-only numbers for the admin panel's front page. */
@Injectable()
export class DashboardService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async summary() {
    const [[orders], statuses, daily, [products], [stock], [customers], topProducts, recent, mostViewed] = await Promise.all([
      this.ds.query<Record<'total' | 'today' | 'last30' | 'open' | 'openValue' | 'delivered' | 'delivered30' | 'average30', number>[]>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE ${day('"createdAt"')} = ${TODAY})::int AS today,
                COUNT(*) FILTER (WHERE ${day('"createdAt"')} >= ${SINCE})::int AS last30,
                COUNT(*) FILTER (WHERE ${COUNTED} AND status <> 'delivered')::int AS open,
                COALESCE(SUM(total) FILTER (WHERE ${COUNTED} AND status <> 'delivered'), 0)::float AS "openValue",
                COALESCE(SUM(total) FILTER (WHERE status = 'delivered'), 0)::float AS delivered,
                COALESCE(SUM(total) FILTER (WHERE status = 'delivered'
                  AND ("deliveredAt" AT TIME ZONE '${ZONE}')::date >= ${SINCE}), 0)::float AS "delivered30",
                COALESCE(ROUND(AVG(total) FILTER (WHERE ${COUNTED} AND ${day('"createdAt"')} >= ${SINCE})), 0)::float AS average30
           FROM orders`,
      ),
      this.ds.query<{ status: string; count: number }[]>(`SELECT status, COUNT(*)::int AS count FROM orders GROUP BY status`),
      this.ds.query<{ date: string; orders: number; value: number }[]>(
        `SELECT to_char(d, 'YYYY-MM-DD') AS date, COUNT(o.id)::int AS orders, COALESCE(SUM(o.total), 0)::float AS value
           FROM generate_series(${SINCE}, ${TODAY}, interval '1 day') d
           LEFT JOIN orders o ON ${COUNTED} AND ${day('o."createdAt"')} = d::date
          GROUP BY d ORDER BY d`,
      ),
      this.ds.query<Record<'total' | 'live' | 'upcoming' | 'hidden' | 'draft', number>[]>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE visibility = 'live')::int AS live,
                COUNT(*) FILTER (WHERE visibility = 'upcoming')::int AS upcoming,
                COUNT(*) FILTER (WHERE visibility = 'hidden')::int AS hidden,
                COUNT(*) FILTER (WHERE visibility = 'draft')::int AS draft
           FROM products`,
      ),
      // Counted the same way as the Stock page, so the links there show the same number.
      this.ds.query<{ out: number; low: number }[]>(
        `SELECT COUNT(*) FILTER (WHERE stock <= 0)::int AS out,
                COUNT(*) FILTER (WHERE stock > 0 AND stock <= ${LOW_STOCK})::int AS low
           FROM (${STOCK_ITEMS}) s`,
      ),
      this.ds.query<{ total: number; last30: number }[]>(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE ${day('"createdAt"')} >= ${SINCE})::int AS last30
           FROM users WHERE role = 'customer'`,
      ),
      this.ds.query<{ name: string; quantity: number; value: number }[]>(
        `SELECT MAX(i.name) AS name, SUM(i.quantity)::int AS quantity, SUM(i."lineTotal")::float AS value
           FROM order_items i JOIN orders o ON o.id = i."orderId"
          WHERE o.${COUNTED} AND ${day('o."createdAt"')} >= ${SINCE}
          GROUP BY COALESCE(i."productId"::text, i.name)
          ORDER BY quantity DESC, value DESC LIMIT 5`,
      ),
      this.ds.query<{ orderNumber: string; customerName: string; status: string; total: number; createdAt: Date }[]>(
        `SELECT "orderNumber", "customerName", status, total, "createdAt" AT TIME ZONE current_setting('TimeZone') AS "createdAt"
           FROM orders ORDER BY orders."createdAt" DESC LIMIT 5`,
      ),
      this.ds.query<{ id: string; name: string; views: number; views30: number }[]>(
        `SELECT p.id, p.name, v.views, v.views30 FROM (${VIEW_TOTALS}) v JOIN products p ON p.id = v."productId"
          ORDER BY v.views30 DESC, v.views DESC, p.name LIMIT 10`,
      ),
    ]);

    return {
      orders: { ...orders, byStatus: Object.fromEntries(statuses.map((s) => [s.status, s.count])) },
      daily,
      products: { ...products, outOfStock: stock.out, lowStock: stock.low },
      customers,
      topProducts,
      recent,
      mostViewed,
    };
  }
}
