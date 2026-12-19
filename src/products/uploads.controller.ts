import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import multer from 'multer';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles, RolesGuard } from '../auth/roles.guard.js';
import { UserRole } from '../users/user.entity.js';

export const UPLOAD_DIR = resolve(process.env.UPLOAD_DIR ?? 'uploads');

// The extension comes from the checked mime type, never from the client's file name.
const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
};

/** Downloads a blog post can offer. Pages and scripts that a browser could run are deliberately absent. */
const FILE_EXTENSIONS = new Set(
  ('zip rar 7z gz tgz tar pdf txt md csv json xml ino cpp c h hpp py js ts hex bin uf2 elf stl step stp obj 3mf gcode dxf dwg ' +
    'f3d brd sch kicad_pcb kicad_sch kicad_pro gbr drl doc docx xls xlsx ppt pptx odt ods png jpg jpeg webp gif svg')
    .split(' ')
    .map((e) => `.${e}`),
);
export const FILE_DIR = 'files';
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** The visitor's file name made safe to keep on disk and in a URL. */
function safeName(original: string) {
  // multer reads the header as latin1; restore the real UTF-8 name.
  const decoded = Buffer.from(original, 'latin1').toString('utf8');
  const base = decoded.split(/[\\/]/).pop() ?? 'file';
  const clean = base.replace(/[^\p{L}\p{N}._ -]+/gu, '_').replace(/^[. ]+/, '').slice(-120);
  return clean || 'file';
}

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.Admin, UserRole.Superadmin)
@Controller('uploads')
export class UploadsController {
  @Post('image')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: multer.diskStorage({
        destination: (_req, _file, done) => {
          mkdirSync(UPLOAD_DIR, { recursive: true });
          done(null, UPLOAD_DIR);
        },
        filename: (_req, file, done) => done(null, `${randomUUID()}${EXTENSIONS[file.mimetype]}`),
      }),
      limits: { fileSize: 5 * 1024 * 1024, files: 1 },
      fileFilter: (_req, file, done) =>
        done(
          file.mimetype in EXTENSIONS ? null : new BadRequestException('Only JPG, PNG, WebP, GIF or AVIF images'),
          file.mimetype in EXTENSIONS,
        ),
    }),
  )
  image(@UploadedFile() file: { filename: string } | undefined) {
    if (!file) throw new BadRequestException('Choose an image to upload');
    return { url: `/uploads/${file.filename}` };
  }

  /** Any allowed document or archive, kept under its own name so the download is named properly. */
  @Post('file')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: multer.diskStorage({
        destination: (_req, _file, done) => {
          const id = randomUUID();
          const dir = join(UPLOAD_DIR, FILE_DIR, id);
          mkdirSync(dir, { recursive: true });
          done(null, dir);
        },
        filename: (_req, file, done) => done(null, safeName(file.originalname)),
      }),
      limits: { fileSize: MAX_FILE_BYTES, files: 1 },
      fileFilter: (_req, file, done) => {
        const ok = FILE_EXTENSIONS.has(extname(safeName(file.originalname)).toLowerCase());
        done(ok ? null : new BadRequestException('This file type is not allowed. Use a zip, pdf, code, 3D or design file.'), ok);
      },
    }),
  )
  file(@UploadedFile() file: { filename: string; size: number; destination: string } | undefined) {
    if (!file) throw new BadRequestException('Choose a file to upload');
    const id = basename(file.destination); // the per-upload folder made above
    return { url: `/uploads/${FILE_DIR}/${id}/${encodeURIComponent(file.filename)}`, name: file.filename, size: file.size };
  }
}
