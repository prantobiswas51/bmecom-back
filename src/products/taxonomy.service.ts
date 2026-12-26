import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, ILike, Not, type ObjectLiteral, type Repository } from 'typeorm';
import { Brand } from './entities/brand.entity.js';
import { Category } from './entities/category.entity.js';
import { slugify } from './slugify.js';

/** Brands and categories: a unique name plus a stable slug (kept when renamed so links keep working). */
@Injectable()
export class TaxonomyService {
  constructor(private readonly ds: DataSource) {}

  private get brands() {
    return this.ds.getRepository(Brand);
  }
  private get categories() {
    return this.ds.getRepository(Category);
  }

  // ---- brands --------------------------------------------------------

  listBrands() {
    return this.ds.query<{ id: string; name: string; slug: string; productCount: number }[]>(
      `SELECT b.id, b.name, b.slug, COUNT(p.id)::int AS "productCount"
         FROM brands b LEFT JOIN products p ON p."brandId" = b.id
        GROUP BY b.id ORDER BY b.name`,
    );
  }

  async createBrand(name: string) {
    name = name.trim();
    await this.assertNameFree(this.brands, name);
    return this.brands.save(this.brands.create({ name, slug: await this.uniqueSlug(this.brands, name) }));
  }

  async renameBrand(id: string, name: string) {
    const brand = await this.brands.findOneBy({ id });
    if (!brand) throw new NotFoundException('Brand not found');
    name = name.trim();
    await this.assertNameFree(this.brands, name, id);
    brand.name = name;
    return this.brands.save(brand);
  }

  async removeBrand(id: string) {
    const result = await this.brands.delete({ id }); // products keep existing, just without a brand
    if (!result.affected) throw new NotFoundException('Brand not found');
  }

  // ---- categories ----------------------------------------------------

  listCategories() {
    return this.ds.query<{ id: string; name: string; slug: string; productCount: number }[]>(
      `SELECT c.id, c.name, c.slug, COUNT(pc."productId")::int AS "productCount"
         FROM categories c LEFT JOIN product_categories pc ON pc."categoryId" = c.id
        GROUP BY c.id ORDER BY c.name`,
    );
  }

  async createCategory(name: string) {
    name = name.trim();
    await this.assertNameFree(this.categories, name);
    return this.categories.save(this.categories.create({ name, slug: await this.uniqueSlug(this.categories, name) }));
  }

  async renameCategory(id: string, name: string) {
    const category = await this.categories.findOneBy({ id });
    if (!category) throw new NotFoundException('Category not found');
    name = name.trim();
    await this.assertNameFree(this.categories, name, id);
    category.name = name;
    return this.categories.save(category);
  }

  async removeCategory(id: string) {
    const result = await this.categories.delete({ id }); // products keep existing, just without it
    if (!result.affected) throw new NotFoundException('Category not found');
  }

  // ---- shared --------------------------------------------------------

  private async uniqueSlug(repo: Repository<ObjectLiteral>, name: string) {
    const base = slugify(name);
    let slug = base;
    for (let n = 1; await repo.existsBy({ slug }); n++) slug = `${base}-${n}`;
    return slug;
  }

  private async assertNameFree(repo: Repository<ObjectLiteral>, name: string, selfId?: string) {
    const taken = await repo.existsBy({
      name: ILike(name.replace(/[\\%_]/g, '\\$&')),
      ...(selfId && { id: Not(selfId) }),
    });
    if (taken) throw new ConflictException(`"${name}" already exists`);
  }
}
