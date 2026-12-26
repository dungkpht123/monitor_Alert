import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString, Matches, ValidateIf } from 'class-validator';
import { AccountsService } from './accounts.service';

class CreateAccountDto {
  @IsString() @IsNotEmpty() name: string;
  @Matches(/^\d{12}$/) accountId: string;
  @IsOptional() @IsIn(['role', 'accessKey']) authType?: string;
  @ValidateIf((o) => (o.authType || 'role') === 'role')
  @Matches(/^arn:aws:iam::\d{12}:role\/.+/)
  roleArn?: string;
  @ValidateIf((o) => (o.authType || 'role') === 'role')
  @IsString() @IsNotEmpty()
  externalId?: string;
  @ValidateIf((o) => o.authType === 'accessKey')
  @IsString() @IsNotEmpty()
  accessKeyId?: string;
  @ValidateIf((o) => o.authType === 'accessKey')
  @IsString() @IsNotEmpty()
  secretAccessKey?: string;
  @IsArray() regions: string[];
}

@Controller('accounts')
export class AccountsController {
  constructor(private service: AccountsService) {}
  @Get() list() { return this.service.list(); }
  @Post() create(@Body() dto: CreateAccountDto) { return this.service.create(dto); }
  @Post(':id/test') test(@Param('id') id: string) { return this.service.test(id); }
  @Delete(':id') remove(@Param('id') id: string) { return this.service.remove(id); }
}
