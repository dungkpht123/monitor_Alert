import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { CoreModule } from './core.module';
import { AccountsModule } from './accounts/accounts.module';
import { MonitoringModule } from './monitoring/monitoring.module';
import { TelegramController } from './telegram/telegram.controller';
@Module({ imports: [ConfigModule.forRoot({ isGlobal: true }), ScheduleModule.forRoot(), CoreModule, AccountsModule, MonitoringModule], controllers: [TelegramController] })
export class AppModule {}
