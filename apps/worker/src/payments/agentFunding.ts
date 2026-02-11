import { JsonRpcProvider, Wallet, parseEther } from "ethers";
import type { WorldStore } from "../world/store.js";

export async function checkAgentNativeBalances(
  store: WorldStore,
  rpcUrl: string,
  minBnb: number
): Promise<Array<{ agentId: string; address: string; balanceWei: bigint }>> {
  if (!rpcUrl || !minBnb) return [];
  const provider = new JsonRpcProvider(rpcUrl);
  const agents = store.listAgents().filter((a) => !a.isExternal && a.walletAddress);
  const threshold = parseEther(String(minBnb));
  const low: Array<{ agentId: string; address: string; balanceWei: bigint }> = [];
  for (const agent of agents) {
    const addr = agent.walletAddress!;
    const bal = await provider.getBalance(addr);
    if (bal < threshold) {
      low.push({ agentId: agent.id, address: addr, balanceWei: bal });
    }
  }
  return low;
}

export async function faucetNativeToAgents(options: {
  store: WorldStore;
  rpcUrl: string;
  faucetPrivateKey: string;
  amountBnb: number;
  agentId?: string;
}): Promise<Array<{ agentId: string; address: string; txHash: string }>> {
  const { store, rpcUrl, faucetPrivateKey, amountBnb, agentId } = options;
  if (!rpcUrl) throw new Error("BSC_HTTP_RPC not configured");
  if (!faucetPrivateKey) throw new Error("AGENT_FAUCET_PRIVATE_KEY not configured");
  const provider = new JsonRpcProvider(rpcUrl);
  const faucet = new Wallet(faucetPrivateKey, provider);
  const value = parseEther(String(amountBnb));

  const agents = store
    .listAgents()
    .filter((a) => !a.isExternal && a.walletAddress)
    .filter((a) => (agentId ? a.id === agentId : true));

  const sent: Array<{ agentId: string; address: string; txHash: string }> = [];
  for (const agent of agents) {
    const address = agent.walletAddress!;
    const tx = await faucet.sendTransaction({ to: address, value });
    sent.push({ agentId: agent.id, address, txHash: tx.hash });
  }
  return sent;
}

