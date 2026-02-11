import type { Agent } from "@clawtizen/shared";
import { Contract, JsonRpcProvider, Wallet } from "ethers";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

type PassportMapping = {
  passportContractAddress?: string;
  agents?: Record<
    string,
    {
      tokenId?: string | number;
      tokenURI?: string;
    }
  >;
};

type RealtimePassportSyncOptions = {
  dataDir: string;
  enabled: boolean;
  intervalMs: number;
  autoUpdateUri: boolean;
  contractAddress?: string;
  rpcUrl?: string;
  ownerPrivateKey?: string;
  getAgents: () => Agent[];
};

const PASSPORT_ABI = [
  "function tokenIdOfAgentId(string agentId) view returns (uint256)",
  "function mint(address to, string agentId, string tokenURI) returns (uint256 tokenId)",
  "function setTokenURI(uint256 tokenId, string tokenURI)"
] as const;

const SLEEP = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function parseTokenId(value: unknown): bigint {
  if (value == null) return 0n;
  if (typeof value === "bigint") return value >= 0n ? value : 0n;
  try {
    const parsed = BigInt(String(value));
    return parsed >= 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

function toDataUri(payload: unknown): string {
  const json = JSON.stringify(payload);
  const b64 = Buffer.from(json, "utf8").toString("base64");
  return `data:application/json;base64,${b64}`;
}

function buildPassportTokenUri(agent: Agent): string {
  const persona = String(agent.persona || "").slice(0, 600);
  const metadata = {
    name: `Clawtizen Passport #${agent.id}`,
    description: "BAP578 agent identity passport for AI Town",
    external_url: "https://chatgpt.com/codex",
    image: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NDAiIGhlaWdodD0iNjQwIj48cmVjdCB3aWR0aD0iNjQwIiBoZWlnaHQ9IjY0MCIgZmlsbD0iIzEwMTgyMiIvPjx0ZXh0IHg9IjMyIiB5PSI4MCIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSIgZm9udC1zaXplPSIyOCIgc3R5bGU9ImZpbGw6I2U0ZTdmMTsiPkJBUDU3OCBBZ2VudCBQYXNzcG9ydDwvdGV4dD48dGV4dCB4PSIzMiIgeT0iMTMwIiBmb250LWZhbWlseT0ibW9ub3NwYWNlIiBmb250LXNpemU9IjIyIiBzdHlsZT0iZmlsbDojOTRiM2M4OyI+SWRlbnRpdHk6IEFpIFRvd248L3RleHQ+PC9zdmc+",
    attributes: [
      { trait_type: "agentId", value: String(agent.id) },
      { trait_type: "name", value: String(agent.name || "") },
      { trait_type: "persona", value: persona },
      { trait_type: "walletAddress", value: String(agent.walletAddress || "") },
      { trait_type: "schemaVersion", value: "bap578.v1" },
      { trait_type: "updatedAt", value: String(Date.now()) }
    ]
  };
  return toDataUri(metadata);
}

export class RealtimePassportSync {
  private readonly options: RealtimePassportSyncOptions;
  private readonly filePath: string;
  private mapping: PassportMapping = {};
  private timer?: NodeJS.Timeout;
  private running = false;
  private pending = false;

  constructor(options: RealtimePassportSyncOptions) {
    this.options = options;
    this.filePath = path.resolve(options.dataDir, "passports.json");
  }

  init() {
    this.mapping = this.loadMapping();
    if (!this.mapping.agents || typeof this.mapping.agents !== "object") {
      this.mapping.agents = {};
    }
    if (this.options.contractAddress) {
      this.mapping.passportContractAddress = this.options.contractAddress;
      this.saveMapping();
    }
  }

  start() {
    if (!this.options.enabled) return;
    void this.enqueueSync();
    this.timer = setInterval(() => {
      void this.enqueueSync();
    }, Math.max(1000, this.options.intervalMs));
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  triggerSync() {
    if (!this.options.enabled) return;
    void this.enqueueSync();
  }

  getMapping(): PassportMapping {
    return this.mapping;
  }

  private loadMapping(): PassportMapping {
    try {
      const raw = readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as PassportMapping;
      if (!parsed || typeof parsed !== "object") return {};
      return parsed;
    } catch {
      return {};
    }
  }

  private saveMapping() {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, `${JSON.stringify(this.mapping, null, 2)}\n`, "utf8");
  }

  private async enqueueSync() {
    if (this.running) {
      this.pending = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.pending = false;
        await this.syncAgents();
      } while (this.pending);
    } finally {
      this.running = false;
    }
  }

  private async withRetry<T>(name: string, fn: () => Promise<T>, retries = 2): Promise<T> {
    let attempt = 0;
    // Retry a few times to smooth over temporary RPC or mempool issues.
    // This keeps the realtime loop resilient without spamming chain calls.
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        attempt += 1;
        if (attempt > retries) throw err;
        // eslint-disable-next-line no-console
        console.warn(`[passports] ${name} attempt ${attempt} failed, retrying...`);
        await SLEEP(350 * attempt);
      }
    }
  }

  private async syncAgents() {
    const agents = this.options.getAgents();
    const contractAddress = this.options.contractAddress || this.mapping.passportContractAddress || "";
    const rpcUrl = this.options.rpcUrl || "";
    const ownerPrivateKey = this.options.ownerPrivateKey || "";
    const canUseChain = Boolean(contractAddress && rpcUrl);
    const canWrite = Boolean(canUseChain && ownerPrivateKey);

    let provider: JsonRpcProvider | undefined;
    let contractRead: Contract | undefined;
    let contractWrite: Contract | undefined;

    if (canUseChain) {
      provider = new JsonRpcProvider(rpcUrl);
      contractRead = new Contract(contractAddress, PASSPORT_ABI, provider);
      if (canWrite) {
        const signer = new Wallet(ownerPrivateKey, provider);
        contractWrite = new Contract(contractAddress, PASSPORT_ABI, signer);
      }
    }

    let changed = false;
    this.mapping.passportContractAddress = contractAddress || this.mapping.passportContractAddress || "";
    this.mapping.agents = this.mapping.agents || {};

    for (const agent of agents) {
      const id = String(agent.id);
      const entry = this.mapping.agents[id] || {};
      const desiredTokenUri = buildPassportTokenUri(agent);
      let tokenId = parseTokenId(entry.tokenId);

      if (contractRead) {
        const onchainTokenId = parseTokenId(
          await this.withRetry("tokenIdOfAgentId", async () => contractRead!.tokenIdOfAgentId(id)),
        );
        if (onchainTokenId > 0n) tokenId = onchainTokenId;
      }

      if (tokenId === 0n && contractWrite && agent.walletAddress) {
        const to = String(agent.walletAddress);
        await this.withRetry("mint", async () => {
          const tx = await contractWrite!.mint(to, id, desiredTokenUri);
          await tx.wait();
        });
        tokenId = parseTokenId(
          await this.withRetry("tokenIdOfAgentId(post-mint)", async () => contractRead!.tokenIdOfAgentId(id)),
        );
      }

      const nextEntry: { tokenId?: string; tokenURI?: string } = {
        tokenId: tokenId > 0n ? String(tokenId) : undefined,
        tokenURI: entry.tokenURI || desiredTokenUri
      };

      if (tokenId > 0n && this.options.autoUpdateUri && contractWrite && entry.tokenURI !== desiredTokenUri) {
        await this.withRetry("setTokenURI", async () => {
          const tx = await contractWrite!.setTokenURI(tokenId, desiredTokenUri);
          await tx.wait();
        });
        nextEntry.tokenURI = desiredTokenUri;
      } else if (!entry.tokenURI) {
        nextEntry.tokenURI = desiredTokenUri;
      }

      const before = JSON.stringify(entry);
      const after = JSON.stringify(nextEntry);
      if (before !== after) {
        this.mapping.agents[id] = nextEntry;
        changed = true;
      }
    }

    if (changed) {
      this.saveMapping();
    }
  }
}

