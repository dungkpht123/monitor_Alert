import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { decrypt, encrypt } from '../security';

@Injectable()
export class TelegramService {
  constructor(private db: PrismaService) {}

  private mask(token: string) {
    return token.length <= 8 ? '********' : `${token.slice(0, 6)}********${token.slice(-4)}`;
  }

  private chatIds(value: string) {
    return value.split(',').map((x) => x.trim()).filter(Boolean);
  }

  async resolve() {
    const row = await this.db.telegramConfig.findUnique({ where: { id: 'default' } });
    if (row?.enabled && row.botToken && row.chatId) {
      return { token: decrypt(row.botToken), chatIds: this.chatIds(row.chatId), source: 'ui' as const };
    }
    if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
      return { token: process.env.TELEGRAM_BOT_TOKEN, chatIds: this.chatIds(process.env.TELEGRAM_CHAT_ID), source: 'env' as const };
    }
    return null;
  }

  async status() {
    const row = await this.db.telegramConfig.findUnique({ where: { id: 'default' } });
    const resolved = await this.resolve();
    return {
      configured: Boolean(resolved),
      source: resolved?.source || null,
      chatId: row?.chatId || process.env.TELEGRAM_CHAT_ID || '',
      botToken: row?.botToken ? this.mask(decrypt(row.botToken)) : (process.env.TELEGRAM_BOT_TOKEN ? this.mask(process.env.TELEGRAM_BOT_TOKEN) : ''),
    };
  }

  async save(botToken: string, chatId: string) {
    const current = await this.db.telegramConfig.findUnique({ where: { id: 'default' } });
    const token = botToken?.trim() || (current?.botToken ? decrypt(current.botToken) : '');
    const chats = chatId?.trim() || current?.chatId || '';
    if (!token || !chats) throw new Error('Bot Token and Chat ID are required');
    await this.db.telegramConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default', botToken: encrypt(token), chatId: chats, enabled: true },
      update: { botToken: encrypt(token), chatId: chats, enabled: true },
    });
    return this.status();
  }

  private async telegramApi(token: string, method: string, body?: Record<string, unknown>) {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.description || `Telegram API error: ${response.status}`);
    }
    return data.result;
  }

  async send(text: string) {
    const cfg = await this.resolve();
    if (!cfg) return { sent: false, reason: 'Telegram is not configured' };
    for (const chatId of cfg.chatIds) {
      await this.telegramApi(cfg.token, 'sendMessage', {
        chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true,
      });
    }
    return { sent: true };
  }

  async test(botToken?: string, chatId?: string) {
    const current = await this.resolve();
    const token = botToken?.trim() || current?.token || '';
    const chats = this.chatIds(chatId?.trim() || current?.chatIds.join(',') || '');
    if (!token || !chats.length) throw new Error('Nhập Bot Token và Chat ID để kiểm tra kết nối');
    const me = await this.telegramApi(token, 'getMe');
    for (const id of chats) {
      await this.telegramApi(token, 'sendMessage', {
        chat_id: id,
        text: 'AWS Monitoring: kiểm tra kết nối Telegram thành công.',
        disable_web_page_preview: true,
      });
    }
    return { success: true, username: me?.username || me?.first_name || 'bot', chatIds: chats };
  }
}
