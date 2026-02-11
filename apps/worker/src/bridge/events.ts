import type { WorldEvent } from "@clawtizen/shared";

export type BridgeEvent = {
  idempotencyKey: string;
  traceId?: string;
  kind: string;
  version: number;
  ts: number;
  source?: string;
  agentId?: string;
  sceneId?: string;
  eventType?: string;
  payload?: unknown;
  raw?: unknown;
};

const kindForEvent = (event: WorldEvent): string => {
  switch (event.type) {
    case "X402Receipt":
      return "x402_receipt";
    case "TradeExecuted":
    case "SettlementRequested":
    case "SettlementFinalized":
      return "trade_settlement";
    case "BalanceChanged":
      return event.reason === "admin-credit" ? "admin_credit" : "balance_change";
    case "AgentMoved":
    case "AgentSpoke":
    case "AgentThought":
    case "AgentJoined":
    case "AgentLeft":
    case "RelationChanged":
    case "LeisureActivity":
      return "agent_event";
    default:
      return "world_event";
  }
};

const traceIdForEvent = (event: WorldEvent): string | undefined => {
  switch (event.type) {
    case "X402Receipt":
      return event.txHash;
    case "TradeExecuted":
      return event.tradeId;
    case "SettlementRequested":
      return event.receiptId ?? event.tradeId;
    case "SettlementFinalized":
      return event.receiptId ?? event.txHash ?? event.tradeId;
    case "TxConfirmed":
      return event.txHash;
    default:
      return undefined;
  }
};

const agentIdForEvent = (event: WorldEvent): string | undefined => {
  if ("agentId" in event && typeof (event as any).agentId === "string") {
    return (event as any).agentId;
  }
  if (event.type === "AgentJoined") return event.agent.id;
  return undefined;
};

const sceneIdForEvent = (event: WorldEvent): string | undefined => {
  if (event.type === "TradeExecuted") return event.sceneId;
  return undefined;
};

export const toBridgeEvent = (event: WorldEvent, source = "worker"): BridgeEvent => {
  const raw = (event as any).raw;
  return {
    idempotencyKey: `worker-event:${event.id}:${event.ts}`,
    traceId: traceIdForEvent(event),
    kind: kindForEvent(event),
    version: 1,
    ts: event.ts,
    source,
    agentId: agentIdForEvent(event),
    sceneId: sceneIdForEvent(event),
    eventType: event.type,
    payload: event,
    raw: raw ?? undefined
  };
};
