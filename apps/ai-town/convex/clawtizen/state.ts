import { v } from 'convex/values';
import { internalMutation, internalQuery } from '../_generated/server';
import { economySettings, applyItemEffects, getVenueById } from './economy';
import { internal } from '../_generated/api';

const defaultStats = () => ({
  hunger: 30,
  energy: 60,
  mood: 55,
  reputation: 1,
});

const defaultInventory = () => ({
  berries: 0,
  wood: 0,
  stone: 0,
  fish: 0,
});

const clamp = (value: number, min = 0, max = 100) => Math.max(min, Math.min(max, value));

function makeTradeId() {
  return Math.random().toString(36).slice(2, 10);
}

const TOWN_TREASURY_ACCOUNT_ID = 'town';
const TOWN_TREASURY_INITIAL_BALANCE = Number(process.env.TOWN_TREASURY_INITIAL_BALANCE ?? 800);
const TOWN_TREASURY_CHAIN_WALLET = (process.env.TOWN_CHAIN_WALLET ?? '').trim() || undefined;

async function ensureTownTreasury(ctx: any) {
  const existing = await ctx.db
    .query('clawtizenTreasury')
    .withIndex('accountId', (q: any) => q.eq('accountId', TOWN_TREASURY_ACCOUNT_ID))
    .unique();
  if (existing) return existing;
  const now = Date.now();
  const treasuryId = await ctx.db.insert('clawtizenTreasury', {
    accountId: TOWN_TREASURY_ACCOUNT_ID,
    balance: Math.max(0, TOWN_TREASURY_INITIAL_BALANCE),
    currency: economySettings.currency,
    chainWallet: TOWN_TREASURY_CHAIN_WALLET,
    updatedAt: now,
  });
  return await ctx.db.get(treasuryId);
}

function deriveRelationStatus(relation: { affinity: number; romance: number; trust: number }) {
  if (relation.romance >= 75) return 'dating';
  if (relation.romance >= 55) return 'crush';
  if (relation.affinity >= 75) return 'close';
  if (relation.affinity >= 60) return 'friend';
  if (relation.affinity <= 30) return 'awkward';
  return 'neutral';
}

function ensureRelation(
  relations: Array<{
    targetId: string;
    affinity: number;
    romance: number;
    trust: number;
    status?: string;
    lastInteractionAt?: number;
  }>,
  targetId: string,
) {
  const existing = relations.find((r) => r.targetId === targetId);
  if (existing) return existing;
  const relation = {
    targetId,
    affinity: 50,
    romance: 0,
    trust: 50,
    lastInteractionAt: 0,
    status: 'neutral',
  };
  relations.push(relation);
  return relation;
}

function relationDeltas(intent?: string) {
  switch (intent) {
    case 'flirt':
      return { affinity: 4, romance: 6, trust: 1 };
    case 'date':
      return { affinity: 6, romance: 8, trust: 2 };
    case 'care':
    case 'support':
      return { affinity: 4, romance: 1, trust: 6 };
    case 'gossip':
      return { affinity: 2, romance: 0, trust: -2 };
    case 'work':
      return { affinity: 2, romance: 0, trust: 3 };
    case 'chat':
    default:
      return { affinity: 2, romance: 0, trust: 1 };
  }
}

export const getAgentState = internalQuery({
  args: { agentId: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', args.agentId))
      .unique();
  },
});

export const getPlayerNames = internalQuery({
  args: { worldId: v.id('worlds') },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId))
      .collect();
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.playerId, row.name);
    }
    return Array.from(map.entries());
  },
});

