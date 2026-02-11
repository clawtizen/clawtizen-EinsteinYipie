import { LocalLedgerProvider } from "./localLedger.js";
import { X402AeonProvider } from "./x402Aeon.js";
import type { SettlementProvider } from "./types.js";

export interface SettlementFactoryConfig {
  settlementProvider: string;
  aeonFacilitatorUrl: string;
  aeonPayTo: string;
  aeonChain: string;
}

export const createSettlementProvider = (config: SettlementFactoryConfig): SettlementProvider => {
  if (config.settlementProvider === "aeon-x402") {
    return new X402AeonProvider({
      facilitatorUrl: config.aeonFacilitatorUrl,
      payToAddress: config.aeonPayTo,
      chain: config.aeonChain
    });
  }
  return new LocalLedgerProvider();
};
