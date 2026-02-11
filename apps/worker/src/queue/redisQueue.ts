import type { AgentAction } from "@clawtizen/shared";
import { Redis } from "ioredis";
import type { ActionHandler, ActionQueue } from "./actionQueue.js";

export class RedisActionQueue implements ActionQueue {
  private redis: Redis;
  private running = false;

  constructor(private readonly url: string, private readonly key: string) {
    this.redis = new Redis(url);
  }

  async enqueue(action: AgentAction): Promise<void> {
    await this.redis.rpush(this.key, JSON.stringify(action));
  }

  start(handler: ActionHandler): void {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      while (this.running) {
        try {
          const result = await this.redis.brpop(this.key, 1);
          if (!result) continue;
          const [, raw] = result;
          const action = JSON.parse(raw) as AgentAction;
          await handler(action);
        } catch (err) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.redis.quit();
  }
}
