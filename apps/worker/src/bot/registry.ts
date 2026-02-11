import type { BotInfo, BotRegistrationRequest } from "@clawtizen/shared";
import { nanoid } from "nanoid";
import type { BotStore } from "./store.js";

export class BotRegistry {
  private bots = new Map<string, BotInfo>();

  constructor(private readonly store: BotStore) {}

  async init(): Promise<void> {
    await this.store.init();
    const parsed = await this.store.loadBots();
    this.bots = new Map(parsed.map((bot) => [bot.id, bot]));
  }

  list(): BotInfo[] {
    return Array.from(this.bots.values());
  }

  get(botId: string): BotInfo | undefined {
    return this.bots.get(botId);
  }

  async register(payload: BotRegistrationRequest): Promise<BotInfo> {
    const now = Date.now();
    const bot: BotInfo = {
      id: nanoid(10),
      secret: nanoid(32),
      name: payload.name,
      avatarUrl: payload.avatarUrl,
      capabilities: payload.capabilities ?? [],
      createdAt: now,
      lastSeen: now
    };
    this.bots.set(bot.id, bot);
    await this.store.saveBot(bot);
    return bot;
  }

  async touch(botId: string): Promise<void> {
    const bot = this.bots.get(botId);
    if (!bot) return;
    bot.lastSeen = Date.now();
    this.bots.set(botId, bot);
    await this.store.saveBot(bot);
  }
}
