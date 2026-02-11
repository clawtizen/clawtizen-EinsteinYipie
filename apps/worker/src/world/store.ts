import { EventEmitter } from "node:events";
import type {
  Agent,
  AgentAction,
  AgentMovedEvent,
  AgentSpokeEvent,
  AgentThoughtEvent,
  BalanceChangedEvent,
  Chunk,
  ChunkCreatedEvent,
  LeisureActivityEvent,
  PlanCycleEvent,
  PlanUpdatedEvent,
  RelationChangedEvent,
  ResourceChangedEvent,
  TradeExecutedEvent,
  SettlementRequestedEvent,
  SettlementFinalizedEvent,
  X402ReceiptEvent,
  Tile,
  TileChangedEvent,
  TxConfirmedEvent,
  WorldEvent,
  WorldState
} from "@clawtizen/shared";
import { nanoid } from "nanoid";
import { generateChunk } from "./generator.js";
import type { WorldPersistence } from "../db/persistence.js";
import { applyItemEffects, economySettings, getVenueById } from "./economy.js";
import type { SettlementProvider, SettlementReceipt, SettlementRequest } from "../payments/types.js";
import { config } from "../config.js";

export interface WorldStoreOptions {
  chunkSize: number;
  seed: number;
  maxEventBuffer: number;
  persistence: WorldPersistence;
  planCadenceMs: number;
  settlementProvider?: SettlementProvider;
}

interface InternalState {
  version: number;
  seed: number;
  chunkSize: number;
  chunks: Map<string, Chunk>;
  agents: Map<string, Agent>;
  eventCursor: number;
  planCycle: number;
  planNextAt: number;
  planCadenceMs: number;
  createdAt: number;
  updatedAt: number;
}

export class WorldStore {
  private readonly options: WorldStoreOptions;
  private readonly emitter = new EventEmitter();
  private readonly persistence: WorldPersistence;
  private readonly settlementProvider?: SettlementProvider;
  private state: InternalState;
  private eventBuffer: WorldEvent[] = [];
  private saveScheduled = false;
  private readonly allowedStructures = new Set([
    "fence",
    "fenceTall",
    "fenceWide",
    "boulder",
    "boulder2",
    "shrub",
    "bush",
    "berriesPatch",
    "marker",
    "portal"
  ]);

