import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { IsIn, IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { Product, ProductVisibility } from './entities/product.entity.js';
import { sellPrice } from './price.js';
import { LOW_STOCK } from './stock.service.js';
import { VIEW_DAY } from './views.js';

/** What the storefront shows: live products, and upcoming ones that can't be ordered yet. */
const SHOWN = [ProductVisibility.Live, ProductVisibility.Upcoming];

export const CATALOG_SORTS =['newest', 'price-asc', 'price-desc', 'name'] as const;

const SLUG_LIST = /^[\p{L}\p{N}-]+(,[\p{L}\p{N}-]+)*$/u;
const slugs = (list: string) => [...new Set(list.split(',').filter(Boolean))].slice(0, 30);

export class CatalogQueryDto {
  @IsOptional()
  @IsString()
  q?: string;

  /** Category slug, or several separated by commas; matches a product in any of them or in their sub categories. */
  @IsOptional()
  @Matches(SLUG_LIST)
  category?: string;

  /** Brand slug, or several separated by commas. */
  @IsOptional()
  @Matches(SLUG_LIST)
  brand?: string;

  /** Only products whose lowest price is at most this. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxPrice?: number;

  /** "1" leaves out products with nothing left to sell. */
  @IsOptional()
  @IsIn(['1'])
  hideStockOut?: '1';

  @IsOptional()
  @IsIn(CATALOG_SORTS)
  sort?: (typeof CATALOG_SORTS)[number];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;
}

/** Untracked stock (null) can always be ordered. */
const sellable = (stock: number | null) => stock === null || stock > 0;
/** The exact count is only shown when it is low enough to nudge a shopper; otherwise it stays private. */
const fewLeft = (stock: number | null) => (stock !== null && stock > 0 && stock <= LOW_STOCK ? stock : null);
/** A grouped product is in stock while any variant is. */
const inStock = (p: Product) => (p.variants.length ? p.variants.some((v) => sellable(v.stock)) : sellable(p.stock));

/** The cheapest option (with its crossed-out price when on sale) and the dearest price, as shoppers pay them. */
function priceRange(p: Product) {
  const options = p.variants.length ? p.variants.map((v) => sellPrice(p, v)) : [sellPrice(p)];
  const low = options.reduce((a, b) => (b.price < a.price ? b : a));
  return { low, high: Math.max(...options.map((o) => o.price)) };
}

// Cheapest price a shopper can pay: the lowest variant price, with variants that have none
// falling back to the product's own, and a sale price counting when it is lower (LEAST skips NULLs).
const MIN_PRICE = `COALESCE(
  (SELECT MIN(LEAST(
      COALESCE(v."retailerPrice", p."retailerPrice"),
      COALESCE(v."salePrice", CASE WHEN v."retailerPrice" IS NULL THEN p."salePrice" END)))
     FROM product_variants v WHERE v."productId" = p.id),
  LEAST(p."retailerPrice", p."salePrice"))`;

// The same rule as `inStock` below, in SQL. Upcoming products are not "sold out", so they stay.
const NOT_STOCK_OUT = `(p.visibility = 'upcoming' OR CASE
  WHEN EXISTS (SELECT 1 FROM product_variants v WHERE v."productId" = p.id)
  THEN EXISTS (SELECT 1 FROM product_variants v WHERE v."productId" = p.id AND (v.stock IS NULL OR v.stock > 0))
  ELSE p.stock IS NULL OR p.stock > 0
END)`;

/** Read-only, public view of the catalog. Only live products ever leave this service. */
@Injectable()
export class CatalogService {
  constructor(
    private readonly ds: DataSource,
    @InjectRepository(Product) private readonly products: Repository<Product>,
  ) {}

  async list(query: CatalogQueryDto) {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 12, 48);

    const qb = this.products
      .createQueryBuilder('p')
      .where('p.visibility IN (:...shown)', { shown: SHOWN });
    if (query.category) {
      qb.andWhere(
        `p."primaryCategoryId" IN (SELECT id FROM categories WHERE slug IN (:...categories) OR "parentId" IN (SELECT id FROM categories WHERE slug IN (:...categories)))`,
        { categories: slugs(query.category) },
      );
    }
    if (query.brand) {
      qb.andWhere('p."brandId" IN (SELECT id FROM brands WHERE slug IN (:...brands))', { brands: slugs(query.brand) });
    }
    if (query.maxPrice) qb.andWhere(`${MIN_PRICE} <= :maxPrice`, { maxPrice: query.maxPrice });
    if (query.hideStockOut) qb.andWhere(NOT_STOCK_OUT);
    const term = query.q?.trim();
    if (term) {
      qb.andWhere(
        '(p.name ILIKE :term OR p.sku ILIKE :term OR p.barcode ILIKE :term OR p."shortDescription" ILIKE :term)',
        { term: `%${term.replace(/[\\%_]/g, '\\$&')}%` },
      );
    }

    const total = await qb.getCount();

    // Ordering by the computed price breaks TypeORM's paginated entity query, so page over raw ids first.
    const sorted = qb.clone().select('p.id', 'id').addSelect(MIN_PRICE, 'min_price');
    switch (query.sort) {
      case 'price-asc':
        sorted.orderBy('min_price', 'ASC');
        break;
      case 'price-desc':
        sorted.orderBy('min_price', 'DESC');
        break;
      case 'name':
        sorted.orderBy('p.name', 'ASC');
        break;
      default:
        sorted.orderBy('p."createdAt"', 'DESC');
    }
    const ids = (
      await sorted.addOrderBy('p.id', 'ASC').offset((page - 1) * limit).limit(limit).getRawMany<{ id: string }>()
    ).map((r) => r.id);

    const rows = ids.length
      ? await this.products.find({
          where: { id: In(ids) },
          relations: { brand: true, primaryCategory: true, images: true, variants: true },
        })
      : [];
    const byId = new Map(rows.map((p) => [p.id, p]));
    const items = ids.map((id) => this.toCard(byId.get(id)!));

    return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }

  /** One live product with everything the product page needs. Cost and wholesale prices stay private. */
  async detail(slug: string) {
    const p = await this.products.findOne({
      where: { slug, visibility: In(SHOWN) },
      relations: { brand: true, primaryCategory: true, variants: true, images: true },
    });
    if (!p) throw new NotFoundException('Product not found');

    const variants = [...p.variants]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((v) => ({
        id: v.id,
        slug: v.slug,
        sku: v.sku ?? p.sku,
        attributes: v.attributes,
        price: sellPrice(p, v).price,
        compareAt: sellPrice(p, v).was,
        inStock: sellable(v.stock),
        left: fewLeft(v.stock),
      }));
    const { low, high } = priceRange(p);
    const ref = (c: { name: string; slug: string }) => ({ name: c.name, slug: c.slug });

    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      shortDescription: p.shortDescription,
      description: p.description,
      sku: p.sku,
      weight: p.weight,
      upcoming: p.visibility === ProductVisibility.Upcoming,
      inStock: inStock(p),
      left: p.variants.length ? null : fewLeft(p.stock),
      brand: p.brand ? ref(p.brand) : null,
      category: p.primaryCategory ? ref(p.primaryCategory) : null,
      axes: p.axisDefinitions,
      variants,
      images: [...p.images]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((i) => ({ id: i.id, url: i.url, altText: i.altText, variantId: i.variantId })),
      priceFrom: low.price,
      priceTo: high,
      compareAt: p.variants.length ? null : low.was, // variants carry their own
      seoTitle: p.seoTitle,
      metaDescription: p.metaDescription,
      metaKeywords: p.metaKeywords,
    };
  }

  /** One more view of a product the shop shows; anything else is ignored. */
  async countView(slug: string) {
    await this.ds.query(
      `INSERT INTO product_views ("productId", day, views)
       SELECT id, ${VIEW_DAY}, 1 FROM products WHERE slug = $1 AND visibility IN ('live', 'upcoming')
       ON CONFLICT ("productId", day) DO UPDATE SET views = product_views.views + 1`,
      [slug],
    );
  }

  /** Top-level categories for the storefront menu, whether or not they have products yet. */
  navCategories() {
    return this.ds.query<{ name: string; slug: string }[]>(
      `SELECT name, slug FROM categories WHERE "parentId" IS NULL ORDER BY name LIMIT 12`,
    );
  }

  /** Categories and brands that have at least one live product, for the shop's filter lists. */
  async filters() {
    const live = `p.visibility IN ('live', 'upcoming')`;
    const [categories, brands, [{ top }]] = await Promise.all([
      // A category counts the products in its sub categories too, matching the shop's category filter.
      this.ds.query<{ name: string; slug: string; parentSlug: string | null; count: number }[]>(
        `SELECT c.name, c.slug, parent.slug AS "parentSlug", COUNT(DISTINCT p.id)::int AS count
           FROM categories c
           LEFT JOIN categories parent ON parent.id = c."parentId"
           JOIN products p ON ${live} AND (
                p."primaryCategoryId" = c.id
                OR p."primaryCategoryId" IN (SELECT id FROM categories WHERE "parentId" = c.id))
          GROUP BY c.id, parent.slug ORDER BY c.name`,
      ),
      this.ds.query<{ name: string; slug: string; count: number }[]>(
        `SELECT b.name, b.slug, COUNT(p.id)::int AS count
           FROM brands b JOIN products p ON ${live} AND p."brandId" = b.id
          GROUP BY b.id ORDER BY b.name`,
      ),
      // The dearest "from" price, for the price slider's upper end.
      this.ds.query<{ top: string | null }[]>(`SELECT MAX(${MIN_PRICE}) AS top FROM products p WHERE ${live}`),
    ]);
    return { categories, brands, maxPrice: Math.ceil(Number(top ?? 0)) };
  }

  private toCard(p: Product) {
    const shared = p.images.filter((i) => !i.variantId).sort((a, b) => a.sortOrder - b.sortOrder);
    const lead = shared.find((i) => i.isPrimary) ?? shared[0] ?? p.images[0];
    const { low, high } = priceRange(p);
    return {
      id: p.id,
      slug: p.slug,
      name: p.name,
      shortDescription: p.shortDescription,
      image: lead?.url ?? null,
      imageAlt: lead?.altText ?? null,
      brand: p.brand ? { name: p.brand.name, slug: p.brand.slug } : null,
      category: p.primaryCategory ? { name: p.primaryCategory.name, slug: p.primaryCategory.slug } : null,
      grouped: p.variants.length > 0,
      upcoming: p.visibility === ProductVisibility.Upcoming,
      inStock: inStock(p),
      priceFrom: low.price,
      priceTo: high,
      /** The normal price of the cheapest option when that one is on sale, otherwise null. */
      compareAt: low.was,
    };
  }
}
