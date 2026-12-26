import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { AwsService } from '../aws/aws.service';
import { MonitoringService } from '../monitoring/monitoring.service';
import { encrypt } from '../security';

@Injectable()
export class AccountsService {
  constructor(private db: PrismaService, private aws: AwsService, private monitoring: MonitoringService) {}

  private sanitize(row: any) {
    const { externalId, secretAccessKey, accessKeyId, ...rest } = row;
    return {
      ...rest,
      externalId: externalId ? '********' : null,
      secretAccessKey: secretAccessKey ? '********' : null,
      accessKeyId: accessKeyId ? `${accessKeyId.slice(0, 4)}********${accessKeyId.slice(-4)}` : null,
    };
  }

  list() {
    return this.db.awsAccount.findMany({
      include: { _count: { select: { instances: true, alerts: true } } },
      orderBy: { createdAt: 'desc' },
    }).then((rows) => rows.map((row) => this.sanitize(row)));
  }

  async create(dto: any) {
    const authType = dto.authType === 'accessKey' ? 'accessKey' : 'role';
    if (authType === 'role' && (!dto.roleArn || !dto.externalId)) throw new BadRequestException('IAM Role ARN and External ID are required');
    if (authType === 'accessKey' && (!dto.accessKeyId || !dto.secretAccessKey)) throw new BadRequestException('Access Key ID and Secret Access Key are required');
    const accessKeyId = dto.accessKeyId?.trim();
    const secretAccessKey = dto.secretAccessKey?.trim();
    if (authType === 'accessKey' && !/^AKIA[0-9A-Z]{16}$/.test(accessKeyId || '')) {
      throw new BadRequestException('Access Key ID phải gồm 20 ký tự và bắt đầu bằng AKIA');
    }
    if (authType === 'accessKey' && (secretAccessKey || '').length !== 40) {
      throw new BadRequestException('Secret Access Key phải gồm 40 ký tự');
    }

    const created = await this.db.awsAccount.create({
      data: {
        name: dto.name,
        accountId: dto.accountId,
        authType,
        regions: dto.regions.join(','),
        roleArn: authType === 'role' ? dto.roleArn : null,
        externalId: authType === 'role' ? encrypt(dto.externalId) : null,
        accessKeyId: authType === 'accessKey' ? accessKeyId : null,
        secretAccessKey: authType === 'accessKey' ? encrypt(secretAccessKey) : null,
      },
    });
    await this.monitoring.pollAll();
    return this.sanitize(created);
  }

  async test(id: string) {
    const account = await this.db.awsAccount.findUnique({ where: { id } });
    if (!account) throw new NotFoundException();
    const region = account.regions.split(',')[0];
    try {
      const identity = await this.aws.identity(account, region);
      if (identity.accountId && identity.accountId !== account.accountId) {
        throw new BadRequestException(`Access key belongs to account ${identity.accountId}, not ${account.accountId}`);
      }
      const instances = await this.aws.listInstances(account, region);
      return { success: true, account: account.name, region, instanceCount: instances.length };
    } catch (e: any) {
      if (e instanceof BadRequestException || e instanceof NotFoundException) throw e;
      throw new BadRequestException(e.message || 'AWS connection failed');
    }
  }

  async remove(id: string) {
    await this.db.awsAccount.delete({ where: { id } });
    return { success: true };
  }
}