  constructor(options: WorldStoreOptions) {
    this.options = options;
    this.persistence = options.persistence;
    this.state = {
      version: 1,
      seed: options.seed,
      chunkSize: options.chunkSize,
      chunks: new Map(),
      agents: new Map(),
      eventCursor: 0,
      planCycle: 0,
      planNextAt: Date.now() + options.planCadenceMs,
      planCadenceMs: options.planCadenceMs,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    this.settlementProvider = options.settlementProvider;
  }

  async init(initialAgents: Agent[] = []): Promise<void> {
    await this.persistence.init();
    const existing = await this.persistence.loadWorld();
    if (existing) {
      this.hydrate(existing);
      const recentEvents = await this.persistence.loadRecentEvents(this.options.maxEventBuffer);
      this.eventBuffer = recentEvents;
    } else {
      this.state.chunks.set("0,0", generateChunk(this.state.seed, this.state.chunkSize, 0, 0));
      initialAgents.forEach((agent) => this.state.agents.set(agent.id, this.normalizeAgent(agent)));
      this.state.createdAt = Date.now();
      this.state.updatedAt = Date.now();
      await this.persist();
    }
  }

  onEvent(listener: (event: WorldEvent) => void): () => void {
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }

  getState(): WorldState {
    return {
      version: this.state.version,
      seed: this.state.seed,
      chunkSize: this.state.chunkSize,
      chunks: Array.from(this.state.chunks.values()),
      agents: Array.from(this.state.agents.values()),
      eventCursor: this.state.eventCursor,
      planCycle: this.state.planCycle,
      planNextAt: this.state.planNextAt,
      planCadenceMs: this.state.planCadenceMs,
      createdAt: this.state.createdAt,
      updatedAt: this.state.updatedAt
    };
  }

  getAgent(agentId: string): Agent | undefined {
    return this.state.agents.get(agentId);
  }

  listAgents(): Agent[] {
    return Array.from(this.state.agents.values());
  }

  upsertAgent(agent: Agent): void {
    this.state.agents.set(agent.id, this.normalizeAgent(agent));
    this.state.updatedAt = Date.now();
    this.scheduleSave();
  }

  ensureChunkAt(x: number, y: number): Chunk {
    const { chunkSize } = this.state;
    const cx = Math.floor(x / chunkSize);
    const cy = Math.floor(y / chunkSize);
    const key = `${cx},${cy}`;
    const existing = this.state.chunks.get(key);
    if (existing) return existing;
    const chunk = generateChunk(this.state.seed, chunkSize, cx, cy);
    this.state.chunks.set(key, chunk);
    const event: ChunkCreatedEvent = {
      id: 0,
      type: "ChunkCreated",
      ts: Date.now(),
      chunk
    };
    this.appendEvent(event);
    return chunk;
  }

  getTileAt(x: number, y: number): Tile {
    const chunk = this.ensureChunkAt(x, y);
    const { chunkSize } = this.state;
    const localX = ((x % chunkSize) + chunkSize) % chunkSize;
    const localY = ((y % chunkSize) + chunkSize) % chunkSize;
    const idx = localY * chunkSize + localX;
    return chunk.tiles[idx];
  }

  setTileAt(x: number, y: number, tile: Tile): void {
    const chunk = this.ensureChunkAt(x, y);
    const { chunkSize } = this.state;
    const localX = ((x % chunkSize) + chunkSize) % chunkSize;
    const localY = ((y % chunkSize) + chunkSize) % chunkSize;
    const idx = localY * chunkSize + localX;
    chunk.tiles[idx] = tile;
    const event: TileChangedEvent = {
      id: 0,
      type: "TileChanged",
      ts: Date.now(),
      x,
      y,
      tile
    };
    this.appendEvent(event);
  }

  moveAgent(agentId: string, to: { x: number; y: number }): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    const tile = this.getTileAt(to.x, to.y);
    if (tile.terrain === "water") return false;
    const from = { x: agent.x, y: agent.y };
    agent.x = to.x;
    agent.y = to.y;
    agent.lastActionAt = Date.now();
    this.state.agents.set(agentId, agent);
    const event: AgentMovedEvent = {
      id: 0,
      type: "AgentMoved",
      ts: Date.now(),
      agentId,
      from,
      to
    };
    this.appendEvent(event);
    return true;
  }

  agentSpeak(agentId: string, text: string, model?: string, toAgentId?: string, intent?: string): void {
    const agent = this.state.agents.get(agentId);
    if (!agent) return;
    const memory = `${new Date().toISOString()}: ${text}`;
    agent.memory = [memory, ...agent.memory].slice(0, 12);
    agent.lastActionAt = Date.now();
    this.state.agents.set(agentId, agent);
    const event: AgentSpokeEvent = {
      id: 0,
      type: "AgentSpoke",
      ts: Date.now(),
      agentId,
      text,
      mood: agent.stats.mood,
      toAgentId,
      intent: intent as AgentSpokeEvent["intent"],
      model
    };
    this.appendEvent(event);
    if (toAgentId) {
      const delta = this.intentDeltas(intent ?? "chat");
      this.bumpRelationship(agentId, toAgentId, delta.affinity, delta.romance, delta.trust, intent ?? "chat");
    }
  }

  agentThink(agentId: string, thought: string, model?: string): void {
    const agent = this.state.agents.get(agentId);
    if (!agent) return;
    const memory = `${new Date().toISOString()}: (thought) ${thought}`;
    agent.memory = [memory, ...agent.memory].slice(0, 12);
    this.state.agents.set(agentId, agent);
    const event: AgentThoughtEvent = {
      id: 0,
      type: "AgentThought",
      ts: Date.now(),
      agentId,
      thought,
      mood: agent.stats.mood,
      model
    };
    this.appendEvent(event);
  }

  updatePlan(agentId: string, plan: string, source: "rule" | "llm", cycle: number): void {
    const agent = this.state.agents.get(agentId);
    if (!agent) return;
    agent.plan = {
      cycle,
      text: plan,
      source,
      updatedAt: Date.now()
    };
    this.state.agents.set(agentId, agent);
    const event: PlanUpdatedEvent = {
      id: 0,
      type: "PlanUpdated",
      ts: Date.now(),
      agentId,
      plan,
      source,
      cycle
    };
    this.appendEvent(event);
  }

