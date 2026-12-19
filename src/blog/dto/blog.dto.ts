import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, Min, ValidateNested } from 'class-validator';
import { BlogStatus } from '../blog-post.entity.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class BlogDownloadDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  /** Only files uploaded through the admin panel can be offered. */
  @Matches(/^\/uploads\/files\/[0-9a-f-]{36}\/[^/\\]+$/)
  @MaxLength(500)
  url: string;

  @IsInt()
  @Min(0)
  size: number;
}

export class PageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
}

export class ListBlogPublicDto extends PageQueryDto {
  /** Words to look for in a post's title, summary or text. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class ListBlogAdminDto extends PageQueryDto {
  @IsOptional()
  @IsEnum(BlogStatus)
  status?: BlogStatus;

  @IsOptional()
  @IsString()
  q?: string;
}

export class CreateBlogDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  /** Leave empty to build it from the title. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  slug?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  excerpt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300_000)
  content?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  coverImage?: string;

  @IsOptional()
  @IsEnum(BlogStatus)
  status?: BlogStatus;

  /** The whole list of files; sending it replaces the old one. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => BlogDownloadDto)
  downloads?: BlogDownloadDto[];
}

export class UpdateBlogDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  slug?: string;

  /** An empty string clears it. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  excerpt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300_000)
  content?: string;

  /** An empty string clears it. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  coverImage?: string;

  @IsOptional()
  @IsEnum(BlogStatus)
  status?: BlogStatus;

  /** The whole list of files; sending it replaces the old one. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => BlogDownloadDto)
  downloads?: BlogDownloadDto[];
}
