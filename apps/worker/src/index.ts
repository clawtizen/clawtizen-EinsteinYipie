import express from "express";
import cors from "cors";
import { nanoid } from "nanoid";
import type { Agent, AgentAction, BotActionRequest, BotSayRequest, WorldEvent } from "@clawtizen/shared";
import { config } from "./config.js";
import { WorldStore } from "./world/store.js";
import { createBuiltinAgents } from "./world/agents.js";
import { startTickLoop } from "./world/tick.js";
import { BotRegistry } from "./bot/registry.js";
import { verifySignedRequest, type SignedRequest } from "./bot/signing.js";
import { RateLimiter } from "./bot/ratelimit.js";
import { FileBotStore, PostgresBotStore } from "./bot/store.js";
import { SseHub } from "./server/sse.js";
import { ChainListener } from "./chain/listener.js";
import { FilePersistence } from "./db/filePersistence.js";
import { PostgresPersistence } from "./db/postgres.js";
import { InMemoryActionQueue } from "./queue/actionQueue.js";
import { RedisActionQueue } from "./queue/redisQueue.js";
import { LlmClient } from "./llm/client.js";
import { LlmBudget } from "./llm/budget.js";
import { createSettlementProvider } from "./payments/index.js";
import { Hono } from "hono";
import { paymentMiddleware } from "@aeon-ai-pay/x402-hono";
import { ensureAgentWallets } from "./payments/agentWallets.js";
import { checkAgentNativeBalances, faucetNativeToAgents } from "./payments/agentFunding.js";
import { decodeXPaymentResponse } from "@aeon-ai-pay/x402/shared";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { bridgeClient } from "./bridge/client.js";
import { toBridgeEvent } from "./bridge/events.js";
import { RealtimePassportSync } from "./passports/realtime.js";
import { IpTokenBucketLimiter } from "./server/rateLimit.js";