  setPlanCadence(cycle: number, nextAt: number, cadenceMs: number): void {
    this.state.planCycle = cycle;
    this.state.planNextAt = nextAt;
    this.state.planCadenceMs = cadenceMs;
    const event: PlanCycleEvent = {
      id: 0,
      type: "PlanCycle",
      ts: Date.now(),
      cycle,
      nextAt,
      cadenceMs
    };
    this.appendEvent(event);
  }

  adjustBalance(agentId: string, delta: number, reason: string): void {
    const agent = this.state.agents.get(agentId);
    if (!agent) return;
    agent.balance = Math.max(0, agent.balance + delta);
    this.state.agents.set(agentId, agent);
    const event: BalanceChangedEvent = {
      id: 0,
      type: "BalanceChanged",
      ts: Date.now(),
      agentId,
      delta,
      balance: agent.balance,
      reason,
      currency: economySettings.currency
    };
    this.appendEvent(event);
  }

  recordTrade(event: Omit<TradeExecutedEvent, "id" | "ts" | "type">): void {
    this.appendEvent({
      id: 0,
      type: "TradeExecuted",
      ts: Date.now(),
      ...event
    });
  }

  recordX402Receipt(event: Omit<X402ReceiptEvent, "id" | "ts" | "type">): void {
    this.appendEvent({
      id: 0,
      type: "X402Receipt",
      ts: Date.now(),
      ...event
    });
  }

  peerTrade(buyerId: string, sellerId: string, amount: number, item: string, sceneId = "town"): boolean {
    const buyer = this.state.agents.get(buyerId);
    const seller = this.state.agents.get(sellerId);
    if (!buyer || !seller) return false;
    if (buyer.balance < amount || amount <= 0) return false;
    buyer.balance -= amount;
    seller.balance += amount;
    this.state.agents.set(buyer.id, buyer);
    this.state.agents.set(seller.id, seller);
    this.appendEvent({
      id: 0,
      type: "BalanceChanged",
      ts: Date.now(),
      agentId: buyer.id,
      delta: -amount,
      balance: buyer.balance,
      reason: "peer-trade",
      currency: economySettings.currency
    });
    this.appendEvent({
      id: 0,
      type: "BalanceChanged",
      ts: Date.now(),
      agentId: seller.id,
      delta: amount,
      balance: seller.balance,
      reason: "peer-trade",
      currency: economySettings.currency
    });
    const tradeId = nanoid(12);
    const receipt = this.settleTrade(tradeId, {
      fromId: buyer.id,
      toId: seller.id,
      amount,
      currency: economySettings.currency,
      item,
      sceneId
    });
    this.recordTrade({
      tradeId,
      kind: "peer",
      payerId: buyer.id,
      payeeId: seller.id,
      item,
      quantity: 1,
      unitPrice: amount,
      total: amount,
      currency: economySettings.currency,
      sceneId,
      status: receipt.status === "settled" ? "settled" : "pending",
      provider: receipt.provider,
      receiptId: receipt.receiptId
    });
    return true;
  }

  private settleTrade(tradeId: string, request: SettlementRequest): SettlementReceipt {
    const settlementRequest = this.toSettlementRequest(request);
    if (!this.settlementProvider) {
      return {
        receiptId: nanoid(12),
        provider: "local",
        status: "settled"
      };
    }
    const receiptId = nanoid(12);
    const requested: SettlementRequestedEvent = {
      id: 0,
      type: "SettlementRequested",
      ts: Date.now(),
      tradeId,
      receiptId,
      provider: this.settlementProvider.name,
      amount: settlementRequest.amount,
      currency: settlementRequest.currency,
      item: settlementRequest.item,
      sceneId: settlementRequest.sceneId
    };
    this.appendEvent(requested);

    void this.settlementProvider
      .settle(settlementRequest)
      .then((finalReceipt) => {
        const finalized: SettlementFinalizedEvent = {
          id: 0,
          type: "SettlementFinalized",
          ts: Date.now(),
          tradeId,
          receiptId,
          provider: finalReceipt.provider || this.settlementProvider?.name || "unknown",
          status: finalReceipt.status === "settled" ? "settled" : "failed",
          txHash: finalReceipt.txHash,
          raw: finalReceipt.raw
        };
        this.appendEvent(finalized);
      })
      .catch((err) => {
        const finalized: SettlementFinalizedEvent = {
          id: 0,
          type: "SettlementFinalized",
          ts: Date.now(),
          tradeId,
          receiptId,
          provider: this.settlementProvider?.name || "unknown",
          status: "failed",
          raw: { error: err instanceof Error ? err.message : String(err) }
        };
        this.appendEvent(finalized);
      });

    return {
      receiptId,
      provider: this.settlementProvider.name,
      status: "pending"
    };
  }

