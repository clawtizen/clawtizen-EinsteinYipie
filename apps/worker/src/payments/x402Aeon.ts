import { nanoid } from "nanoid";
import type { SettlementProvider, SettlementReceipt, SettlementRequest } from "./types.js";

export interface AeonX402Config {
  facilitatorUrl: string;
  payToAddress: string;
  chain: string;
}

export class X402AeonProvider implements SettlementProvider {
  name = "aeon-x402";

  constructor(private readonly config: AeonX402Config) {}

  async settle(request: SettlementRequest): Promise<SettlementReceipt> {
    // NOTE: This provider is intentionally "official-only": it is expected to be
    // backed by AEON x402 Facilitator flows. For now we keep it as a stub that
    // returns `pending` until the dedicated x402 endpoints are wired.
    //
    // We still make the API async so the world can move to pending->finalized.
    const receiptId = nanoid(12);
    if (!this.config.payToAddress) {
      return {
        receiptId,
        provider: this.name,
        status: "failed",
        raw: {
          reason: "AEON_PAY_TO not configured",
          request
        }
      };
    }
    return {
      receiptId,
      provider: this.name,
      status: "pending",
      raw: {
        facilitator: this.config.facilitatorUrl,
        chain: this.config.chain,
        request
      }
    };
  }
}
