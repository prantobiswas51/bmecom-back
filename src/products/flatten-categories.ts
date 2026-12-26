import { DataSource } from 'typeorm';

/**
 * Categories used to be two levels deep, with one per product. Now they are a flat list and a product can
 * be in several. This carries the old data into product_categories and drops the old columns, and it must
 * run before TypeORM syncs, which would otherwise drop them with the data still inside. Does nothing on a
 * fresh database or once done, so it is safe to run on every start.
 */
export async function flattenCategories(env: NodeJS.ProcessEnv = process.env) {
  const db = new DataSource({
    type: 'postgres',
    host: env.DB_HOST ?? 'localhost',
    port: Number(env.DB_PORT ?? 5432),
    username: env.DB_USER ?? 'postgres',
    password: env.DB_PASSWORD ?? '',
    database: env.DB_NAME ?? 'bmecom',
    ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });
  await db.initialize();
  try {
    const [{ old }] = await db.query<{ old: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = current_schema() AND table_name = 'products' AND column_name = 'primaryCategoryId') AS old`,
    );
    if (!old) return;

    await db.transaction(async (m) => {
      // What the old columns held, kept in case it is ever needed again.
      await m.query(`CREATE TABLE IF NOT EXISTS categories_before_flattening AS
        SELECT 'product' AS kind, id AS "rowId", "primaryCategoryId" AS "oldValue" FROM products WHERE "primaryCategoryId" IS NOT NULL
        UNION ALL SELECT 'category', id, "parentId" FROM categories WHERE "parentId" IS NOT NULL`);
      await m.query(`CREATE TABLE IF NOT EXISTS product_categories (
        "productId" uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        "categoryId" uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
        PRIMARY KEY ("productId", "categoryId"))`);
      // A product in a sub category also goes into its parent, so it still shows wherever it used to.
      await m.query(`INSERT INTO product_categories ("productId", "categoryId")
        SELECT p.id, c.id FROM products p JOIN categories c ON c.id = p."primaryCategoryId"
        UNION SELECT p.id, c."parentId" FROM products p JOIN categories c ON c.id = p."primaryCategoryId" WHERE c."parentId" IS NOT NULL
        ON CONFLICT DO NOTHING`);
      await m.query(`ALTER TABLE products DROP COLUMN "primaryCategoryId"`);
      await m.query(`ALTER TABLE categories DROP COLUMN IF EXISTS "parentId"`);
    });
  } finally {
    await db.destroy();
  }
}
