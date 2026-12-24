/** The shop's days start at midnight here, wherever the server runs. */
export const VIEW_DAY = `(now() AT TIME ZONE 'Asia/Dhaka')::date`;

/** Per product: views ever, and over the last 30 days (today included). */
export const VIEW_TOTALS = `
  SELECT "productId", SUM(views)::int AS views,
         COALESCE(SUM(views) FILTER (WHERE day >= ${VIEW_DAY} - 29), 0)::int AS views30
    FROM product_views GROUP BY "productId"`;