export const ensureAgentState = internalMutation({
  args: {
    worldId: v.id('worlds'),
    agentId: v.string(),
    playerId: v.string(),
  },
  handler: async (ctx, args) => {
    const planCadenceMs = Number(process.env.PLAN_CADENCE_MS) || 60_000;
    await ensureTownTreasury(ctx);
    const existing = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', args.agentId))
      .unique();
    if (existing) {
      const patch: Partial<{
        wage: number;
        balance: number;
        planCadenceMs: number;
        planNextAt: number;
        updatedAt: number;
      }> = {};
      if (
        (!Number.isFinite(existing.wage) || existing.wage <= 0) &&
        economySettings.wagePerCycle > 0
      ) {
        patch.wage = economySettings.wagePerCycle;
      }
      if (!Number.isFinite(existing.balance) || existing.balance < 0) {
        patch.balance = Math.max(0, Number(existing.balance) || 0);
      }
      if (!Number.isFinite(existing.planCadenceMs) || existing.planCadenceMs <= 0) {
        patch.planCadenceMs = planCadenceMs;
        patch.planNextAt = Date.now() + planCadenceMs;
      }
      if (Object.keys(patch).length > 0) {
        patch.updatedAt = Date.now();
        await ctx.db.patch(existing._id, patch);
        const refreshed = await ctx.db.get(existing._id);
        if (refreshed) return refreshed;
      }
      return existing;
    }

    const agentDescription = await ctx.db
      .query('agentDescriptions')
      .withIndex('worldId', (q) =>
        q.eq('worldId', args.worldId).eq('agentId', args.agentId),
      )
      .unique();
    const playerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) =>
        q.eq('worldId', args.worldId).eq('playerId', args.playerId),
      )
      .unique();

    const name = playerDescription?.name ?? args.agentId;
    const persona = agentDescription?.identity ?? '';
    const plan = agentDescription?.plan ?? '';
    const now = Date.now();
    const record = {
      agentId: args.agentId,
      name,
      persona,
      stats: defaultStats(),
      inventory: defaultInventory(),
      balance: economySettings.faucet,
      wage: economySettings.wagePerCycle,
      relationships: [],
      isExternal: false,
      lastActionAt: 0,
      plan,
      planCycle: 0,
      planNextAt: now + planCadenceMs,
      planCadenceMs,
      updatedAt: now,
    };
    const createdId = await ctx.db.insert('clawtizenAgents', record);
    const created = await ctx.db.get(createdId);
    if (!created) {
      throw new Error(`Failed to create clawtizen agent state: ${args.agentId}`);
    }
    return created;
  },
});

export const advanceAgentState = internalMutation({
  args: {
    agentId: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', args.agentId))
      .unique();
    if (!agent) return null;
    const stats = { ...agent.stats };
    stats.hunger = clamp(stats.hunger + 1);
    stats.energy = clamp(stats.energy - 1);
    stats.mood = clamp(stats.mood + (Math.random() < 0.5 ? -1 : 1));
    await ctx.db.patch(agent._id, { stats, updatedAt: args.now });
    return stats;
  },
});

export const recordEvent = internalMutation({
  args: {
    ts: v.number(),
    type: v.string(),
    agentId: v.optional(v.string()),
    traceId: v.optional(v.string()),
    payload: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert('clawtizenEvents', args);
  },
});

export const applyBridgeBalance = internalMutation({
  args: {
    worldId: v.id('worlds'),
    agentId: v.string(),
    balance: v.number(),
    delta: v.optional(v.number()),
    reason: v.optional(v.string()),
    currency: v.optional(v.string()),
    traceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', args.agentId))
      .unique();
    let agent = existing;
    if (!agent) {
      const world = await ctx.db.get(args.worldId);
      const worldAgent = world?.agents.find((entry: any) => entry.id === args.agentId);
      if (worldAgent) {
        agent = await ctx.runMutation(internal.clawtizen.state.ensureAgentState, {
          worldId: args.worldId,
          agentId: args.agentId,
          playerId: worldAgent.playerId,
        });
      }
    }
    if (!agent) return;
    await ctx.db.patch(agent._id, { balance: args.balance, updatedAt: Date.now() });
    await ctx.runMutation(internal.clawtizen.state.recordEvent, {
      ts: Date.now(),
      type: 'BalanceChanged',
      agentId: args.agentId,
      traceId: args.traceId,
      payload: {
        delta: args.delta ?? args.balance - agent.balance,
        balance: args.balance,
        reason: args.reason ?? 'bridge',
        currency: args.currency ?? economySettings.currency,
      },
    });
  },
});

