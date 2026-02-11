import type { AgentAction } from "@clawtizen/shared";

export type ActionHandler = (action: AgentAction) => void | Promise<void>;

export interface ActionQueue {
  enqueue(action: AgentAction): Promise<void>;
  start(handler: ActionHandler): void;
  stop(): Promise<void>;
}

export class InMemoryActionQueue implements ActionQueue {
  private queue: AgentAction[] = [];
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly pollMs: number, private readonly batchSize = 50) {}

  async enqueue(action: AgentAction): Promise<void> {
    this.queue.push(action);
  }

  start(handler: ActionHandler): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      if (this.queue.length === 0) return;
      const batch = this.queue.splice(0, this.batchSize);
      batch.forEach((action) => {
        void handler(action);
      });
    }, this.pollMs);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
