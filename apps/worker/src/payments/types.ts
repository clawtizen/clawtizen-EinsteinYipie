export interface SettlementRequest {
  fromId: string;
  toId: string;
  amount: number;
  currency: string;
  item: string;
  sceneId: string;
  meta?: Record<string, unknown>;
}

export interface SettlementReceipt {
  receiptId: string;
  provider: string;
  status: "settled" | "pending" | "failed";
  txHash?: string;
  raw?: unknown;
}

export interface SettlementProvider {
  name: string;
  settle(request: SettlementRequest): Promise<SettlementReceipt>;
}
