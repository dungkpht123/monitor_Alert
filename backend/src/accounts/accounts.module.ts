import { Module } from '@nestjs/common';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
@Module({ imports: [MonitoringModule], controllers: [AccountsController], providers: [AccountsService] }) export class AccountsModule {}
