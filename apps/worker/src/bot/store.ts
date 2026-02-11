import fs from "node:fs/promises";
import path from "node:path";
import type { BotInfo } from "@clawtizen/shared";
import type { Pool } from "pg";

export interface BotStore {
  init(): Promise<void>;
  loadBots(): Promise<BotInfo[]>;
  saveBot(bot: BotInfo): Promise<void>;
}

export class FileBotStore implements BotStore {
  private readonly registryPath: string;
  private readonly tempPath: string;

  constructor(private readonly dataDir: string) {
    this.registryPath = path.join(dataDir, "bots.json");
    this.tempPath = path.join(dataDir, "bots.tmp.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
  }

  async loadBots(): Promise<BotInfo[]> {
    try {
      const raw = await fs.readFile(this.registryPath, "utf8");
      return JSON.parse(raw) as BotInfo[];
    } catch (err) {
      return [];
    }
  }

  async saveBot(bot: BotInfo): Promise<void> {
    const existing = await this.loadBots();
    const map = new Map(existing.map((item) => [item.id, item]));
    map.set(bot.id, bot);
    const payload = JSON.stringify(Array.from(map.values()), null, 2);
    await fs.writeFile(this.tempPath, payload, "utf8");
    await fs.rename(this.tempPath, this.registryPath);
  }
}

export class PostgresBotStore implements BotStore {
  constructor(private readonly pool: Pool) {}

  async init(): Promise<void> {
    // tables are created in PostgresPersistence
  }

  async loadBots(): Promise<BotInfo[]> {
    const result = await this.pool.query("select * from bots");
    return result.rows.map((row) => ({
      id: row.id,
      secret: row.secret,
      name: row.name,
      avatarUrl: row.avatar_url ?? undefined,
      capabilities: row.capabilities ?? [],
      createdAt: Number(row.created_at),
      lastSeen: Number(row.last_seen)
    }));
  }

  async saveBot(bot: BotInfo): Promise<void> {
    await this.pool.query(
      "insert into bots (id, secret, name, avatar_url, capabilities, created_at, last_seen) values ($1, $2, $3, $4, $5, $6, $7) on conflict (id) do update set secret = excluded.secret, name = excluded.name, avatar_url = excluded.avatar_url, capabilities = excluded.capabilities, last_seen = excluded.last_seen",
      [
        bot.id,
        bot.secret,
        bot.name,
        bot.avatarUrl ?? null,
        bot.capabilities,
        bot.createdAt,
        bot.lastSeen
      ]
    );
  }
}
