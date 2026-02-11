import fs from "node:fs/promises";
import path from "node:path";
import { ethers } from "ethers";
import type { WorldStore } from "../world/store.js";

const abi = ["event Tipped(uint256 indexed agentId, address indexed from, uint256 amount)"];

interface ChainState {
  lastBlock: number;
}

export class ChainListener {
  private provider: ethers.Provider | null = null;
  private contract: ethers.Contract | null = null;
  private seen = new Set<string>();
  private statePath: string;
  private iface = new ethers.Interface(abi);
  private tippedTopic = this.iface.getEvent("Tipped")?.topicHash ?? "";

  constructor(
    private readonly store: WorldStore,
    private readonly options: {
      wsRpc: string;
      httpRpc: string;
      contractAddress: string;
      confirmations: number;
      startBlock: number;
      pollMs: number;
      dataDir: string;
    }
  ) {
    this.statePath = path.join(this.options.dataDir, "chain.json");
  }

  async start(): Promise<void> {
    if (!this.options.contractAddress) return;
    if (!this.options.wsRpc && !this.options.httpRpc) return;
    if (!this.tippedTopic) return;

    await fs.mkdir(this.options.dataDir, { recursive: true });

    this.provider = this.options.wsRpc
      ? new ethers.WebSocketProvider(this.options.wsRpc)
      : new ethers.JsonRpcProvider(this.options.httpRpc);

    this.contract = new ethers.Contract(this.options.contractAddress, abi, this.provider);

    await this.backfill();
    this.subscribe();

    if (!this.options.wsRpc) {
      setInterval(() => {
        void this.poll();
      }, this.options.pollMs);
    }
  }

  private async loadState(): Promise<ChainState | null> {
    try {
      const raw = await fs.readFile(this.statePath, "utf8");
      return JSON.parse(raw) as ChainState;
    } catch (err) {
      return null;
    }
  }

  private async saveState(lastBlock: number): Promise<void> {
    await fs.writeFile(this.statePath, JSON.stringify({ lastBlock }, null, 2), "utf8");
  }

  private async backfill(): Promise<void> {
    if (!this.provider) return;
    const current = await this.provider.getBlockNumber();
    const safeBlock = Math.max(current - this.options.confirmations, 0);
    const state = await this.loadState();
    let fromBlock = state?.lastBlock ? state.lastBlock + 1 : this.options.startBlock;
    if (!fromBlock) {
      fromBlock = Math.max(safeBlock - 5000, 0);
    }
    if (fromBlock > safeBlock) return;
    await this.fetchLogs(fromBlock, safeBlock);
    await this.saveState(safeBlock);
  }

  private subscribe(): void {
    if (!this.contract) return;
    this.contract.on("Tipped", async (agentId, from, amount, event) => {
      const txHash = event?.transactionHash;
      if (!txHash || this.seen.has(txHash)) return;
      this.seen.add(txHash);
      try {
        if (this.provider) {
          await this.provider.waitForTransaction(txHash, this.options.confirmations);
        }
        this.store.applyTip(agentId.toString(), from, amount.toString(), txHash);
      } catch (err) {
        this.seen.delete(txHash);
      }
    });
  }

  private async poll(): Promise<void> {
    if (!this.provider) return;
    const state = await this.loadState();
    const current = await this.provider.getBlockNumber();
    const safeBlock = Math.max(current - this.options.confirmations, 0);
    const from = state?.lastBlock ? state.lastBlock + 1 : this.options.startBlock;
    if (!from || from > safeBlock) return;
    await this.fetchLogs(from, safeBlock);
    await this.saveState(safeBlock);
  }

  private async fetchLogs(fromBlock: number, toBlock: number): Promise<void> {
    if (!this.provider) return;
    if (!this.tippedTopic) return;
    const step = 2000;
    for (let start = fromBlock; start <= toBlock; start += step) {
      const end = Math.min(start + step - 1, toBlock);
      const logs = await this.provider.getLogs({
        address: this.options.contractAddress,
        fromBlock: start,
        toBlock: end,
        topics: [this.tippedTopic]
      });
      logs.forEach((log) => {
        try {
          const parsed = this.iface.parseLog(log);
          if (!parsed) return;
          const agentId = parsed.args[0].toString();
          const from = parsed.args[1];
          const amount = parsed.args[2].toString();
          const txHash = log.transactionHash;
          if (this.seen.has(txHash)) return;
          this.seen.add(txHash);
          this.store.applyTip(agentId, from, amount, txHash);
        } catch (err) {
          // ignore parse errors
        }
      });
    }
  }
}
