import { nanoid } from "nanoid";
import type { SettlementProvider, SettlementReceipt, SettlementRequest } from "./types.js";

export class LocalLedgerProvider implements SettlementProvider {
  name = "local-ledger";
  private readonly ledger: SettlementReceipt[] = [];

  async settle(_request: SettlementRequest): Promise<SettlementReceipt> {
    const receipt: SettlementReceipt = {
      receiptId: nanoid(12),
      provider: this.name,
      status: "settled"
    };
    this.ledger.push(receipt);
    if (this.ledger.length > 2000) {
      this.ledger.shift();
    }
    return receipt;
  }
}
