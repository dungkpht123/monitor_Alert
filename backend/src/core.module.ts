import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { AwsService } from './aws/aws.service';
import { TelegramService } from './telegram/telegram.service';
@Global()
@Module({ providers: [PrismaService, AwsService, TelegramService], exports: [PrismaService, AwsService, TelegramService] })
export class CoreModule {}