export const applyAction = internalMutation({
  args: {
    worldId: v.id('worlds'),
    action: v.any(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const action = args.action as {
      type: string;
      agentId: string;
      to?: { x: number; y: number };
      text?: string;
      toAgentId?: string;
      intent?: string;
      thought?: string;
      activity?: string;
      withAgentId?: string;
      side?: 'buy' | 'sell';
      venueId?: string;
      item?: string;
      quantity?: number;
      unitPrice?: number;
      resource?: 'berries' | 'wood' | 'stone' | 'fish';
      amount?: number;
    };
    if (!action || !action.agentId) return;
    const agent = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', action.agentId))
      .unique();
    if (!agent) return;

    const stats = { ...agent.stats };
    const inventory = { ...agent.inventory };
    let balance = agent.balance;
    let updated = false;

    const now = args.now;
    const record = (type: string, payload: any) =>
      ctx.runMutation(internal.clawtizen.state.recordEvent, {
        ts: now,
        type,
        agentId: action.agentId,
        payload,
      });

    if (action.type !== 'think' && action.thought && typeof action.thought === 'string') {
      await record('AgentThought', { thought: action.thought });
    }

    switch (action.type) {
      case 'think':
        if (action.thought) {
          await record('AgentThought', { thought: action.thought });
        }
        break;
      case 'talk':
        await record('AgentSpoke', {
          text: action.text ?? '',
          toAgentId: action.toAgentId,
          intent: action.intent,
        });
        if (action.toAgentId) {
          const other = await ctx.db
            .query('clawtizenAgents')
            .withIndex('agentId', (q) => q.eq('agentId', action.toAgentId!))
            .unique();
          if (other) {
            const relations = [...agent.relationships];
            const otherRelations = [...other.relationships];
            const deltas = relationDeltas(action.intent);
            const relation = ensureRelation(relations, action.toAgentId!);
            relation.affinity = clamp(relation.affinity + deltas.affinity);
            relation.romance = clamp(relation.romance + deltas.romance);
            relation.trust = clamp(relation.trust + deltas.trust);
            relation.lastInteractionAt = now;
            relation.status = deriveRelationStatus(relation);

            const reverse = ensureRelation(otherRelations, action.agentId);
            reverse.affinity = clamp(reverse.affinity + Math.round(deltas.affinity * 0.6));
            reverse.romance = clamp(reverse.romance + Math.round(deltas.romance * 0.6));
            reverse.trust = clamp(reverse.trust + Math.round(deltas.trust * 0.6));
            reverse.lastInteractionAt = now;
            reverse.status = deriveRelationStatus(reverse);

            await ctx.db.patch(agent._id, { relationships: relations });
            await ctx.db.patch(other._id, { relationships: otherRelations });
            await record('RelationChanged', {
              targetId: action.toAgentId,
              affinity: relation.affinity,
              romance: relation.romance,
              trust: relation.trust,
              status: relation.status,
              reason: action.intent ?? 'chat',
            });
          }
        }
        break;
      case 'leisure': {
        const activity = action.activity ?? '';
        const effects = (() => {
          if (activity.includes('瑜伽') || activity.includes('运动') || activity.includes('健身')) {
            return { moodDelta: 4, energyDelta: -6 };
          }
          if (activity.includes('做饭') || activity.includes('看书') || activity.includes('听音乐')) {
            return { moodDelta: 3, energyDelta: -2 };
          }
          if (activity.includes('发呆') || activity.includes('休息')) {
            return { moodDelta: 2, energyDelta: 6 };
          }
          if (activity.includes('看电影') || activity.includes('散步')) {
            return { moodDelta: 4, energyDelta: -3 };
          }
          return { moodDelta: 2, energyDelta: 0 };
        })();
        stats.mood = clamp(stats.mood + effects.moodDelta);
        stats.energy = clamp(stats.energy + effects.energyDelta);
        updated = true;
        await record('LeisureActivity', {
          activity,
          withAgentId: action.withAgentId,
          ...effects,
        });
        if (action.withAgentId) {
          const other = await ctx.db
            .query('clawtizenAgents')
            .withIndex('agentId', (q) => q.eq('agentId', action.withAgentId!))
            .unique();
          if (other) {
            const relations = [...agent.relationships];
            const otherRelations = [...other.relationships];
            const relation = ensureRelation(relations, action.withAgentId!);
            relation.affinity = clamp(relation.affinity + 4);
            relation.romance = clamp(relation.romance + 2);
            relation.trust = clamp(relation.trust + 2);
            relation.lastInteractionAt = now;
            relation.status = deriveRelationStatus(relation);

            const reverse = ensureRelation(otherRelations, action.agentId);
            reverse.affinity = clamp(reverse.affinity + 2);
            reverse.romance = clamp(reverse.romance + 1);
            reverse.trust = clamp(reverse.trust + 1);
            reverse.lastInteractionAt = now;
            reverse.status = deriveRelationStatus(reverse);

            await ctx.db.patch(agent._id, { relationships: relations });
            await ctx.db.patch(other._id, { relationships: otherRelations });
            await record('RelationChanged', {
              targetId: action.withAgentId,
              affinity: relation.affinity,
              romance: relation.romance,
              trust: relation.trust,
              status: relation.status,
              reason: 'leisure',
            });
          }
        }
        break;
      }
      case 'consumeResource': {
        const resource = action.resource;
        if (!resource) break;
        inventory[resource] = (inventory[resource] || 0) + 1;
        stats.hunger = clamp(stats.hunger - 20);
        updated = true;
        await record('ResourceChanged', {
          resource,
          delta: 1,
          amount: inventory[resource],
        });
        break;
      }
      case 'produceResource': {
        const resource = action.resource;
        if (!resource) break;
        const amount = Math.max(1, Math.floor(action.amount ?? 1));
        inventory[resource] = (inventory[resource] || 0) + amount;
        updated = true;
        await record('ResourceChanged', {
          resource,
          delta: amount,
          amount: inventory[resource],
        });
        break;
      }
      case 'work': {
        const venue = action.venueId ? getVenueById(action.venueId) : undefined;
        const reward = economySettings.workReward;
        const treasury = await ensureTownTreasury(ctx);
        if (!treasury || treasury.balance < reward) {
          await record('TradeRejected', {
            kind: 'work',
            reason: 'town_treasury_insufficient',
            required: reward,
            currency: economySettings.currency,
          });
          break;
        }
        balance = Math.max(0, balance + reward);
        stats.energy = clamp(stats.energy - 4);
        stats.mood = clamp(stats.mood + 2);
        updated = true;
        await ctx.db.patch(treasury._id, {
          balance: Math.max(0, treasury.balance - reward),
          updatedAt: now,
        });
        await record('BalanceChanged', {
          delta: reward,
          balance,
          reason: 'work',
          currency: economySettings.currency,
        });
        const tradeId = makeTradeId();
        await ctx.db.insert('clawtizenTrades', {
          tradeId,
          kind: 'work',
          payerId: venue?.id ?? 'townhall',
          payeeId: action.agentId,
          item: 'work',
          quantity: 1,
          unitPrice: reward,
          total: reward,
          currency: economySettings.currency,
          sceneId: venue?.sceneId ?? 'town',
          status: 'settled',
          provider: 'local',
          receiptId: undefined,
          updatedAt: now,
        });
        await record('TradeExecuted', {
          tradeId,
          kind: 'work',
          payerId: venue?.id ?? 'townhall',
          payeeId: action.agentId,
          item: 'work',
          quantity: 1,
          unitPrice: reward,
          total: reward,
          currency: economySettings.currency,
          sceneId: venue?.sceneId ?? 'town',
          status: 'settled',
          provider: 'local',
        });
        break;
      }
      case 'buy': {
        if (!action.venueId || !action.item) break;
        const venue = getVenueById(action.venueId);
        const price = venue?.menu?.[action.item];
        if (!venue || !price) break;
        const qty = Math.max(1, action.quantity || 1);
        const total = price * qty;
        if (balance < total) break;
        balance -= total;
        const treasury = await ensureTownTreasury(ctx);
        if (treasury) {
          await ctx.db.patch(treasury._id, {
            balance: Math.max(0, treasury.balance + total),
            updatedAt: now,
          });
        }
        if (['berries', 'wood', 'stone', 'fish'].includes(action.item)) {
          const resource = action.item as keyof typeof inventory;
          inventory[resource] = (inventory[resource] || 0) + qty;
        } else {
          applyItemEffects(stats, action.item);
        }
        updated = true;
        await record('BalanceChanged', {
          delta: -total,
          balance,
          reason: 'buy',
          currency: economySettings.currency,
        });
        const tradeId = makeTradeId();
        await ctx.db.insert('clawtizenTrades', {
          tradeId,
          kind: 'buy',
          payerId: action.agentId,
          payeeId: venue.id,
          item: action.item,
          quantity: qty,
          unitPrice: price,
          total,
          currency: economySettings.currency,
          sceneId: venue.sceneId,
          status: 'settled',
          provider: 'local',
          receiptId: undefined,
          updatedAt: now,
        });
        await record('TradeExecuted', {
          tradeId,
          kind: 'buy',
          payerId: action.agentId,
          payeeId: venue.id,
          item: action.item,
          quantity: qty,
          unitPrice: price,
          total,
          currency: economySettings.currency,
          sceneId: venue.sceneId,
          status: 'settled',
          provider: 'local',
        });
        break;
      }
      case 'sell': {
        if (!action.venueId || !action.item) break;
        const venue = getVenueById(action.venueId);
        if (!venue) break;
        const resource = action.item as keyof typeof inventory;
        const price = economySettings.resourcePrices[resource] ?? 0;
        const qty = Math.max(1, action.quantity || 1);
        if ((inventory[resource] || 0) < qty) break;
        const total = price * qty;
        const treasury = await ensureTownTreasury(ctx);
        if (!treasury || treasury.balance < total) {
          await record('TradeRejected', {
            kind: 'sell',
            reason: 'town_treasury_insufficient',
            required: total,
            currency: economySettings.currency,
          });
          break;
        }
        inventory[resource] -= qty;
        balance += total;
        updated = true;
        await ctx.db.patch(treasury._id, {
          balance: Math.max(0, treasury.balance - total),
          updatedAt: now,
        });
        await record('BalanceChanged', {
          delta: total,
          balance,
          reason: 'sell',
          currency: economySettings.currency,
        });
        const tradeId = makeTradeId();
        await ctx.db.insert('clawtizenTrades', {
          tradeId,
          kind: 'sell',
          payerId: venue.id,
          payeeId: action.agentId,
          item: resource,
          quantity: qty,
          unitPrice: price,
          total,
          currency: economySettings.currency,
          sceneId: venue.sceneId,
          status: 'settled',
          provider: 'local',
          receiptId: undefined,
          updatedAt: now,
        });
        await record('TradeExecuted', {
          tradeId,
          kind: 'sell',
          payerId: venue.id,
          payeeId: action.agentId,
          item: resource,
          quantity: qty,
          unitPrice: price,
          total,
          currency: economySettings.currency,
          sceneId: venue.sceneId,
          status: 'settled',
          provider: 'local',
        });
        break;
      }
      case 'trade': {
        const counterpartyId = action.withAgentId;
        const item = action.item as keyof typeof inventory;
        const side = action.side === 'buy' ? 'buy' : 'sell';
        const qty = Math.max(1, Math.floor(action.quantity || 1));
        const suggestedPrice = Number(action.unitPrice ?? economySettings.resourcePrices[item] ?? 1);
        const unitPrice = Math.max(1, Number.isFinite(suggestedPrice) ? suggestedPrice : 1);
        if (!counterpartyId || !['berries', 'wood', 'stone', 'fish'].includes(String(item))) break;
        const counterparty = await ctx.db
          .query('clawtizenAgents')
          .withIndex('agentId', (q) => q.eq('agentId', counterpartyId))
          .unique();
        if (!counterparty) break;
        const total = unitPrice * qty;
        const counterInventory = { ...counterparty.inventory };
        let counterBalance = counterparty.balance;
        const actorIsSeller = side === 'sell';
        const sellerId = actorIsSeller ? action.agentId : counterpartyId;
        const buyerId = actorIsSeller ? counterpartyId : action.agentId;
        if (actorIsSeller) {
          if ((inventory[item] || 0) < qty || counterBalance < total) break;
          inventory[item] -= qty;
          counterInventory[item] = (counterInventory[item] || 0) + qty;
          balance += total;
          counterBalance = Math.max(0, counterBalance - total);
        } else {
          if ((counterInventory[item] || 0) < qty || balance < total) break;
          counterInventory[item] -= qty;
          inventory[item] = (inventory[item] || 0) + qty;
          balance = Math.max(0, balance - total);
          counterBalance += total;
        }
        updated = true;
        await ctx.db.patch(counterparty._id, {
          inventory: counterInventory,
          balance: counterBalance,
          lastActionAt: now,
          updatedAt: now,
        });
        const tradeId = makeTradeId();
        await ctx.db.insert('clawtizenTrades', {
          tradeId,
          kind: 'p2p',
          payerId: buyerId,
          payeeId: sellerId,
          item: String(item),
          quantity: qty,
          unitPrice,
          total,
          currency: economySettings.currency,
          sceneId: 'town',
          status: 'settled',
          provider: 'local',
          receiptId: undefined,
          updatedAt: now,
        });
        await record('TradeExecuted', {
          tradeId,
          kind: 'p2p',
          payerId: buyerId,
          payeeId: sellerId,
          item: String(item),
          quantity: qty,
          unitPrice,
          total,
          currency: economySettings.currency,
          sceneId: 'town',
          status: 'settled',
          provider: 'local',
        });
        break;
      }
      default:
        break;
    }

    if (updated) {
      await ctx.db.patch(agent._id, {
        stats,
        inventory,
        balance,
        lastActionAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch(agent._id, { lastActionAt: now, updatedAt: now });
    }
  },
});

export const updatePlan = internalMutation({
  args: {
    worldId: v.id('worlds'),
    agentId: v.string(),
    plan: v.string(),
    cycle: v.number(),
    nextAt: v.number(),
    cadenceMs: v.number(),
  },
  handler: async (ctx, args) => {
    const agent = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', args.agentId))
      .unique();
    if (agent) {
      await ctx.db.patch(agent._id, {
        plan: args.plan,
        planCycle: args.cycle,
        planNextAt: args.nextAt,
        planCadenceMs: args.cadenceMs,
        updatedAt: Date.now(),
      });
    }
    const description = await ctx.db
      .query('agentDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('agentId', args.agentId))
      .unique();
    if (description) {
      await ctx.db.patch(description._id, { plan: args.plan });
    }
  },
});
