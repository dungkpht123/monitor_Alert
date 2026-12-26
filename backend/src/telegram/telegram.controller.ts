import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { TelegramService } from './telegram.service';

class SaveTelegramDto {
  @IsOptional() @IsString() botToken?: string;
  @IsString() @IsNotEmpty() chatId: string;
}

class TestTelegramDto {
  @IsOptional() @IsString() botToken?: string;
  @IsOptional() @IsString() chatId?: string;
}

@Controller('telegram')
export class TelegramController {
  constructor(private telegram: TelegramService) {}

  @Get('status')
  status() {
    return this.telegram.status();
  }

  @Post('config')
  async save(@Body() dto: SaveTelegramDto) {
    try {
      return await this.telegram.save(dto.botToken || '', dto.chatId);
    } catch (e: any) {
      throw new BadRequestException(e.message);
    }
  }

  @Post('test')
  async test(@Body() dto: TestTelegramDto) {
    try {
      return await this.telegram.test(dto.botToken, dto.chatId);
    } catch (e: any) {
      throw new BadRequestException(e.message);
    }
  }
}
