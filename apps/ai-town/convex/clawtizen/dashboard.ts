import { v } from 'convex/values';
import { query } from '../_generated/server';

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 40;
const BALANCE_EVENT_FETCH_MULTIPLIER = 4;
const TRADE_FETCH_MULTIPLIER = 8;
const BALANCE_FETCH_MULTIPLIER = 6;
const LIVE_WINDOW_MS = 2 * 60 * 60 * 1000;
const TREASURY_DEFAULT_BALANCE = Number(process.env.TOWN_TREASURY_INITIAL_BALANCE ?? 800);
const TREASURY_DEFAULT_CURRENCY = process.env.ECONOMY_CURRENCY || 'CTZ';

export const economySnapshot = query({
  args: { worldId: v.id('worlds') },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    const worldAgentIds = new Set((world?.agents ?? []).map((entry: any) => String(entry.id)));
    const hasWorldAgents = worldAgentIds.size > 0;
    const limit = DEFAULT_LIMIT;
    const cappedLimit = Math.max(1, Math.min(MAX_LIMIT, limit));
    const cutoffTs = Date.now() - LIVE_WINDOW_MS;

    const settlementAsset = (process.env.X402_SETTLEMENT_ASSET || 'usdt').toUpperCase() === 'BNB'
      ? 'BNB'
      : 'USDT';
    const ctzPerSettlementUnitRaw = Number(
      settlementAsset === 'BNB'
        ? process.env.X402_CTZ_PER_BNB ?? '60000'
        : process.env.X402_CTZ_PER_USDT ?? '100',
    );
    const ctzPerSettlementUnit =
      Number.isFinite(ctzPerSettlementUnitRaw) && ctzPerSettlementUnitRaw > 0
        ? ctzPerSettlementUnitRaw
        : settlementAsset === 'BNB'
          ? 60000
          : 100;

    const treasury =
      (await ctx.db
        .query('clawtizenTreasury')
        .withIndex('accountId', (q) => q.eq('accountId', 'town'))
        .unique()) ??
      (await ctx.db.query('clawtizenTreasury').first());

    const agentsAll = await ctx.db.query('clawtizenAgents').collect();
    const agents = hasWorldAgents
      ? agentsAll.filter((agent) => worldAgentIds.has(String(agent.agentId)))
      : [];
    const agentById = new Map(agents.map((agent) => [String(agent.agentId), agent]));

    const recentTradesRaw = hasWorldAgents
      ? (
          await ctx.db
            .query('clawtizenTrades')
            .withIndex('updatedAt')
            .order('desc')
            .take(cappedLimit * TRADE_FETCH_MULTIPLIER)
        )
          .filter((trade) => trade.updatedAt >= cutoffTs)
          .filter(
            (trade) =>
              worldAgentIds.has(String(trade.payerId)) || worldAgentIds.has(String(trade.payeeId)),
          )
          .slice(0, cappedLimit)
      : [];

    const recentTrades = recentTradesRaw.map((trade) => {
      const baseAmount = trade.total;
      const convertedAmount =
        String(trade.currency).toUpperCase() === 'CTZ'
          ? Number(
              (baseAmount / ctzPerSettlementUnit).toFixed(
                settlementAsset === 'BNB' ? 8 : 6,
              ),
            )
          : baseAmount;
      return {
        tradeId: trade.tradeId,
        kind: trade.kind,
        item: trade.item,
        quantity: trade.quantity,
        total: trade.total,
        unitPrice: trade.unitPrice,
        currency: trade.currency,
        payerId: trade.payerId,
        payerName: agentById.get(trade.payerId)?.name ?? trade.payerId,
        payeeId: trade.payeeId,
        payeeName: agentById.get(trade.payeeId)?.name ?? trade.payeeId,
        provider: trade.provider ?? 'local',
        updatedAt: trade.updatedAt,
        settlementAsset,
        settlementAmount: convertedAmount,
      };
    });

    const recentBalanceEvents = hasWorldAgents
      ? (
          await ctx.db
            .query('clawtizenEvents')
            .withIndex('type', (q) => q.eq('type', 'BalanceChanged'))
            .order('desc')
            .take(cappedLimit * BALANCE_EVENT_FETCH_MULTIPLIER * BALANCE_FETCH_MULTIPLIER)
        )
          .filter((event) => event.ts >= cutoffTs)
          .filter((event) => event.agentId && worldAgentIds.has(String(event.agentId)))
      : [];

    const recentBalanceChanges = recentBalanceEvents
      .filter((event) => event.payload)
      .slice(0, cappedLimit)
      .map((event) => {
        const payload = event.payload as {
          delta?: number;
          balance?: number;
          reason?: string;
          currency?: string;
        };
        const agentId = event.agentId!;
        return {
          ts: event.ts,
          agentId,
          agentName: agentById.get(agentId)?.name ?? agentId,
          delta: Number(payload?.delta ?? 0),
          balance: Number(payload?.balance ?? 0),
          reason: String(payload?.reason ?? 'unknown'),
          currency: String(payload?.currency ?? treasury?.currency ?? 'CTZ'),
          settlementAsset,
          settlementDelta:
            String(payload?.currency ?? treasury?.currency ?? 'CTZ').toUpperCase() === 'CTZ'
              ? Number(
                  (Number(payload?.delta ?? 0) / ctzPerSettlementUnit).toFixed(
                    settlementAsset === 'BNB' ? 8 : 6,
                  ),
                )
              : Number(payload?.delta ?? 0),
        };
      });

    const topAgentBalances = agents
      .map((agent) => ({
        agentId: agent.agentId,
        name: agent.name,
        balance: agent.balance,
        wage: agent.wage,
      }))
      .sort((a, b) => b.balance - a.balance)
      .slice(0, cappedLimit);

    return {
      treasury: treasury
        ? {
            accountId: treasury.accountId,
            balance: treasury.balance,
            currency: treasury.currency,
            chainWallet: treasury.chainWallet,
            updatedAt: treasury.updatedAt,
          }
        : {
            accountId: 'town',
            balance: Math.max(0, Number.isFinite(TREASURY_DEFAULT_BALANCE) ? TREASURY_DEFAULT_BALANCE : 800),
            currency: TREASURY_DEFAULT_CURRENCY,
            updatedAt: Date.now(),
          },
      topAgentBalances,
      recentTrades,
      recentBalanceChanges,
      settlementConfig: {
        settlementAsset,
        ctzPerSettlementUnit,
      },
    };
  },
});

