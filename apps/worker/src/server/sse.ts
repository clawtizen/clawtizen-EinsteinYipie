import type { Response } from "express";
import type { WorldEvent } from "@clawtizen/shared";

export class SseHub {
  private clients = new Set<Response>();
  private clientsByIp = new Map<string, number>();
  private clientIp = new Map<Response, string>();
  private pingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly pingMs: number,
    private readonly maxConnections = 500,
    private readonly maxConnectionsPerIp = 5
  ) {}

  addClient(ip: string, res: Response): boolean {
    if (!this.canAccept(ip)) return false;
    this.clients.add(res);
    this.clientIp.set(res, ip);
    this.clientsByIp.set(ip, (this.clientsByIp.get(ip) ?? 0) + 1);
    res.on("close", () => {
      this.removeClient(ip, res);
    });
    if (!this.pingTimer) {
      this.pingTimer = setInterval(() => this.broadcastPing(), this.pingMs);
    }
    return true;
  }

  getStats(): {
    clients: number;
    maxConnections: number;
    maxConnectionsPerIp: number;
    uniqueIps: number;
    utilization: number;
  } {
    const clients = this.clients.size;
    const maxConnections = this.maxConnections;
    return {
      clients,
      maxConnections,
      maxConnectionsPerIp: this.maxConnectionsPerIp,
      uniqueIps: this.clientsByIp.size,
      utilization: maxConnections > 0 ? clients / maxConnections : 0
    };
  }

  broadcast(event: WorldEvent): void {
    const payload = `id: ${event.id}\nevent: world\ndata: ${JSON.stringify(event)}\n\n`;
    this.clients.forEach((client) => {
      try {
        client.write(payload);
      } catch {
        this.removeClient(this.clientIp.get(client) ?? "unknown", client);
      }
    });
  }

  broadcastPing(): void {
    if (this.clients.size === 0) {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      return;
    }
    const payload = `event: ping\ndata: ${Date.now()}\n\n`;
    this.clients.forEach((client) => {
      try {
        client.write(payload);
      } catch {
        this.removeClient(this.clientIp.get(client) ?? "unknown", client);
      }
    });
  }

  private canAccept(ip: string): boolean {
    if (this.clients.size >= this.maxConnections) return false;
    if ((this.clientsByIp.get(ip) ?? 0) >= this.maxConnectionsPerIp) return false;
    return true;
  }

  private removeClient(ip: string, res: Response): void {
    this.clients.delete(res);
    this.clientIp.delete(res);
    const current = this.clientsByIp.get(ip) ?? 0;
    if (current <= 1) {
      this.clientsByIp.delete(ip);
      return;
    }
    this.clientsByIp.set(ip, current - 1);
  }
}