const bootstrap = async () => {
  const persistence = config.dbUrl
    ? new PostgresPersistence(config.dbUrl)
    : new FilePersistence(config.dataDir);

  const settlementProvider = createSettlementProvider({
    settlementProvider: config.settlementProvider,
    aeonFacilitatorUrl: config.aeonFacilitatorUrl,
    aeonPayTo: config.aeonPayTo,
    aeonChain: config.aeonChain
  });

  const store = new WorldStore({
    chunkSize: config.chunkSize,
    seed: config.worldSeed,
    maxEventBuffer: config.maxEventBuffer,
    planCadenceMs: config.planCadenceMs,
    settlementProvider,
    persistence
  });

  await store.init(createBuiltinAgents(config.worldSeed));
  ensureAgentWallets(store, config.dataDir);
  const passportSync = new RealtimePassportSync({
    dataDir: config.dataDir,
    enabled: config.passportRealtimeEnabled,
    intervalMs: config.passportSyncIntervalMs,
    autoUpdateUri: config.passportAutoUpdateUri,
    contractAddress: config.passportContractAddress,
    rpcUrl: config.passportRpcUrl,
    ownerPrivateKey: config.passportOwnerPrivateKey,
    getAgents: () => store.listAgents()
  });
  passportSync.init();
  passportSync.start();
  void checkAgentNativeBalances(store, config.bscHttpRpc, config.agentMinBnb)
    .then((low) => {
      if (!low.length) return;
      // eslint-disable-next-line no-console
      console.warn(
        "[agents] low native balance",
        low.map((x) => ({ agentId: x.agentId, address: x.address, balanceWei: x.balanceWei.toString() }))
      );
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.warn("[agents] balance check failed", err);
    });

  const botStore = config.dbUrl
    ? new PostgresBotStore((persistence as PostgresPersistence).getPool())
    : new FileBotStore(config.dataDir);
  const botRegistry = new BotRegistry(botStore);
  await botRegistry.init();
  const botLimiter = new RateLimiter(30, 30 / 60000);
  const sendBotActionEvent = (botId: string, actions: AgentAction[]) => {
    if (!bridgeClient.enabled() || actions.length === 0) return;
    bridgeClient.enqueue({
      idempotencyKey: `bot-action:${botId}:${Date.now()}:${nanoid(6)}`,
      kind: "bot_action",
      version: 1,
      ts: Date.now(),
      source: "worker",
      agentId: botId,
      eventType: "bot_action",
      payload: { botId, actions }
    });
  };

  const sseHub = new SseHub(config.ssePingMs, config.sseMaxConnections, config.sseMaxConnectionsPerIp);
  store.onEvent((event) => {
    sseHub.broadcast(event);
    if (bridgeClient.shouldForwardEvent(event.type)) {
      bridgeClient.enqueue(toBridgeEvent(event));
    }
  });
  if (config.convexBridgeEnabled && !bridgeClient.enabled()) {
    // eslint-disable-next-line no-console
    console.warn("[bridge] enabled but not ready: missing CONVEX_BRIDGE_URL or CONVEX_BRIDGE_SECRET");
  }
  let lastBridgeFailedBatches = 0;
  let lastBridgeDropped = 0;

  const actionQueue = config.redisUrl
    ? new RedisActionQueue(config.redisUrl, config.queueKey)
    : new InMemoryActionQueue(config.queuePollMs);
  const enqueueAction = (action: AgentAction) => {
    void actionQueue.enqueue(action).catch((err) => {
      // eslint-disable-next-line no-console
      console.warn("[queue] enqueue failed", err);
    });
  };
  actionQueue.start((action) => {
    store.applyAction(action);
  });

  const llmClient = new LlmClient({
    enabled: config.llmEnabled,
    baseUrl: config.llmBaseUrl,
    apiKey: config.llmApiKey,
    models: (config.llmModels && config.llmModels.length ? config.llmModels : [config.llmModel]).filter(Boolean),
    modelByAgent: config.llmModelByAgent,
    routing: config.llmRouting,
    siteUrl: config.llmSiteUrl,
    appName: config.llmAppName,
    temperature: config.llmTemperature,
    maxTokens: config.llmMaxTokens,
    timeoutMs: config.llmTimeoutMs,
    actionProb: config.llmActionProb
  });
  const llmBudget = new LlmBudget(config.llmPerCycleLimit);

  startTickLoop(store, {
    tickMs: config.tickMs,
    agentCooldownMs: config.agentCooldownMs,
    seed: config.worldSeed,
    llmClient,
    llmBudget,
    planCadenceMs: config.planCadenceMs,
    enqueue: (action) => {
      enqueueAction(action);
    }
  });

  const chainListener = new ChainListener(store, {
    wsRpc: config.bscWsRpc,
    httpRpc: config.bscHttpRpc,
    contractAddress: config.interactionHubAddress,
    confirmations: config.confirmations,
    startBlock: config.chainStartBlock,
    pollMs: config.chainPollMs,
    dataDir: config.dataDir
  });
  void chainListener.start().catch((err) => {
    // eslint-disable-next-line no-console
    console.warn("[chain] listener failed to start", err);
  });

  const app = express();
  app.set("trust proxy", true);
  app.use(cors());
  app.use(
    express.json({
      limit: config.jsonBodyLimit,
      verify: (req, _res, buf) => {
        (req as SignedRequest).rawBody = buf.toString("utf8");
      }
    })
  );

  const ipLimiter = (capacityPerMinute: number) =>
    new IpTokenBucketLimiter(Math.max(1, capacityPerMinute), Math.max(1, capacityPerMinute) / 60000);
  const worldStateLimiter = ipLimiter(config.worldStatePerMinutePerIp);
  const worldChunkLimiter = ipLimiter(config.worldChunkPerMinutePerIp);
  const eventsLimiter = ipLimiter(config.eventsPerMinutePerIp);
  const actionsLimiter = ipLimiter(config.actionsPerMinutePerIp);
  const clientIp = (req: express.Request) => (req.ip || req.socket.remoteAddress || "unknown").toString();
  const withIpRateLimit =
    (limiter: IpTokenBucketLimiter): express.RequestHandler =>
    (req, res, next) => {
      if (!limiter.consume(clientIp(req))) {
        res.status(429).json({ ok: false, error: "rate limited" });
        return;
      }
      next();
    };
  const hasValidActionsToken = (req: express.Request) => {
    if (!config.actionsAuthToken) return false;
    const direct = String(req.headers["x-actions-token"] || "");
    const auth = String(req.headers.authorization || "");
    const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    return direct === config.actionsAuthToken || bearer === config.actionsAuthToken;
  };
  const debugRouteGuard: express.RequestHandler = (req, res, next) => {
    if (!config.enableDebugApi) {
      res.status(404).json({ ok: false, error: "disabled" });
      return;
    }
    if (config.enforceAdminTokenForDebug) {
      const token = String(req.headers["x-admin-token"] || "");
      if (!config.adminToken || token !== config.adminToken) {
        res.status(401).json({ ok: false, error: "unauthorized" });
        return;
      }
    }
    next();
  };
  const botsRouteGuard: express.RequestHandler = (_req, res, next) => {
    if (!config.enableBotsApi) {
      res.status(404).json({ ok: false, error: "disabled" });
      return;
    }
    next();
  };
  const observabilityTimer = setInterval(() => {
    const bridge = bridgeClient.getStats();
    const sse = sseHub.getStats();
    if (sse.utilization >= config.sseWarnUtilization) {
      // eslint-disable-next-line no-console
      console.warn(
        `[sse] high utilization clients=${sse.clients}/${sse.maxConnections} ` +
          `utilization=${(sse.utilization * 100).toFixed(1)}% uniqueIps=${sse.uniqueIps}`
      );
    }
    if (bridge.bufferSize >= config.bridgeWarnBufferThreshold) {
      // eslint-disable-next-line no-console
      console.warn(
        `[bridge] buffer high size=${bridge.bufferSize}/${bridge.maxBuffer} failed=${bridge.failedBatches} dropped=${bridge.droppedOnOverflow}`
      );
    }
    if (bridge.failedBatches > lastBridgeFailedBatches || bridge.droppedOnOverflow > lastBridgeDropped) {
      // eslint-disable-next-line no-console
      console.warn(
        `[bridge] failures updated failed=${bridge.failedBatches} dropped=${bridge.droppedOnOverflow} ` +
          `lastErrorAt=${bridge.lastErrorAt || 0} lastError=${bridge.lastErrorMessage || "-"}`
      );
      lastBridgeFailedBatches = bridge.failedBatches;
      lastBridgeDropped = bridge.droppedOnOverflow;
    }
  }, config.observabilitySummaryIntervalMs);
  if (typeof observabilityTimer.unref === "function") observabilityTimer.unref();

  // x402 (AEON Facilitator) endpoints.
  // NOTE: We mount a small Hono app for the official middleware, but we keep
  // Express as the primary server to minimize refactors.
  const x402PlatformApp = new Hono();
  const payTo = config.townWalletAddress || config.aeonPayTo || "";
  const facilitatorUrl = config.aeonFacilitatorUrl || "https://facilitator.aeon.xyz";
  const USDT_BSC = config.x402UsdtAddress;
  const NATIVE = "0x0000000000000000000000000000000000000000";
  const bnbRequirement = config.x402EnableBnb
    ? {
        scheme: "exact",
        namespace: "evm",
        tokenAddress: NATIVE,
        amountRequired: config.x402PriceBnb,
        amountRequiredFormat: "humanReadable",
        networkId: "56",
        payToAddress: payTo,
        tokenDecimals: 18,
        tokenSymbol: "BNB",
        description: "Payment (BNB, BSC)"
      }
    : null;
  const x402PlatformRoutes = {
    "/x402/trade": {
      paymentRequirements: [
        {
          scheme: "exact",
          namespace: "evm",
          tokenAddress: USDT_BSC,
          amountRequired: config.x402PriceUsdt,
          amountRequiredFormat: "humanReadable",
          networkId: "56",
          payToAddress: payTo,
          tokenDecimals: 18,
          tokenSymbol: "USDT",
          description: "AI trade settlement (USDT, BSC)"
        },
        // BNB is intentionally optional (disabled by default).
        ...(bnbRequirement ? [bnbRequirement] : [])
      ]
    },
    "/x402/bid": {
      paymentRequirements: [
        {
          scheme: "exact",
          namespace: "evm",
          tokenAddress: USDT_BSC,
          amountRequired: config.x402PriceUsdt,
          amountRequiredFormat: "humanReadable",
          networkId: "56",
          payToAddress: payTo,
          tokenDecimals: 18,
          tokenSymbol: "USDT",
          description: "User bid / fund AI (USDT, BSC)"
        },
        ...(bnbRequirement ? [{ ...bnbRequirement, description: "User bid / fund AI (BNB, BSC)" }] : [])
      ]
    }
  } as const;
  x402PlatformApp.use("*", paymentMiddleware(x402PlatformRoutes as any, { url: facilitatorUrl as any }));

  x402PlatformApp.post("/x402/trade", async (c) => {
    // This endpoint is intentionally minimal: it proves x402 middleware wiring.
    // Business logic will be connected through WorldStore in later steps.
    const body = await c.req.json().catch(() => ({}));
    return c.json({ ok: true, kind: "trade", received: body });
  });

  x402PlatformApp.post("/x402/bid", async (c) => {
    const body = await c.req.json().catch(() => ({} as any));
    const agentId = typeof (body as any)?.agentId === "string" ? String((body as any).agentId) : "";
    return c.json({
      ok: true,
      kind: "bid",
      agentId: agentId || undefined,
      credits: config.x402CreditsPerPayment,
      received: body
    });
  });

  const forwardToHono = async (
    req: express.Request,
    res: express.Response,
    honoApp: Hono,
    options?: { creditOnBid?: boolean; creditAgentId?: string }
  ) => {
    const base = `http://${req.headers.host || "localhost"}`;
    const url = new URL(req.originalUrl || req.url, base).toString();
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v == null) continue;
      if (Array.isArray(v)) headers.set(k, v.join(","));
      else headers.set(k, String(v));
    }
    const method = req.method.toUpperCase();
    const rawBody = (req as SignedRequest).rawBody;
    const body = method === "GET" || method === "HEAD" ? undefined : rawBody;
    const honoRes = await honoApp.fetch(
      new Request(url, {
        method,
        headers,
        body
      })
    );
    res.status(honoRes.status);
    honoRes.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const buf = Buffer.from(await honoRes.arrayBuffer());

    // Receipt telemetry: decode X-PAYMENT-RESPONSE and persist for debugging + UI.
    // (The middleware attaches the header *after* route handler execution.)
    const maybeBid = req.path.endsWith("/bid") || req.path === "/bid";
    const maybeTrade = req.path.endsWith("/trade") || req.path === "/trade";
    if (maybeTrade || maybeBid) {
      const header = honoRes.headers.get("X-PAYMENT-RESPONSE");
      const ct = honoRes.headers.get("content-type") || "";
      const outcome: "settled" | "payment_required" | "failed" =
        honoRes.status === 402 ? "payment_required" : honoRes.status >= 400 ? "failed" : "settled";
      let decoded: any = null;
      if (header) {
        try {
          decoded = decodeXPaymentResponse(header);
        } catch {
          decoded = null;
        }
      }
      let rawJson: any = null;
      if (ct.includes("application/json") && buf.length) {
        try {
          rawJson = JSON.parse(buf.toString("utf8"));
        } catch {
          rawJson = null;
        }
      }
      const payload = {
        route: req.originalUrl || req.url,
        outcome,
        txHash: decoded?.transaction || decoded?.txHash || decoded?.tx_hash,
        payer: decoded?.payer,
        networkId: decoded?.networkId || decoded?.network_id,
        tokenAddress: decoded?.tokenAddress || decoded?.asset?.address,
        tokenSymbol: decoded?.tokenSymbol || decoded?.asset?.symbol,
        amount: decoded?.amount || decoded?.value,
        raw: decoded || rawJson || undefined
      };
      store.recordX402Receipt(payload);

      // If `/x402/bid` is successfully settled, credit the target agent's in-game balance.
      // This is a convenience "dev → AI / user → AI funding" path:
      // - on-chain settlement happens via AEON (payTo)
      // - in-world balance is credited after receipt is observed
      if (maybeBid && outcome === "settled" && options?.creditOnBid) {
        const agentId = options.creditAgentId;
        if (agentId) {
          store.adjustBalance(agentId, config.x402CreditsPerPayment, "x402-bid");
          store.applyTip(
            agentId,
            payload.payer ?? "x402",
            payload.amount ?? String(config.x402CreditsPerPayment),
            payload.txHash || nanoid(16)
          );
        }
      }

      try {
        mkdirSync(config.dataDir, { recursive: true });
        const logPath = path.join(config.dataDir, "x402_receipts.jsonl");
        appendFileSync(logPath, `${JSON.stringify({ ts: Date.now(), ...payload })}\n`, { encoding: "utf8" });
      } catch {
        // ignore telemetry IO failures
      }
    }
    res.send(buf);
  };

  // Platform-style x402 routes (single receiving address).
  app.use("/x402", (req, res, next) => {
    if (!config.x402ApiEnabled) {
      res.status(404).json({ ok: false, error: "disabled" });
      return;
    }
    if (!payTo) {
      res.status(500).json({ ok: false, error: "TOWN_WALLET_ADDRESS / AEON_PAY_TO not configured" });
      return;
    }
    // For legacy routes under `/x402/*`, credit is derived from body.agentId.
    // We only apply credits on `/x402/bid` when agentId is provided in body.
    let creditAgentId: string | undefined;
    if (req.path === "/bid") {
      try {
        const rawBody = (req as SignedRequest).rawBody;
        const reqJson = rawBody ? (JSON.parse(rawBody) as any) : null;
        if (reqJson && typeof reqJson.agentId === "string") creditAgentId = reqJson.agentId;
      } catch {
        creditAgentId = undefined;
      }
    }
    void forwardToHono(req, res, x402PlatformApp, { creditOnBid: true, creditAgentId }).catch(next);
  });

  /**
   * Agent-specific x402 routes (payToAddress = agent.walletAddress).
   *
   * This is the key to "dynamic onboarding":
   * - Built-in agents already have walletAddress via ensureAgentWallets()
   * - External bots can supply walletAddress on registration
   *
   * NOTE: This assumes the facilitator accepts arbitrary receiving addresses.
   * If AEON restricts payToAddress to a merchant allowlist, you should fall back
   * to platform payTo + internal accounting.
   */
  app.post("/x402/agents/:agentId/bid", (req, res, next) => {
    if (!config.x402ApiEnabled) {
      res.status(404).json({ ok: false, error: "disabled" });
      return;
    }
    const agentId = String(req.params.agentId || "");
    const agent = store.listAgents().find((a) => a.id === agentId);
    if (!agent) {
      res.status(404).json({ ok: false, error: "agent not found" });
      return;
    }
    if (!agent.walletAddress) {
      res.status(400).json({ ok: false, error: "agent has no walletAddress" });
      return;
    }
    const x402AgentApp = new Hono();
    const agentRoutes = {
      "*": {
        paymentRequirements: [
          {
            scheme: "exact",
            namespace: "evm",
            tokenAddress: USDT_BSC,
            amountRequired: config.x402PriceUsdt,
            amountRequiredFormat: "humanReadable",
            networkId: "56",
            payToAddress: agent.walletAddress,
            tokenDecimals: 18,
            tokenSymbol: "USDT",
            description: `Fund agent ${agentId} (USDT, BSC)`
          },
          ...(config.x402EnableBnb
            ? [
                {
                  scheme: "exact",
                  namespace: "evm",
                  tokenAddress: NATIVE,
                  amountRequired: config.x402PriceBnb,
                  amountRequiredFormat: "humanReadable",
                  networkId: "56",
                  payToAddress: agent.walletAddress,
                  tokenDecimals: 18,
                  tokenSymbol: "BNB",
                  description: `Fund agent ${agentId} (BNB, BSC)`
                }
              ]
            : [])
        ]
      }
    } as const;
    x402AgentApp.use("*", paymentMiddleware(agentRoutes as any, { url: facilitatorUrl as any }));
    x402AgentApp.post("*", async (c) => {
      const body = await c.req.json().catch(() => ({}));
      return c.json({ ok: true, kind: "bid", agentId, credits: config.x402CreditsPerPayment, received: body });
    });
    void forwardToHono(req, res, x402AgentApp, { creditOnBid: true, creditAgentId: agentId }).catch(next);
  });

  // Dev/admin faucet for agent EOA funding (native BNB).
  // Enabled only when ADMIN_TOKEN is set.
  app.post("/admin/agents/faucet", async (req, res) => {
    if (!config.adminToken) {
      res.status(404).json({ ok: false, error: "disabled" });
      return;
    }
    const token = String(req.headers["x-admin-token"] || "");
    if (token !== config.adminToken) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }
    const agentId = typeof req.body?.agentId === "string" ? req.body.agentId : undefined;
    const amountBnb =
      typeof req.body?.amountBnb === "number" && Number.isFinite(req.body.amountBnb)
        ? req.body.amountBnb
        : config.agentFaucetBnb;
    try {
      const sent = await faucetNativeToAgents({
        store,
        rpcUrl: config.bscHttpRpc,
        faucetPrivateKey: config.agentFaucetPrivateKey,
        amountBnb,
        agentId
      });
      res.json({ ok: true, sent });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Dev/admin credit for in-world balance (off-chain).
  // This is intentionally separate from x402 settlement so local testing doesn't
  // require a wallet or facilitator.
  app.post("/admin/agents/credit", (req, res) => {
    if (!config.adminToken) {
      res.status(404).json({ ok: false, error: "disabled" });
      return;
    }
    const token = String(req.headers["x-admin-token"] || "");
    if (token !== config.adminToken) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }
    const agentId = typeof req.body?.agentId === "string" ? req.body.agentId : "";
    const amount = Number(req.body?.amount ?? NaN);
    const reason = typeof req.body?.reason === "string" ? req.body.reason : "admin-credit";
    if (!agentId) {
      res.status(400).json({ ok: false, error: "missing agentId" });
      return;
    }
    if (!Number.isFinite(amount) || amount === 0) {
      res.status(400).json({ ok: false, error: "invalid amount" });
      return;
    }
    store.adjustBalance(agentId, amount, reason);
    res.json({ ok: true, agentId, amount, currency: config.economyCurrency, reason });
  });

  const allowedActions = new Set([
    "move",
    "talk",
    "think",
    "consumeResource",
    "produceResource",
    "placeStructure",
    "work",
    "buy",
    "sell",
    "leisure"
  ]);

  const sendSseEvent = (res: express.Response, event: WorldEvent) => {
    res.write(`id: ${event.id}\nevent: world\ndata: ${JSON.stringify(event)}\n\n`);
  };

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, ts: Date.now() });
  });

  app.get("/readyz", (_req, res) => {
    const bridge = bridgeClient.getStats();
    const bridgeStatus = bridge.enabled ? "up" : config.convexBridgeEnabled ? "degraded" : "disabled";
    res.json({
      ok: true,
      ready: true,
      ts: Date.now(),
      degraded: bridgeStatus === "degraded",
      subsystems: {
        world: "up",
        economy: "up",
        personality: "up",
        bridge: bridgeStatus,
        x402Api: config.x402ApiEnabled ? "enabled" : "disabled",
        botsApi: config.enableBotsApi ? "enabled" : "disabled",
        settlementProvider: config.settlementProvider
      }
    });
  });

  app.get("/health", (_req, res) => {
    const bridgeStatus = bridgeClient.enabled()
      ? "up"
      : config.convexBridgeEnabled
        ? "degraded"
        : "disabled";
    res.json({
      ok: true,
      ts: Date.now(),
      mode: "observer-first",
      subsystems: {
        world: "up",
        economy: "up",
        personality: "up",
        bridge: bridgeStatus,
        x402Api: config.x402ApiEnabled ? "enabled" : "disabled",
        botsApi: config.enableBotsApi ? "enabled" : "disabled",
        settlementProvider: config.settlementProvider
      }
    });
  });

  app.get("/world/state", withIpRateLimit(worldStateLimiter), (_req, res) => {
    res.json(store.getState());
  });

  // Chunk fetch for map streaming / region expansion.
  // Generates chunk on-demand (procedural) and returns it.
  app.get("/world/chunk", withIpRateLimit(worldChunkLimiter), (req, res) => {
    const cx = Number.parseInt(String(req.query.cx ?? ""), 10);
    const cy = Number.parseInt(String(req.query.cy ?? ""), 10);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
      res.status(400).json({ ok: false, error: "invalid cx/cy" });
      return;
    }
    if (Math.abs(cx) > config.worldChunkMaxAbsCoord || Math.abs(cy) > config.worldChunkMaxAbsCoord) {
      res.status(400).json({ ok: false, error: "chunk coordinate out of range" });
      return;
    }
    const x = cx * config.chunkSize;
    const y = cy * config.chunkSize;
    const chunk = store.ensureChunkAt(x, y);
    res.json({ ok: true, chunk });
  });

  app.get("/world/config", (_req, res) => {
    res.json({
      chainId: config.chainId,
      chainName: config.chainName,
      interactionHubAddress: config.interactionHubAddress,
      chunkSize: config.chunkSize,
      tickMs: config.tickMs,
      llm: {
        enabled: config.llmEnabled,
        models: (config.llmModels && config.llmModels.length ? config.llmModels : [config.llmModel]).filter(Boolean),
        routing: config.llmRouting,
        actionProb: config.llmActionProb,
        baseUrl: config.llmBaseUrl,
        perCycleLimit: config.llmPerCycleLimit
      },
      planCadenceMs: config.planCadenceMs,
      planNextAt: store.getState().planNextAt ?? null,
      planCycle: store.getState().planCycle ?? 0,
      economy: {
        currency: config.economyCurrency,
        wage: config.economyWage
      },
      settlementProvider: settlementProvider.name
    });
  });

  app.get("/agents", (_req, res) => {
    res.json(store.listAgents());
  });

  app.get("/agents/passports", (_req, res) => {
    const mapping = passportSync.getMapping();
    const contractAddress =
      typeof mapping.passportContractAddress === "string" ? mapping.passportContractAddress : "";
    const entries = store.listAgents().map((agent) => {
      const entry = mapping.agents?.[agent.id];
      const tokenId = entry?.tokenId;
      return {
        agentId: agent.id,
        walletAddress: agent.walletAddress ?? "",
        passportContractAddress: contractAddress,
        passportTokenId: tokenId == null ? null : String(tokenId),
        passportTokenURI: entry?.tokenURI ?? null
      };
    });
    res.json({ passportContractAddress: contractAddress, passports: entries });
  });

  app.get("/events", withIpRateLimit(eventsLimiter), (req, res) => {
    const ip = clientIp(req);
    if (!sseHub.addClient(ip, res)) {
      res.status(429).json({ ok: false, error: "too many event streams" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    res.flushHeaders();

    const cursor = Number.parseInt(String(req.query.cursor || "0"), 10) || 0;
    const backlog = store.getEventsSince(cursor);
    backlog.forEach((event) => sendSseEvent(res, event));
    res.write(`event: ready\ndata: ${store.getState().eventCursor}\n\n`);
  });

  app.post("/actions", withIpRateLimit(actionsLimiter), async (req, res) => {
    if (!config.enablePublicActions && !hasValidActionsToken(req)) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }
    const body = req.body as { action?: AgentAction; actions?: AgentAction[] };
    const actions = body.actions ?? (body.action ? [body.action] : []);
    if (actions.length > config.actionsMaxBatch) {
      res.status(400).json({ ok: false, error: "too many actions in one request" });
      return;
    }
    const isFiniteInt = (v: unknown) => Number.isFinite(v as number) && Number.isInteger(v as number);
    const invalid = actions.find((action) => {
      if (!action || typeof action !== "object") return true;
      if (typeof (action as any).type !== "string" || !(action as any).type) return true;
      if (typeof (action as any).agentId !== "string" || !(action as any).agentId) return true;
      if ((action as any).type === "move") {
        const to = (action as any).to;
        if (!to || !isFiniteInt(to.x) || !isFiniteInt(to.y)) return true;
      }
      return false;
    });
    if (invalid) {
      res.status(400).json({ ok: false, error: "invalid action payload" });
      return;
    }
    try {
      await Promise.all(actions.map((action) => actionQueue.enqueue(action)));
      res.json({ ok: true, queued: actions.length });
    } catch (err) {
      res.status(503).json({ ok: false, error: "queue unavailable", detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/debug/tip", debugRouteGuard, (req, res) => {
    const { agentId, from, amount, txHash } = req.body as {
      agentId: string;
      from?: string;
      amount?: string;
      txHash?: string;
    };
    const hash = txHash || nanoid(16);
    store.applyTip(agentId, from ?? "0xdebug", amount ?? "0", hash);
    res.json({ ok: true, txHash: hash });
  });

  // Simple internal AI↔AI trade trigger (off-chain economy only).
  // This helps demo peer trades without requiring x402 / wallets.
  app.post("/debug/peer-trade", debugRouteGuard, (req, res) => {
    const { buyerId, sellerId, amount, item, sceneId } = req.body as {
      buyerId?: string;
      sellerId?: string;
      amount?: number;
      item?: string;
      sceneId?: string;
    };
    const b = String(buyerId || "");
    const s = String(sellerId || "");
    const a = Number(amount ?? NaN);
    if (!b || !s) {
      res.status(400).json({ ok: false, error: "missing buyerId/sellerId" });
      return;
    }
    if (!Number.isFinite(a) || a <= 0) {
      res.status(400).json({ ok: false, error: "invalid amount" });
      return;
    }
    const ok = store.peerTrade(b, s, a, String(item || "协作咨询"), String(sceneId || "town"));
    res.status(ok ? 200 : 400).json({ ok });
  });

  app.post("/bots/register", botsRouteGuard, async (req, res) => {
    try {
      const bot = await botRegistry.register(req.body);
      const spawnX = Math.floor((Math.random() - 0.5) * 10);
      const spawnY = Math.floor((Math.random() - 0.5) * 10);
      const walletAddress = typeof req.body?.walletAddress === "string" ? String(req.body.walletAddress) : undefined;

      const agent: Agent = {
        id: bot.id,
        name: bot.name,
        persona: "外部 ClawDBot",
        x: spawnX,
        y: spawnY,
        walletAddress,
        stats: {
          hunger: 30,
          energy: 60,
          mood: 55,
          reputation: 1
        },
        memory: [],
        inventory: {
          berries: 0,
          wood: 0,
          stone: 0,
          fish: 0
        },
        balance: config.economyFaucet,
        wage: config.economyWage,
        relationships: {},
        isExternal: true,
        lastActionAt: 0
      };

      store.upsertAgent(agent);
      store.appendEvent({
        id: 0,
        type: "AgentJoined",
        ts: Date.now(),
        agent
      });
      passportSync.triggerSync();

      res.json({
        bot,
        agentId: agent.id,
        signing: {
          algorithm: "HMAC-SHA256",
          format: "${method}|${path}|${ts}|${body}"
        }
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/bots/heartbeat", botsRouteGuard, async (req, res) => {
    try {
      const botId = req.header("x-bot-id") || (req.body?.botId as string | undefined);
      if (!botId) {
        res.status(400).json({ ok: false, error: "missing botId" });
        return;
      }
      const bot = botRegistry.get(botId);
      if (!bot) {
        res.status(404).json({ ok: false, error: "bot not found" });
        return;
      }
      if (!verifySignedRequest(req as SignedRequest, bot)) {
        res.status(401).json({ ok: false, error: "invalid signature" });
        return;
      }
      if (!botLimiter.consume(botId)) {
        res.status(429).json({ ok: false, error: "rate limited" });
        return;
      }
      await botRegistry.touch(botId);
      res.json({ ok: true, ts: Date.now() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/bots/:id/events", botsRouteGuard, (req, res) => {
    const bot = botRegistry.get(req.params.id);
    if (!bot) {
      res.status(404).json({ ok: false, error: "bot not found" });
      return;
    }
    if (!verifySignedRequest(req as SignedRequest, bot)) {
      res.status(401).json({ ok: false, error: "invalid signature" });
      return;
    }
    if (!botLimiter.consume(bot.id)) {
      res.status(429).json({ ok: false, error: "rate limited" });
      return;
    }
    const parsedCursor = Number.parseInt(String(req.query.cursor || "0"), 10);
    const cursor = Number.isFinite(parsedCursor) && parsedCursor > 0 ? parsedCursor : 0;
    const events = store.getEventsSince(cursor);
    res.json({ ok: true, cursor: store.getState().eventCursor, events });
  });

  app.post("/bots/:id/actions", botsRouteGuard, (req, res) => {
    const bot = botRegistry.get(req.params.id);
    if (!bot) {
      res.status(404).json({ ok: false, error: "bot not found" });
      return;
    }
    if (!verifySignedRequest(req as SignedRequest, bot)) {
      res.status(401).json({ ok: false, error: "invalid signature" });
      return;
    }
    if (!botLimiter.consume(bot.id, 2)) {
      res.status(429).json({ ok: false, error: "rate limited" });
      return;
    }
    const body = req.body as BotActionRequest;
    const actions = body.actions ?? [];
    const isInt = (v: unknown) => Number.isFinite(v as number) && Number.isInteger(v as number);
    const validate = (action: AgentAction): { ok: true } | { ok: false; error: string } => {
      if (!allowedActions.has(action.type)) return { ok: false, error: "action type not allowed" };
      switch (action.type) {
        case "move": {
          const to = (action as any).to;
          if (!to || !isInt(to.x) || !isInt(to.y)) return { ok: false, error: "invalid move.to" };
          return { ok: true };
        }
        case "talk": {
          const text = String((action as any).text ?? "");
          if (!text.trim()) return { ok: false, error: "empty talk.text" };
          const toAgentId = (action as any).toAgentId;
          const intent = (action as any).intent;
          if (toAgentId != null && typeof toAgentId !== "string") return { ok: false, error: "invalid toAgentId" };
          if (
            intent != null &&
            !["chat", "care", "flirt", "gossip", "work", "date", "support"].includes(String(intent))
          ) {
            return { ok: false, error: "invalid intent" };
          }
          return { ok: true };
        }
        case "think": {
          const thought = String((action as any).thought ?? "");
          if (!thought.trim()) return { ok: false, error: "empty think.thought" };
          return { ok: true };
        }
        case "consumeResource": {
          const resource = String((action as any).resource ?? "");
          if (!["berries", "wood", "stone", "fish"].includes(resource)) return { ok: false, error: "invalid resource" };
          return { ok: true };
        }
        case "produceResource": {
          const resource = String((action as any).resource ?? "");
          const amount = Number((action as any).amount ?? NaN);
          if (!["berries", "wood", "stone", "fish"].includes(resource)) return { ok: false, error: "invalid resource" };
          if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "invalid amount" };
          return { ok: true };
        }
        case "placeStructure": {
          const structure = String((action as any).structure ?? "");
          if (!structure) return { ok: false, error: "missing structure" };
          const at = (action as any).at;
          if (at && (!isInt(at.x) || !isInt(at.y))) return { ok: false, error: "invalid at" };
          return { ok: true };
        }
        case "work": {
          const venueId = String((action as any).venueId ?? "");
          if (!venueId) return { ok: false, error: "missing venueId" };
          return { ok: true };
        }
        case "buy":
        case "sell": {
          const venueId = String((action as any).venueId ?? "");
          const item = String((action as any).item ?? "");
          const quantity = Number((action as any).quantity ?? NaN);
          if (!venueId) return { ok: false, error: "missing venueId" };
          if (!item) return { ok: false, error: "missing item" };
          if (!Number.isFinite(quantity) || quantity <= 0) return { ok: false, error: "invalid quantity" };
          return { ok: true };
        }
        case "leisure": {
          const activity = String((action as any).activity ?? "");
          if (!activity.trim()) return { ok: false, error: "missing activity" };
          const withAgentId = (action as any).withAgentId;
          if (withAgentId != null && typeof withAgentId !== "string") return { ok: false, error: "invalid withAgentId" };
          return { ok: true };
        }
        default:
          return { ok: false, error: "unknown action" };
      }
    };

    const results: Array<{ index: number; ok: boolean; error?: string }> = [];
    const accepted: AgentAction[] = [];
    let queued = 0;
    actions.forEach((action, index) => {
      const safeAction = { ...action, agentId: bot.id } as AgentAction;
      const verdict = validate(safeAction);
      if (!verdict.ok) {
        results.push({ index, ok: false, error: verdict.error });
        return;
      }
      enqueueAction(safeAction);
      accepted.push(safeAction);
      queued += 1;
      results.push({ index, ok: true });
    });
    sendBotActionEvent(bot.id, accepted);
    res.json({ ok: true, queued, results });
  });

  app.post("/bots/:id/say", botsRouteGuard, (req, res) => {
    const bot = botRegistry.get(req.params.id);
    if (!bot) {
      res.status(404).json({ ok: false, error: "bot not found" });
      return;
    }
    if (!verifySignedRequest(req as SignedRequest, bot)) {
      res.status(401).json({ ok: false, error: "invalid signature" });
      return;
    }
    if (!botLimiter.consume(bot.id, 2)) {
      res.status(429).json({ ok: false, error: "rate limited" });
      return;
    }
    const body = req.body as BotSayRequest;
    enqueueAction({
      type: "talk",
      agentId: bot.id,
      text: body.text,
      ts: Date.now()
    });
    sendBotActionEvent(bot.id, [
      {
        type: "talk",
        agentId: bot.id,
        text: body.text,
        ts: Date.now()
      } as AgentAction
    ]);
    res.json({ ok: true });
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // eslint-disable-next-line no-console
    console.error("[http] unhandled route error", err);
    if (res.headersSent) return;
    res.status(500).json({ ok: false, error: "internal error" });
  });

  app.listen(config.port, () => {
    console.log(`[worker] listening on :${config.port}`);
  });
};

process.on("unhandledRejection", (err) => {
  // eslint-disable-next-line no-console
  console.error("[process] unhandledRejection", err);
});

process.on("uncaughtException", (err) => {
  // eslint-disable-next-line no-console
  console.error("[process] uncaughtException", err);
});

const startWithRetry = async () => {
  let attempt = 0;
  for (;;) {
    try {
      await bootstrap();
      return;
    } catch (err) {
      attempt += 1;
      // eslint-disable-next-line no-console
      console.error(`[worker] bootstrap failed (attempt ${attempt})`, err);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
};

void startWithRetry();