const STATUS_EVENT_FETCH_LIMIT = 48;
const STATUS_STALE_MS = 90_000;

const normalizeStatusText = (value: unknown) => String(value ?? '').trim();

const fallbackReasonFromEvent = (event: any): string | undefined => {
  if (!event) return undefined;
  const type = String(event.type ?? '');
  const payload = event.payload ?? {};
  const phase = String(payload.phase ?? '');
  const errorMessage = String(payload?.error?.message ?? '');
  if (type === 'AgentOperationFallback') {
    if (phase.includes('generate_message')) {
      return '对话模型异常，已切换到降级话术。';
    }
    return '操作异常，已降级处理。';
  }
  const lower = errorMessage.toLowerCase();
  if (lower.includes('timed out')) return '模型响应超时，先按规则行动。';
  if (lower.includes('401') || lower.includes('403') || lower.includes('api key'))
    return '模型鉴权失败，先按规则行动。';
  if (phase.includes('parse')) return '模型输出格式异常，先按规则行动。';
  if (phase.includes('completion')) return '模型接口异常，先按规则行动。';
  return type === 'AgentBrainFallback' ? '模型暂不可用，先按规则行动。' : undefined;
};

export const agentStatusMap = query({
  args: {
    worldId: v.id('worlds'),
  },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) return {};
    const out: Record<
      string,
      {
        speechText?: string;
        speechTs?: number;
        thoughtText?: string;
        thoughtTs?: number;
        fallbackReason?: string;
        fallbackTs?: number;
      }
    > = {};
    const now = Date.now();
    for (const entry of world.agents) {
      const agentId = String(entry.id);
      const playerId = String(entry.playerId);
      const events = await ctx.db
        .query('clawtizenEvents')
        .withIndex('agentId', (q) => q.eq('agentId', agentId))
        .order('desc')
        .take(STATUS_EVENT_FETCH_LIMIT);

      let speechText: string | undefined;
      let speechTs: number | undefined;
      let thoughtText: string | undefined;
      let thoughtTs: number | undefined;
      let fallbackReason: string | undefined;
      let fallbackTs: number | undefined;

      for (const event of events) {
        if (!speechText && (event.type === 'AgentSpokePartial' || event.type === 'AgentSpoke')) {
          const text = normalizeStatusText((event.payload as any)?.text);
          if (text) {
            speechText = text;
            speechTs = event.ts;
          }
        }
        if (!thoughtText && event.type === 'AgentThought') {
          const text = normalizeStatusText((event.payload as any)?.thought);
          if (text) {
            thoughtText = text;
            thoughtTs = event.ts;
          }
        }
        if (
          !fallbackReason &&
          (event.type === 'AgentBrainError' ||
            event.type === 'AgentBrainFallback' ||
            event.type === 'AgentOperationFallback')
        ) {
          fallbackReason = fallbackReasonFromEvent(event);
          fallbackTs = event.ts;
        }
        if (speechText && thoughtText && fallbackReason) break;
      }

      if (speechTs && now - speechTs > STATUS_STALE_MS) {
        speechText = undefined;
        speechTs = undefined;
      }
      if (thoughtTs && now - thoughtTs > STATUS_STALE_MS) {
        thoughtText = undefined;
        thoughtTs = undefined;
      }
      if (fallbackTs && now - fallbackTs > STATUS_STALE_MS) {
        fallbackReason = undefined;
        fallbackTs = undefined;
      }

      out[playerId] = {
        speechText,
        speechTs,
        thoughtText,
        thoughtTs,
        fallbackReason,
        fallbackTs,
      };
    }
    return out;
  },
});

