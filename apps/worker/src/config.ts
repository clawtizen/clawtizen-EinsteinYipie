import * as dotenv from "dotenv";

dotenv.config();

const int = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const float = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
};

const csv = (value: string | undefined): string[] => {
  return String(value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
};

const opt = (value: string | undefined): string => String(value ?? "").trim();

const mapPairs = (value: string | undefined): Record<string, string> => {
  const entries = String(value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const out: Record<string, string> = {};
  for (const entry of entries) {
    const colon = entry.indexOf(":");
    const eq = entry.indexOf("=");
    const idx =
      colon === -1 ? (eq === -1 ? -1 : eq) : eq === -1 ? colon : Math.min(colon, eq);
    if (idx <= 0 || idx >= entry.length - 1) continue;
    const key = entry.slice(0, idx).trim();
    const val = entry.slice(idx + 1).trim();
    if (!key || !val) continue;
    out[key] = val;
  }
  return out;
};

const bool = (value: string | undefined, fallback = false) => {
  if (value == null || value === "") return fallback;
  const v = String(value).toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(v)) return true;
  if (["0", "false", "no", "n", "off"].includes(v)) return false;
  return fallback;
};

export const config = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: int(process.env.PORT, 4000),
  dataDir: process.env.DATA_DIR || "./data",
  adminToken: process.env.ADMIN_TOKEN || "",
  jsonBodyLimit: process.env.JSON_BODY_LIMIT || "256kb",
  chunkSize: int(process.env.CHUNK_SIZE, 16),
  worldSeed: int(process.env.WORLD_SEED, 424242),
  tickMs: int(process.env.TICK_MS, 1000),
  maxEventBuffer: int(process.env.MAX_EVENT_BUFFER, 2000),
  ssePingMs: int(process.env.SSE_PING_MS, 15000),
  agentCooldownMs: int(process.env.AGENT_COOLDOWN_MS, 2500),
  redisUrl: process.env.REDIS_URL || "",
  queueKey: process.env.ACTION_QUEUE_KEY || "clawtizen:actions",
  queuePollMs: int(process.env.ACTION_QUEUE_POLL_MS, 100),
  dbUrl: process.env.DB_URL || "",
  bscWsRpc: process.env.BSC_WS_RPC || "",
  bscHttpRpc: process.env.BSC_HTTP_RPC || "",
  interactionHubAddress: process.env.INTERACTION_HUB_ADDRESS || "",
  confirmations: int(process.env.BSC_CONFIRMATIONS, 3),
  chainId: int(process.env.BSC_CHAIN_ID, 56),
  chainName: process.env.CHAIN_NAME || "BSC",
  chainStartBlock: int(process.env.BSC_START_BLOCK, 0),
  chainPollMs: int(process.env.BSC_POLL_MS, 8000),
  llmEnabled: process.env.LLM_ENABLED === "true",
  llmBaseUrl: process.env.LLM_BASE_URL || "https://api.openai.com/v1",
  llmApiKey: process.env.LLM_API_KEY || "",
  // Backward compatible: if LLM_MODELS is empty, fall back to LLM_MODEL.
  llmModels: csv(process.env.LLM_MODELS),
  llmModel: process.env.LLM_MODEL || "gpt-4o-mini",
  llmModelByAgent: mapPairs(process.env.LLM_MODEL_BY_AGENT),
  llmRouting: (process.env.LLM_ROUTING || "by_agent") as "by_agent" | "round_robin" | "random",
  // Optional OpenRouter attribution (evil-molt style).
  llmSiteUrl: process.env.LLM_SITE_URL || "",
  llmAppName: process.env.LLM_APP_NAME || "",
  llmTemperature: float(process.env.LLM_TEMPERATURE, 0.6),
  llmMaxTokens: int(process.env.LLM_MAX_TOKENS, 220),
  llmActionProb: float(process.env.LLM_ACTION_PROB, 0.15),
  llmTimeoutMs: int(process.env.LLM_TIMEOUT_MS, 8000),
  llmPerCycleLimit: int(process.env.LLM_PER_CYCLE_LIMIT, 1),
  planCadenceMs: int(process.env.PLAN_CADENCE_MS, 60000),
  economyCurrency: process.env.ECONOMY_CURRENCY || "CTZ",
  economyFaucet: int(process.env.ECONOMY_FAUCET, 120),
  economyWage: int(process.env.ECONOMY_WAGE, 12),
  economyWorkReward: int(process.env.ECONOMY_WORK_REWARD, 6),
  settlementProvider: process.env.SETTLEMENT_PROVIDER || "local",
  aeonFacilitatorUrl: process.env.AEON_FACILITATOR_URL || "https://facilitator.aeon.xyz",
  townWalletAddress: process.env.TOWN_WALLET_ADDRESS || process.env.AEON_PAY_TO || "",
  aeonPayTo: process.env.AEON_PAY_TO || "",
  aeonChain: process.env.AEON_CHAIN || "bsc",
  passportRealtimeEnabled: bool(process.env.PASSPORT_REALTIME_ENABLED, true),
  passportSyncIntervalMs: int(process.env.PASSPORT_SYNC_INTERVAL_MS, 20000),
  passportContractAddress: process.env.PASSPORT_CONTRACT_ADDRESS || "",
  passportRpcUrl: process.env.PASSPORT_RPC_URL || process.env.BSC_HTTP_RPC || "",
  passportOwnerPrivateKey: process.env.PASSPORT_OWNER_PRIVATE_KEY || "",
  passportAutoUpdateUri: bool(process.env.PASSPORT_AUTO_UPDATE_URI, true),
  // Custodial agent accounts (server-managed).
  agentMinBnb: float(process.env.AGENT_MIN_BNB, 0),
  agentFaucetPrivateKey: process.env.AGENT_FAUCET_PRIVATE_KEY || "",
  agentFaucetBnb: float(process.env.AGENT_FAUCET_BNB, 0.001),
  // x402 route pricing (fixed for MVP wiring).
  x402UsdtAddress: process.env.X402_USDT_ADDRESS || "0x55d398326f99059fF775485246999027B3197955",
  x402PriceUsdt: float(process.env.X402_PRICE_USDT, 0.01),
  x402PriceBnb: float(process.env.X402_PRICE_BNB, 0.00005),
  x402EnableBnb: bool(process.env.X402_ENABLE_BNB, false),
  x402ApiEnabled: bool(process.env.ENABLE_X402_API, false),
  // In-game CTZ to settlement asset conversion (used when SETTLEMENT_PROVIDER=aeon-x402).
  // Example: if X402_SETTLEMENT_ASSET=usdt and X402_CTZ_PER_USDT=100, then 100 CTZ => 1 USDT.
  x402SettlementAsset: (process.env.X402_SETTLEMENT_ASSET || "usdt").toLowerCase() as "usdt" | "bnb",
  x402CtzPerUsdt: float(process.env.X402_CTZ_PER_USDT, 100),
  x402CtzPerBnb: float(process.env.X402_CTZ_PER_BNB, 60000),
  /**
   * In-game balance credit applied after a successful x402 `/x402/bid` payment.
   * This keeps the on-chain settlement asset (e.g. USDT/BNB) decoupled from the
   * internal economy unit (ECONOMY_CURRENCY).
   */
  x402CreditsPerPayment: int(process.env.X402_CREDITS_PER_PAYMENT, 10),
  convexBridgeUrl: opt(process.env.CONVEX_BRIDGE_URL),
  convexBridgeSecret: opt(process.env.CONVEX_BRIDGE_SECRET),
  convexBridgeEnabled: bool(
    process.env.CONVEX_BRIDGE_ENABLED,
    Boolean(opt(process.env.CONVEX_BRIDGE_URL) && opt(process.env.CONVEX_BRIDGE_SECRET))
  ),
  convexBridgeTimeoutMs: int(process.env.CONVEX_BRIDGE_TIMEOUT_MS, 4000),
  convexBridgeBatchSize: int(process.env.CONVEX_BRIDGE_BATCH_SIZE, 50),
  convexBridgeEventTypes: csv(process.env.CONVEX_BRIDGE_EVENT_TYPES),
  enableBotsApi: bool(process.env.ENABLE_BOTS_API, process.env.NODE_ENV !== "production"),
  enableDebugApi: bool(process.env.ENABLE_DEBUG_API, process.env.NODE_ENV !== "production"),
  enforceAdminTokenForDebug: bool(process.env.ENFORCE_ADMIN_TOKEN_FOR_DEBUG, process.env.NODE_ENV === "production"),
  enablePublicActions: bool(process.env.ENABLE_PUBLIC_ACTIONS, true),
  actionsAuthToken: process.env.ACTIONS_AUTH_TOKEN || "",
  // Route-level safety guards (observer mode should remain smooth under burst traffic).
  actionsPerMinutePerIp: int(process.env.ACTIONS_PER_MINUTE_PER_IP, 120),
  worldStatePerMinutePerIp: int(process.env.WORLD_STATE_PER_MINUTE_PER_IP, 90),
  worldChunkPerMinutePerIp: int(process.env.WORLD_CHUNK_PER_MINUTE_PER_IP, 120),
  eventsPerMinutePerIp: int(process.env.EVENTS_PER_MINUTE_PER_IP, 30),
  sseMaxConnections: int(process.env.SSE_MAX_CONNECTIONS, 500),
  sseMaxConnectionsPerIp: int(process.env.SSE_MAX_CONNECTIONS_PER_IP, 5),
  sseWarnUtilization: float(process.env.SSE_WARN_UTILIZATION, 0.85),
  worldChunkMaxAbsCoord: int(process.env.WORLD_CHUNK_MAX_ABS_COORD, 1024),
  actionsMaxBatch: int(process.env.ACTIONS_MAX_BATCH, 20),
  observabilitySummaryIntervalMs: int(process.env.OBSERVABILITY_SUMMARY_INTERVAL_MS, 60000),
  bridgeWarnBufferThreshold: int(process.env.BRIDGE_WARN_BUFFER_THRESHOLD, 700)
};
