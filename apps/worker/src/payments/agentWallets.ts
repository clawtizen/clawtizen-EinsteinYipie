import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Wallet } from "ethers";
import type { WorldStore } from "../world/store.js";

type StoredWallet = { privateKey: string; address: string };
type WalletFile = Record<string, StoredWallet>;

const WALLET_FILE = "agent_wallets.json";

function safeReadJson(filePath: string): WalletFile {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as WalletFile;
  } catch {
    return {};
  }
}

function safeWriteJson(filePath: string, data: WalletFile) {
  writeFileSync(filePath, JSON.stringify(data, null, 2), { encoding: "utf8" });
}

/**
 * Ensure every built-in (non-external) agent has a BSC EOA.
 * - Private keys are stored locally under the worker data dir.
 * - Only the address is persisted in the world state for UI/receipts.
 */
export function ensureAgentWallets(store: WorldStore, dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, WALLET_FILE);
  const existing = safeReadJson(filePath);

  let changed = false;
  const agents = store.listAgents();
  for (const agent of agents) {
    if (agent.isExternal) continue;
    const current = existing[agent.id];
    if (current?.privateKey && current?.address) {
      if (!agent.walletAddress || agent.walletAddress.toLowerCase() !== current.address.toLowerCase()) {
        store.upsertAgent({ ...agent, walletAddress: current.address });
      }
      continue;
    }
    const wallet = Wallet.createRandom();
    existing[agent.id] = { privateKey: wallet.privateKey, address: wallet.address };
    store.upsertAgent({ ...agent, walletAddress: wallet.address });
    changed = true;
  }

  if (changed) {
    safeWriteJson(filePath, existing);
  }
}

export function loadAgentWalletPrivateKey(dataDir: string, agentId: string): string | null {
  const filePath = path.join(dataDir, WALLET_FILE);
  const existing = safeReadJson(filePath);
  return existing[agentId]?.privateKey ?? null;
}

