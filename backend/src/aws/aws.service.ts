import { Injectable } from '@nestjs/common';
import { STSClient, AssumeRoleCommand, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { EC2Client, DescribeInstancesCommand, DescribeInstanceStatusCommand } from '@aws-sdk/client-ec2';
import { CloudWatchClient, GetMetricDataCommand, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch';
import { decrypt } from '../security';

@Injectable()
export class AwsService {
  private async credentials(account: any, region: string) {
    if (account.authType === 'accessKey') {
      if (!account.accessKeyId || !account.secretAccessKey) throw new Error('Access key is not configured');
      return { accessKeyId: account.accessKeyId, secretAccessKey: decrypt(account.secretAccessKey) };
    }
    const sts = new STSClient({ region });
    const assumed = await sts.send(new AssumeRoleCommand({
      RoleArn: account.roleArn, RoleSessionName: 'MultiAccountMonitoring',
      ExternalId: decrypt(account.externalId), DurationSeconds: 900,
    }));
    const credentials = assumed.Credentials;
    if (!credentials?.AccessKeyId || !credentials.SecretAccessKey) throw new Error('AssumeRole did not return credentials');
    return { accessKeyId: credentials.AccessKeyId, secretAccessKey: credentials.SecretAccessKey, sessionToken: credentials.SessionToken };
  }

  async clients(account: any, region: string) {
    const cfg: any = { region, credentials: await this.credentials(account, region) };
    return { ec2: new EC2Client(cfg), cloudwatch: new CloudWatchClient(cfg), sts: new STSClient(cfg) };
  }

  async identity(account: any, region: string) {
    const { sts } = await this.clients(account, region);
    const data = await sts.send(new GetCallerIdentityCommand({}));
    return { accountId: data.Account, arn: data.Arn };
  }
  async listInstances(account: any, region: string) {
    const { ec2 } = await this.clients(account, region);
    const data = await ec2.send(new DescribeInstancesCommand({}));
    const status = await ec2.send(new DescribeInstanceStatusCommand({ IncludeAllInstances: true }));
    const checks = new Map((status.InstanceStatuses || []).map(x => [x.InstanceId, x]));
    return (data.Reservations || []).flatMap(r => r.Instances || []).map(i => ({
      awsInstanceId: i.InstanceId!, name: i.Tags?.find(t => t.Key === 'Name')?.Value,
      state: i.State?.Name || 'unknown', instanceType: i.InstanceType,
      privateIp: i.PrivateIpAddress, publicIp: i.PublicIpAddress,
      statusCheck: checks.get(i.InstanceId!) as any,
    }));
  }
  async metrics(account: any, region: string, instanceId: string, start: Date, end: Date) {
    const { cloudwatch } = await this.clients(account, region);
    try {
      return await this.metricData(cloudwatch, instanceId, start, end);
    } catch (e: any) {
      if (!/not authorized|AccessDenied/i.test(e.message || '')) throw e;
      return this.metricStatistics(cloudwatch, instanceId, start, end);
    }
  }
  private async metricData(cloudwatch: CloudWatchClient, instanceId: string, start: Date, end: Date) {
    const names = ['CPUUtilization', 'NetworkIn', 'NetworkOut'];
    const result = await cloudwatch.send(new GetMetricDataCommand({
      StartTime: start, EndTime: end, ScanBy: 'TimestampDescending',
      MetricDataQueries: names.map((name, index) => ({
        Id: `m${index}`, ReturnData: true,
        MetricStat: { Metric: { Namespace: 'AWS/EC2', MetricName: name, Dimensions: [{ Name: 'InstanceId', Value: instanceId }] }, Period: 300, Stat: name === 'CPUUtilization' ? 'Average' : 'Sum' },
      })),
    }));
    const vals = result.MetricDataResults || [];
    const latest = (id: string) => vals.find(v => v.Id === id)?.Values?.[0] ?? null;
    return this.toMetric(latest('m0'), latest('m1'), latest('m2'), start, end);
  }
  private async metricStatistics(cloudwatch: CloudWatchClient, instanceId: string, start: Date, end: Date) {
    const read = async (metricName: string, stat: 'Average' | 'Sum') => {
      const data = await cloudwatch.send(new GetMetricStatisticsCommand({
        Namespace: 'AWS/EC2', MetricName: metricName, Dimensions: [{ Name: 'InstanceId', Value: instanceId }],
        StartTime: start, EndTime: end, Period: 300, Statistics: [stat],
      }));
      const point = [...(data.Datapoints || [])].sort((a, b) => (b.Timestamp?.getTime() || 0) - (a.Timestamp?.getTime() || 0))[0];
      return (stat === 'Average' ? point?.Average : point?.Sum) ?? null;
    };
    return this.toMetric(await read('CPUUtilization', 'Average'), await read('NetworkIn', 'Sum'), await read('NetworkOut', 'Sum'), start, end);
  }
  private toMetric(cpu: number | null, networkInBytes: number | null, networkOutBytes: number | null, start: Date, end: Date) {
    const seconds = Math.max(1, (end.getTime() - start.getTime()) / 1000);
    return { cpu, networkInBytes, networkOutBytes,
      networkInMbps: networkInBytes == null ? null : networkInBytes * 8 / seconds / 1e6,
      networkOutMbps: networkOutBytes == null ? null : networkOutBytes * 8 / seconds / 1e6 };
  }
}
