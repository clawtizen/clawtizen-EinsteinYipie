import { nanoid } from "nanoid";
import { config } from "../config.js";
import { buildBridgeSignature } from "./signing.js";
import type { BridgeEvent } from "./events.js";

const DEFAULT_EVENT_TYPES = new Set([
  "BalanceChanged",
  "TradeExecuted",
  "SettlementRequested",
  "SettlementFinalized",
  "X402Receipt",
  "AgentJoined",
  "AgentLeft",
  "AgentMoved",
  "AgentSpoke",
  "AgentThought",
  "RelationChanged",
  "LeisureActivity",
  "PlanUpdated",
  "PlanCycle"
]);

export class BridgeClient {
  private readonly maxBuffer = 1000;
  private buffer: BridgeEvent[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;
  private sentBatches = 0;
  private sentEvents = 0;
  private failedBatches = 0;
  private lastSuccessAt = 0;
  private lastErrorAt = 0;
  private lastErrorMessage = "";
  private droppedOnOverflow = 0;

  enabled(): boolean {
    return Boolean(config.convexBridgeEnabled && config.convexBridgeUrl && config.convexBridgeSecret);
  }

  shouldForwardEvent(eventType: string): boolean {
    if (config.convexBridgeEventTypes && config.convexBridgeEventTypes.length > 0) {
      return config.convexBridgeEventTypes.includes(eventType);
    }
    return DEFAULT_EVENT_TYPES.has(eventType);
  }

  enqueue(event: BridgeEvent): void {
    if (!this.enabled()) return;
    this.buffer.push(event);
    if (this.buffer.length > this.maxBuffer) {
      const drop = this.buffer.length - this.maxBuffer;
      this.droppedOnOverflow += drop;
      this.buffer = this.buffer.slice(drop);
    }
    if (this.buffer.length >= config.convexBridgeBatchSize) {
      void this.flush();
      return;
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => void this.flush(), 150);
    }
  }

  async flush(): Promise<void> {
    if (!this.enabled() || this.flushing || this.buffer.length === 0) {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      return;
    }
    this.flushing = true;
    const pending = this.buffer.splice(0, config.convexBridgeBatchSize);
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      await this.sendBatch(pending);
      this.sentBatches += 1;
      this.sentEvents += pending.length;
      this.lastSuccessAt = Date.now();
    } catch (err) {
      this.failedBatches += 1;
      this.lastErrorAt = Date.now();
      this.lastErrorMessage = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.warn("[bridge] send failed", err);
      this.buffer = [...pending, ...this.buffer].slice(0, this.maxBuffer);
    } finally {
      this.flushing = false;
      if (this.buffer.length > 0) {
        void this.flush();
      }
    }
  }

  async sendBatch(events: BridgeEvent[]): Promise<void> {
    if (!this.enabled()) return;
    const url = config.convexBridgeUrl;
    const secret = config.convexBridgeSecret;
    if (!url || !secret) return;

    const body = JSON.stringify({
      source: "worker",
      traceId: events.length === 1 ? events[0].traceId : undefined,
      events
    });
    const ts = Date.now().toString();
    const nonce = nanoid(12);
    const path = new URL(url).pathname;
    const signature = buildBridgeSignature(secret, "POST", path, ts, nonce, body);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.convexBridgeTimeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-bridge-ts": ts,
          "x-bridge-nonce": nonce,
          "x-bridge-signature": signature
        },
        body,
        signal: controller.signal
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        this.failedBatches += 1;
        this.lastErrorAt = Date.now();
        this.lastErrorMessage = `non-200 ${res.status}`;
        // eslint-disable-next-line no-console
        console.warn("[bridge] non-200", res.status, text);
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  getStats(): {
    enabled: boolean;
    bufferSize: number;
    maxBuffer: number;
    sentBatches: number;
    sentEvents: number;
    failedBatches: number;
    droppedOnOverflow: number;
    lastSuccessAt: number;
    lastErrorAt: number;
    lastErrorMessage: string;
  } {
    return {
      enabled: this.enabled(),
      bufferSize: this.buffer.length,
      maxBuffer: this.maxBuffer,
      sentBatches: this.sentBatches,
      sentEvents: this.sentEvents,
      failedBatches: this.failedBatches,
      droppedOnOverflow: this.droppedOnOverflow,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt,
      lastErrorMessage: this.lastErrorMessage
    };
  }
}

export const bridgeClient = new BridgeClient();
