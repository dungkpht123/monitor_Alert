import { Controller, Get, Param, Post, Query } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { MonitoringService } from './monitoring.service';

@Controller()
export class MonitoringController {
  constructor(private service: MonitoringService, private db: PrismaService) {}

  @Get('dashboard')
  dashboard(@Query('range') range?: string) {
    return this.service.dashboard(range);
  }

  @Get('instances')
  instances() {
    return this.db.ec2Instance.findMany({
      include: {
        account: true,
        metrics: { take: 1, orderBy: { timestamp: 'desc' } },
      },
      orderBy: { lastSeen: 'desc' },
    }).then((rows) => rows.map((row) => ({
      ...row,
      account: row.account ? { id: row.account.id, name: row.account.name, accountId: row.account.accountId, regions: row.account.regions } : null,
    })));
  }

  @Get('instances/:id/metrics')
  metrics(@Param('id') id: string) {
    return this.service.instanceMetrics(id);
  }

  @Get('alerts')
  alerts() {
    return this.service.alerts();
  }

  @Post('monitoring/poll')
  poll() {
    return this.service.pollAll().then(() => ({ success: true }));
  }
}