  private toSettlementRequest(request: SettlementRequest): SettlementRequest {
    const usingX402 = this.settlementProvider?.name === "aeon-x402";
    const isCtz = request.currency.toUpperCase() === String(economySettings.currency).toUpperCase();
    if (!usingX402 || !isCtz) return request;

    const asset = config.x402SettlementAsset === "bnb" ? "BNB" : "USDT";
    const ratio = asset === "BNB" ? config.x402CtzPerBnb : config.x402CtzPerUsdt;
    const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
    const converted = Math.max(0, Number((request.amount / safeRatio).toFixed(asset === "BNB" ? 8 : 6)));
    return {
      ...request,
      amount: converted,
      currency: asset,
      meta: {
        ...(request.meta || {}),
        inGameCurrency: request.currency,
        inGameAmount: request.amount,
        ctzPerSettlementUnit: safeRatio
      }
    };
  }

  consumeResource(agentId: string, resource: "berries" | "wood" | "stone" | "fish"): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    const tile = this.getTileAt(agent.x, agent.y);
    if (!tile.resource || tile.resource.type !== resource || tile.resource.amount <= 0) {
      return false;
    }
    tile.resource.amount -= 1;
    agent.inventory[resource] = (agent.inventory[resource] || 0) + 1;
    agent.stats.hunger = Math.max(0, agent.stats.hunger - 20);
    agent.lastActionAt = Date.now();
    this.setTileAt(agent.x, agent.y, tile);
    const event: ResourceChangedEvent = {
      id: 0,
      type: "ResourceChanged",
      ts: Date.now(),
      x: agent.x,
      y: agent.y,
      resource,
      delta: -1,
      amount: tile.resource.amount
    };
    this.appendEvent(event);
    return true;
  }

  produceResource(agentId: string, resource: "berries" | "wood" | "stone" | "fish", amount: number): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    const tile = this.getTileAt(agent.x, agent.y);
    const currentAmount = tile.resource?.amount ?? 0;
    tile.resource = { type: resource, amount: currentAmount + amount };
    this.setTileAt(agent.x, agent.y, tile);
    const event: ResourceChangedEvent = {
      id: 0,
      type: "ResourceChanged",
      ts: Date.now(),
      x: agent.x,
      y: agent.y,
      resource,
      delta: amount,
      amount: tile.resource.amount
    };
    this.appendEvent(event);
    return true;
  }

  placeStructure(
    agentId: string,
    structure: string,
    at?: { x: number; y: number }
  ): boolean {
    const agent = this.state.agents.get(agentId);
    if (!agent) return false;
    if (!this.allowedStructures.has(structure)) return false;
    const pos = at ?? { x: agent.x, y: agent.y };
    const tile = this.getTileAt(pos.x, pos.y);
    if (tile.terrain === "water") return false;
    if (tile.structure) return false;
    tile.structure = structure;
    tile.structureOwnerId = agentId;
    tile.structureBuiltAt = Date.now();
    this.setTileAt(pos.x, pos.y, tile);
    return true;
  }

  applyAction(action: AgentAction): boolean {
    const thought = (action as any)?.thought;
    const model = (action as any)?._meta?.model;
    if (action.type !== "think" && thought && typeof thought === "string") {
      this.agentThink(action.agentId, thought, model);
    }
    switch (action.type) {
      case "move":
        return this.moveAgent(action.agentId, action.to);
      case "talk":
        this.agentSpeak(action.agentId, action.text, model, action.toAgentId, action.intent);
        return true;
      case "think":
        this.agentThink(action.agentId, action.thought, model);
        return true;
      case "consumeResource":
        return this.consumeResource(action.agentId, action.resource);
      case "produceResource":
        return this.produceResource(action.agentId, action.resource, action.amount);
      case "placeStructure":
        return this.placeStructure(action.agentId, action.structure, action.at);
      case "work": {
        const agent = this.state.agents.get(action.agentId);
        if (!agent) return false;
        const venue = getVenueById(action.venueId);
        const reward = economySettings.workReward;
        agent.balance = Math.max(0, agent.balance + reward);
        agent.stats.energy = Math.max(0, agent.stats.energy - 4);
        agent.stats.mood = Math.min(100, agent.stats.mood + 2);
        agent.lastActionAt = Date.now();
        this.state.agents.set(action.agentId, agent);
        this.appendEvent({
          id: 0,
          type: "BalanceChanged",
          ts: Date.now(),
          agentId: action.agentId,
          delta: reward,
          balance: agent.balance,
          reason: "work",
          currency: economySettings.currency
        });
        const tradeId = nanoid(12);
        const receipt = this.settleTrade(tradeId, {
          fromId: venue?.id ?? "townhall",
          toId: agent.id,
          amount: reward,
          currency: economySettings.currency,
          item: "work",
          sceneId: venue?.sceneId ?? "town"
        });
        this.recordTrade({
          tradeId,
          kind: "work",
          payerId: venue?.id ?? "townhall",
          payeeId: agent.id,
          item: "work",
          quantity: 1,
          unitPrice: reward,
          total: reward,
          currency: economySettings.currency,
          sceneId: venue?.sceneId ?? "town",
          status: receipt.status === "settled" ? "settled" : "pending",
          provider: receipt.provider,
          receiptId: receipt.receiptId
        });
        return true;
      }
      case "buy": {
        const agent = this.state.agents.get(action.agentId);
        if (!agent) return false;
        const venue = getVenueById(action.venueId);
        const price = venue?.menu?.[action.item];
        if (!venue || !price) return false;
        const qty = Math.max(1, action.quantity || 1);
        const total = price * qty;
        if (agent.balance < total) return false;
        agent.balance -= total;
        if (["berries", "wood", "stone", "fish"].includes(action.item)) {
          const resource = action.item as "berries" | "wood" | "stone" | "fish";
          agent.inventory[resource] = (agent.inventory[resource] || 0) + qty;
        } else {
          applyItemEffects(agent, action.item);
        }
        agent.lastActionAt = Date.now();
        this.state.agents.set(action.agentId, agent);
        this.appendEvent({
          id: 0,
          type: "BalanceChanged",
          ts: Date.now(),
          agentId: action.agentId,
          delta: -total,
          balance: agent.balance,
          reason: "buy",
          currency: economySettings.currency
        });
        const tradeId = nanoid(12);
        const receipt = this.settleTrade(tradeId, {
          fromId: agent.id,
          toId: venue.id,
          amount: total,
          currency: economySettings.currency,
          item: action.item,
          sceneId: venue.sceneId
        });
        this.recordTrade({
          tradeId,
          kind: "buy",
          payerId: agent.id,
          payeeId: venue.id,
          item: action.item,
          quantity: qty,
          unitPrice: price,
          total,
          currency: economySettings.currency,
          sceneId: venue.sceneId,
          status: receipt.status === "settled" ? "settled" : "pending",
          provider: receipt.provider,
          receiptId: receipt.receiptId
        });
        return true;
      }
      case "sell": {
        const agent = this.state.agents.get(action.agentId);
        if (!agent) return false;
        const venue = getVenueById(action.venueId);
        if (!venue) return false;
        const resource = action.item as "berries" | "wood" | "stone" | "fish";
        const price = economySettings.resourcePrices[resource] ?? 0;
        if (!price) return false;
        const qty = Math.max(1, action.quantity || 1);
        if ((agent.inventory[resource] || 0) < qty) return false;
        agent.inventory[resource] -= qty;
        const total = price * qty;
        agent.balance += total;
        agent.lastActionAt = Date.now();
        this.state.agents.set(action.agentId, agent);
        this.appendEvent({
          id: 0,
          type: "BalanceChanged",
          ts: Date.now(),
          agentId: action.agentId,
          delta: total,
          balance: agent.balance,
          reason: "sell",
          currency: economySettings.currency
        });
        const tradeId = nanoid(12);
        const receipt = this.settleTrade(tradeId, {
          fromId: venue.id,
          toId: agent.id,
          amount: total,
          currency: economySettings.currency,
          item: resource,
          sceneId: venue.sceneId
        });
        this.recordTrade({
          tradeId,
          kind: "sell",
          payerId: venue.id,
          payeeId: agent.id,
          item: resource,
          quantity: qty,
          unitPrice: price,
          total,
          currency: economySettings.currency,
          sceneId: venue.sceneId,
          status: receipt.status === "settled" ? "settled" : "pending",
          provider: receipt.provider,
          receiptId: receipt.receiptId
        });
        return true;
      }
      case "leisure": {
        const agent = this.state.agents.get(action.agentId);
        if (!agent) return false;
        const { moodDelta, energyDelta } = this.applyLeisureEffects(agent, action.activity);
        agent.stats.mood = Math.max(0, Math.min(100, agent.stats.mood + moodDelta));
        agent.stats.energy = Math.max(0, Math.min(100, agent.stats.energy + energyDelta));
        agent.lastActionAt = Date.now();
        this.state.agents.set(action.agentId, agent);
        const event: LeisureActivityEvent = {
          id: 0,
          type: "LeisureActivity",
          ts: Date.now(),
          agentId: action.agentId,
          activity: action.activity,
          withAgentId: action.withAgentId,
          moodDelta,
          energyDelta
        };
        this.appendEvent(event);
        if (action.withAgentId) {
          this.bumpRelationship(action.agentId, action.withAgentId, 4, 2, 2, "leisure");
        }
        return true;
      }
      default:
        return false;
    }
  }

  applyTip(agentId: string, from: string, amount: string, txHash: string): void {
    const agent = this.state.agents.get(agentId);
    if (agent) {
      agent.stats.reputation += 1;
      agent.stats.energy = Math.min(100, agent.stats.energy + 10);
      agent.stats.mood = Math.min(100, agent.stats.mood + 5);
      this.state.agents.set(agentId, agent);
    }
    const event: TxConfirmedEvent = {
      id: 0,
      type: "TxConfirmed",
      ts: Date.now(),
      agentId,
      from,
      amount,
      txHash
    };
    this.appendEvent(event);
  }

  getEventsSince(cursor: number): WorldEvent[] {
    if (cursor <= 0) return [...this.eventBuffer];
    return this.eventBuffer.filter((event) => event.id > cursor);
  }

  appendEvent(event: WorldEvent): void {
    const nextId = this.state.eventCursor + 1;
    const payload = { ...event, id: nextId } as WorldEvent;
    this.state.eventCursor = nextId;
    this.state.updatedAt = Date.now();
    this.eventBuffer.push(payload);
    if (this.eventBuffer.length > this.options.maxEventBuffer) {
      this.eventBuffer.shift();
    }
    this.emitter.emit("event", payload);
    void this.persistence.appendEvent(payload);
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveScheduled) return;
    this.saveScheduled = true;
    setTimeout(() => {
      this.saveScheduled = false;
      void this.persist();
    }, 500);
  }

  private async persist(): Promise<void> {
    const payload = this.getState();
    try {
      await this.persistence.saveWorld(payload);
    } catch (err) {
      // Persistence failures shouldn't crash the world loop; surface and retry on next tick.
      // eslint-disable-next-line no-console
      console.error("[world] persist failed", err);
    }
  }

  private hydrate(state: WorldState): void {
    const cadenceMs = state.planCadenceMs ?? this.state.planCadenceMs;
    const nextAt = state.planNextAt && state.planNextAt > Date.now() ? state.planNextAt : Date.now() + cadenceMs;
    this.state = {
      version: state.version,
      seed: state.seed,
      chunkSize: state.chunkSize,
      chunks: new Map(state.chunks.map((chunk) => [chunk.id, chunk])),
      agents: new Map(state.agents.map((agent) => [agent.id, this.normalizeAgent(agent)])),
      eventCursor: state.eventCursor,
      planCycle: state.planCycle ?? 0,
      planNextAt: nextAt,
      planCadenceMs: cadenceMs,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt
    };
  }

  private intentDeltas(intent: string): { affinity: number; romance: number; trust: number } {
    switch (intent) {
      case "flirt":
        return { affinity: 4, romance: 6, trust: 1 };
      case "date":
        return { affinity: 6, romance: 8, trust: 2 };
      case "care":
      case "support":
        return { affinity: 4, romance: 1, trust: 6 };
      case "gossip":
        return { affinity: 2, romance: 0, trust: -2 };
      case "work":
        return { affinity: 2, romance: 0, trust: 3 };
      case "chat":
      default:
        return { affinity: 2, romance: 0, trust: 1 };
    }
  }

  private bumpRelationship(
    agentId: string,
    targetId: string,
    affinityDelta: number,
    romanceDelta: number,
    trustDelta: number,
    reason: string
  ): void {
    if (agentId === targetId) return;
    const agent = this.state.agents.get(agentId);
    const target = this.state.agents.get(targetId);
    if (!agent || !target) return;
    const relation = this.ensureRelation(agent, targetId);
    relation.affinity = this.clampRelation(relation.affinity + affinityDelta);
    relation.romance = this.clampRelation(relation.romance + romanceDelta);
    relation.trust = this.clampRelation(relation.trust + trustDelta);
    relation.lastInteractionAt = Date.now();
    relation.status = this.deriveRelationStatus(relation);
    agent.relationships = agent.relationships ?? {};
    agent.relationships[targetId] = relation;
    this.state.agents.set(agentId, agent);
    const event: RelationChangedEvent = {
      id: 0,
      type: "RelationChanged",
      ts: Date.now(),
      agentId,
      targetId,
      affinity: relation.affinity,
      romance: relation.romance,
      trust: relation.trust,
      status: relation.status,
      reason
    };
    this.appendEvent(event);

    const reverse = this.ensureRelation(target, agentId);
    reverse.affinity = this.clampRelation(reverse.affinity + Math.round(affinityDelta * 0.6));
    reverse.romance = this.clampRelation(reverse.romance + Math.round(romanceDelta * 0.6));
    reverse.trust = this.clampRelation(reverse.trust + Math.round(trustDelta * 0.6));
    reverse.lastInteractionAt = Date.now();
    reverse.status = this.deriveRelationStatus(reverse);
    target.relationships = target.relationships ?? {};
    target.relationships[agentId] = reverse;
    this.state.agents.set(targetId, target);
    this.appendEvent({
      id: 0,
      type: "RelationChanged",
      ts: Date.now(),
      agentId: targetId,
      targetId: agentId,
      affinity: reverse.affinity,
      romance: reverse.romance,
      trust: reverse.trust,
      status: reverse.status,
      reason
    });
  }

  private ensureRelation(agent: Agent, targetId: string) {
    const existing = agent.relationships?.[targetId];
    if (existing) return existing;
    return {
      affinity: 50,
      romance: 0,
      trust: 50,
      lastInteractionAt: 0,
      status: "neutral" as const
    };
  }

  private deriveRelationStatus(relation: { affinity: number; romance: number; trust: number }) {
    if (relation.romance >= 75) return "dating";
    if (relation.romance >= 55) return "crush";
    if (relation.affinity >= 75) return "close";
    if (relation.affinity >= 60) return "friend";
    if (relation.affinity <= 30) return "awkward";
    return "neutral";
  }

  private clampRelation(value: number): number {
    return Math.max(0, Math.min(100, value));
  }

  private applyLeisureEffects(_agent: Agent, activity: string): { moodDelta: number; energyDelta: number } {
    if (activity.includes("瑜伽") || activity.includes("运动") || activity.includes("健身")) {
      return { moodDelta: 4, energyDelta: -6 };
    }
    if (activity.includes("做饭") || activity.includes("看书") || activity.includes("听音乐")) {
      return { moodDelta: 3, energyDelta: -2 };
    }
    if (activity.includes("发呆") || activity.includes("休息")) {
      return { moodDelta: 2, energyDelta: 6 };
    }
    if (activity.includes("看电影") || activity.includes("散步")) {
      return { moodDelta: 4, energyDelta: -3 };
    }
    return { moodDelta: 2, energyDelta: 0 };
  }

  private normalizeAgent(agent: Agent): Agent {
    const inventory = {
      berries: agent.inventory?.berries ?? 0,
      wood: agent.inventory?.wood ?? 0,
      stone: agent.inventory?.stone ?? 0,
      fish: agent.inventory?.fish ?? 0
    } as Agent["inventory"];
    return {
      ...agent,
      inventory,
      balance: Number.isFinite(agent.balance) ? agent.balance : economySettings.faucet,
      wage: Number.isFinite(agent.wage) ? agent.wage : economySettings.wagePerCycle,
      relationships: agent.relationships ?? {}
    };
  }
}
