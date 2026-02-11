export class LlmBudget {
  private readonly limit: number;
  private readonly used = new Map<string, number>();

  constructor(limit: number) {
    this.limit = Number.isFinite(limit) ? Math.max(0, limit) : 0;
  }

  reset(): void {
    this.used.clear();
  }

  canUse(agentId: string): boolean {
    if (this.limit <= 0) return false;
    const used = this.used.get(agentId) ?? 0;
    return used < this.limit;
  }

  consume(agentId: string): boolean {
    if (!this.canUse(agentId)) return false;
    const next = (this.used.get(agentId) ?? 0) + 1;
    this.used.set(agentId, next);
    return true;
  }

  remaining(agentId: string): number {
    if (this.limit <= 0) return 0;
    const used = this.used.get(agentId) ?? 0;
    return Math.max(0, this.limit - used);
  }
}
