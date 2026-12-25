import { Module } from '@nestjs/common';
import { SettingsModule } from '../settings/settings.module.js';
import { MetaService } from './meta.service.js';

@Module({
  imports: [SettingsModule],
  providers: [MetaService],
  exports: [MetaService],
})
export class MetaModule {}