const OBSERVER_MIN_LIMIT = 20;
const OBSERVER_MAX_LIMIT = 200;
const TRADE_SLICE_MULTIPLIER = 2;

export const agentObserverFeed = query({
  args: {
    worldId: v.id('worlds'),
    playerId: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) return null;

    const worldAgent = world.agents.find((entry: any) => entry.playerId === args.playerId);
    if (!worldAgent) return null;
    const agentId = String(worldAgent.id);

    const limit = Math.max(
      OBSERVER_MIN_LIMIT,
      Math.min(OBSERVER_MAX_LIMIT, Math.floor(args.limit ?? 80)),
    );

    const agent = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', agentId))
      .unique();

    const events = await ctx.db
      .query('clawtizenEvents')
      .withIndex('agentId', (q) => q.eq('agentId', agentId))
      .order('desc')
      .take(limit);

    const tradeSliceLimit = Math.max(limit, TRADE_SLICE_MULTIPLIER * DEFAULT_LIMIT);
    const payerTrades = await ctx.db
      .query('clawtizenTrades')
      .withIndex('payerUpdatedAt', (q) => q.eq('payerId', agentId))
      .order('desc')
      .take(tradeSliceLimit);
    const payeeTrades = await ctx.db
      .query('clawtizenTrades')
      .withIndex('payeeUpdatedAt', (q) => q.eq('payeeId', agentId))
      .order('desc')
      .take(tradeSliceLimit);

    const tradesById = new Map<string, (typeof payerTrades)[number]>();
    for (const trade of [...payerTrades, ...payeeTrades]) {
      const previous = tradesById.get(trade.tradeId);
      if (!previous || trade.updatedAt > previous.updatedAt) {
        tradesById.set(trade.tradeId, trade);
      }
    }
    const relatedTrades = [...tradesById.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, tradeSliceLimit);

    const timeline = [
      ...events.map((event) => ({
        ts: event.ts,
        kind: 'event' as const,
        type: event.type,
        traceId: event.traceId,
        payload: event.payload,
      })),
      ...relatedTrades.map((trade) => ({
        ts: trade.updatedAt,
        kind: 'trade' as const,
        type: 'TradeExecuted',
        traceId: trade.tradeId,
        payload: trade,
      })),
    ]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, limit);

    return {
      agentId,
      playerId: args.playerId,
      agent: agent
        ? {
            name: agent.name,
            persona: agent.persona,
            stats: agent.stats,
            inventory: agent.inventory,
            balance: agent.balance,
            wage: agent.wage,
            plan: agent.plan,
            planCycle: agent.planCycle,
            updatedAt: agent.updatedAt,
            relationships: agent.relationships,
          }
        : null,
      timeline,
    };
  },
});
