import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma.service';
import { AwsService } from '../aws/aws.service';
import { TelegramService } from '../telegram/telegram.service';
@Injectable()
export class MonitoringService implements OnModuleInit {
  private readonly logger = new Logger(MonitoringService.name);
  private queue: Promise<void> = Promise.resolve();
  private lastErrors: string[] = [];
  constructor(private db: PrismaService, private aws: AwsService, private telegram: TelegramService) {}
  async onModuleInit() { this.pollAll().catch((e) => this.logger.error(e.message)); }
  @Cron('0 * * * * *')
  async scheduledPoll() { await this.pollAll(); }
  async pollAll() {
    const run = this.queue.then(() => this.runPoll());
    this.queue = run.catch(() => undefined);
    await run;
  }
  private async runPoll() {
    const errors: string[] = [];
    try {
      const accounts = await this.db.awsAccount.findMany({ where: { enabled: true } });
      for (const account of accounts) for (const region of account.regions.split(',').map(x => x.trim()).filter(Boolean)) {
        try {
          const instances = await this.aws.listInstances(account, region);
          for (const item of instances) {
            const instance = await this.db.ec2Instance.upsert({
              where: { accountId_awsInstanceId_region: { accountId: account.id, awsInstanceId: item.awsInstanceId, region } },
              create: { awsInstanceId: item.awsInstanceId, name: item.name, state: item.state, instanceType: item.instanceType, privateIp: item.privateIp, publicIp: item.publicIp, accountId: account.id, region },
              update: { name: item.name, state: item.state, instanceType: item.instanceType, privateIp: item.privateIp, publicIp: item.publicIp, lastSeen: new Date() },
            });
            if (item.state === 'running') {
              try {
                const end = new Date(), start = new Date(end.getTime() - 5 * 60 * 1000);
                const m = await this.aws.metrics(account, region, item.awsInstanceId, start, end);
                await this.db.metric.create({ data: { ...m, timestamp: end, instanceId: instance.id } });
                await this.evaluate(account, instance, m);
              } catch (e: any) {
                const message = `Account ${account.name}/${region}: ${e.message}`;
                errors.push(message);
                this.logger.error(message);
              }
            } else if (item.state !== 'stopped') {
              await this.raise(account.id, instance.id, 'INSTANCE_STATE', 'WARNING', `EC2 ${item.awsInstanceId} state is ${item.state}`, null, null);
            } else {
              await this.resolve(account.id, instance.id, 'INSTANCE_STATE');
            }
          }
        } catch (e: any) {
          const message = `Account ${account.name}/${region}: ${e.message}`;
          errors.push(message);
          this.logger.error(message);
        }
      }
    } catch (e: any) {
      errors.push(e.message);
      this.logger.error(e.message);
    }
    this.lastErrors = [...new Set(errors)];
  }
  private async evaluate(account: any, instance: any, m: any) {
    const cpuLimit = account.cpuThreshold, netLimit = account.networkThresholdMbps;
    if (m.cpu != null && m.cpu >= cpuLimit) await this.raise(account.id, instance.id, 'CPU_HIGH', 'CRITICAL', `CPU ${m.cpu.toFixed(1)}% >= ${cpuLimit}%`, m.cpu, cpuLimit);
    else await this.resolve(account.id, instance.id, 'CPU_HIGH');
    const net = Math.max(m.networkInMbps || 0, m.networkOutMbps || 0);
    if (net >= netLimit) await this.raise(account.id, instance.id, 'NETWORK_HIGH', 'WARNING', `Traffic peak ${net.toFixed(2)} Mbps >= ${netLimit} Mbps`, net, netLimit);
    else await this.resolve(account.id, instance.id, 'NETWORK_HIGH');
  }
  private async raise(accountId: string, instanceId: string, type: string, severity: string, message: string, value: number | null, threshold: number | null) {
    const existing = await this.db.alert.findFirst({ where: { accountId, instanceId, type, status: 'ACTIVE' } });
    if (existing) return;
    const alert = await this.db.alert.create({ data: { accountId, instanceId, type, severity, message, value, threshold } });
    const [account, instance] = await Promise.all([this.db.awsAccount.findUnique({ where: { id: accountId } }), this.db.ec2Instance.findUnique({ where: { id: instanceId } })]);
    await this.telegram.send(`🚨 <b>AWS ${severity}</b>\nAccount: ${account?.name}\nRegion: ${instance?.region}\nInstance: ${instance?.awsInstanceId}\n${message}\nTime: ${new Date().toISOString()}`).catch(e => this.logger.warn(e.message));
    return alert;
  }
  private async resolve(accountId: string, instanceId: string, type: string) {
    const alert = await this.db.alert.findFirst({ where: { accountId, instanceId, type, status: 'ACTIVE' } });
    if (!alert) return;
    await this.db.alert.update({ where: { id: alert.id }, data: { status: 'RESOLVED', resolvedAt: new Date() } });
    const account = await this.db.awsAccount.findUnique({ where: { id: accountId } });
    const instance = await this.db.ec2Instance.findUnique({ where: { id: instanceId } });
    await this.telegram.send(`✅ <b>AWS RECOVERED</b>\nAccount: ${account?.name}\nInstance: ${instance?.awsInstanceId}\nIssue: ${type}\nTime: ${new Date().toISOString()}`).catch(e => this.logger.warn(e.message));
  }
  async dashboard(range = '24H') {
    const hours = ({ '1H': 1, '6H': 6, '24H': 24, '7D': 168, '30D': 720 } as Record<string, number>)[range] || 24;
    const since = new Date(Date.now() - hours * 3600 * 1000);
    const [accountRows, instanceRows, activeAlerts, recentAlerts, metrics] = await Promise.all([
      this.db.awsAccount.findMany({
        include: {
          instances: { include: { metrics: { take: 1, orderBy: { timestamp: 'desc' } } } },
          alerts: { where: { status: 'ACTIVE' } },
        },
        orderBy: { name: 'asc' },
      }),
      this.db.ec2Instance.findMany({ include: { account: true, metrics: { take: 1, orderBy: { timestamp: 'desc' } } } }),
      this.db.alert.count({ where: { status: 'ACTIVE' } }),
      this.db.alert.findMany({ take: 10, orderBy: { createdAt: 'desc' }, include: { account: true, instance: true } }),
      this.db.metric.findMany({
        where: { timestamp: { gte: since } },
        orderBy: { timestamp: 'asc' },
        include: { instance: { include: { account: true } } },
      }),
    ]);

    const running = instanceRows.filter((x) => x.state === 'running').length;
    const stopped = instanceRows.filter((x) => x.state === 'stopped').length;
    const regions = new Set(instanceRows.map((x) => x.region).concat(accountRows.flatMap((a) => a.regions.split(',').map((x) => x.trim()).filter(Boolean))));
    const latestCpu = instanceRows.map((x) => x.metrics[0]?.cpu).filter((x): x is number => x != null);
    const avgCpu = latestCpu.length ? latestCpu.reduce((s, x) => s + x, 0) / latestCpu.length : null;

    const accountsSummary = accountRows.map((account) => {
      const latest = account.instances.map((x) => x.metrics[0]).filter(Boolean);
      const cpuValues = latest.map((x) => x.cpu).filter((x): x is number => x != null);
      const trafficIn = latest.reduce((s, x) => s + (x.networkInMbps || 0), 0);
      const trafficOut = latest.reduce((s, x) => s + (x.networkOutMbps || 0), 0);
      return {
        id: account.id,
        name: account.name,
        regions: account.regions,
        instances: account.instances.length,
        running: account.instances.filter((x) => x.state === 'running').length,
        cpu: cpuValues.length ? cpuValues.reduce((s, x) => s + x, 0) / cpuValues.length : null,
        trafficIn,
        trafficOut,
        status: account.alerts.length ? 'Warning' : 'Healthy',
      };
    });

    const topCpu = instanceRows
      .filter((x) => x.metrics[0]?.cpu != null)
      .sort((a, b) => (b.metrics[0].cpu || 0) - (a.metrics[0].cpu || 0))
      .slice(0, 5)
      .map((x) => ({ id: x.id, awsInstanceId: x.awsInstanceId, name: x.name, account: x.account?.name, cpu: x.metrics[0].cpu }));

    return {
      range,
      accounts: accountRows.length,
      instances: instanceRows.length,
      running,
      stopped,
      regions: regions.size,
      activeAlerts,
      avgCpu,
      accountsSummary,
      instanceSplit: { running, stopped, other: instanceRows.length - running - stopped },
      topCpu,
      recentAlerts: recentAlerts.map((alert) => this.publicAlert(alert)),
      latestMetrics: metrics.map((metric) => ({
        ...metric,
        instance: metric.instance ? { ...metric.instance, account: this.publicAccount(metric.instance.account) } : null,
      })),
      pollErrors: this.lastErrors,
    };
  }
  alerts() {
    return this.db.alert.findMany({ take: 200, orderBy: { createdAt: 'desc' }, include: { account: true, instance: true } })
      .then((rows) => rows.map((alert) => this.publicAlert(alert)));
  }
  private publicAccount(account: any) {
    return account ? { id: account.id, name: account.name, accountId: account.accountId, regions: account.regions } : null;
  }
  private publicAlert(alert: any) {
    return { ...alert, account: this.publicAccount(alert.account) };
  }
  async instanceMetrics(id: string) { return this.db.metric.findMany({ where: { instanceId: id }, take: 1440, orderBy: { timestamp: 'desc' } }); }
}
