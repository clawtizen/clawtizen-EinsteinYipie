import { v } from 'convex/values';
import { httpAction, internalMutation } from '../_generated/server';
import type { MutationCtx } from '../_generated/server';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { bridgeEvent } from './types';

const MAX_EVENTS_PER_REQUEST = 200;
const MAX_SKEW_MS = 5 * 60 * 1000;

type BridgeApplyMode = 'apply' | 'log_only';

type ErrorInfo = {
  name: string;
  message: string;
  stack?: string;
};

function errorInfo(err: unknown): ErrorInfo {
  if (err instanceof Error) {
    return {
      name: err.name || 'Error',
      message: err.message || 'unknown error',
      stack: err.stack?.split('\n').slice(0, 10).join('\n'),
    };
  }
  return {
    name: 'UnknownError',
    message: typeof err === 'string' ? err : JSON.stringify(err),
  };
}

function getBridgeApplyMode(): BridgeApplyMode {
  const mode = (process.env.BRIDGE_APPLY_MODE || 'apply').toLowerCase();
  return mode === 'log_only' ? 'log_only' : 'apply';
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const keyData = enc.encode(secret);
  const msg = enc.encode(payload);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const key = await crypto.subtle.importKey(
      'raw',
      keyData,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign('HMAC', key, msg);
    return bufferToHex(sig);
  }
  // eslint-disable-next-line @typescript-eslint/no-shadow
  const f = () => 'node:crypto';
  const cryptoNode = (await import(f())) as typeof import('crypto');
  return cryptoNode.createHmac('sha256', keyData).update(msg).digest('hex');
}

function bufferToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getBridgeSecret(): string {
  return process.env.BRIDGE_SHARED_SECRET || '';
}

export const reserveNonce = internalMutation({
  args: { nonce: v.string(), ts: v.number(), receivedAt: v.number() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('bridgeNonces')
      .withIndex('nonce', (q) => q.eq('nonce', args.nonce))
      .first();
    if (existing) {
      return false;
    }
    await ctx.db.insert('bridgeNonces', args);
    return true;
  },
});

export const ingestWorkerEvents = internalMutation({
  args: {
    events: v.array(bridgeEvent),
    source: v.optional(v.string()),
    receivedAt: v.optional(v.number()),
    traceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const receivedAt = args.receivedAt ?? Date.now();
    const applyMode = getBridgeApplyMode();
    const defaultWorld = await ctx.db
      .query('worldStatus')
      .filter((q) => q.eq(q.field('isDefault'), true))
      .unique();
    const defaultWorldId = defaultWorld?.worldId;
    const agentIdCache = new Map<string, string | null>();
    let inserted = 0;
    let skipped = 0;
    let applyErrors = 0;
    const errorSamples: Array<{ idempotencyKey: string; eventType: string; error: ErrorInfo }> = [];
    const applied = [] as Array<{ idempotencyKey: string; status: 'inserted' | 'skipped' }>;

    for (const event of args.events) {
      const existing = await ctx.db
        .query('bridgeEvents')
        .withIndex('idempotencyKey', (q) => q.eq('idempotencyKey', event.idempotencyKey))
        .first();
      if (existing) {
        skipped += 1;
        applied.push({ idempotencyKey: event.idempotencyKey, status: 'skipped' });
        continue;
      }

      await ctx.db.insert('bridgeEvents', {
        ...event,
        source: event.source ?? args.source,
        traceId: event.traceId ?? args.traceId,
        receivedAt,
      });
      inserted += 1;
      applied.push({ idempotencyKey: event.idempotencyKey, status: 'inserted' });
      if (applyMode === 'apply') {
        try {
          await applyBridgeEvent(ctx, event, receivedAt, defaultWorldId, agentIdCache);
        } catch (err) {
          applyErrors += 1;
          const info = errorInfo(err);
          const eventType = String(event.eventType ?? event.payload?.type ?? event.kind);
          if (errorSamples.length < 20) {
            errorSamples.push({ idempotencyKey: event.idempotencyKey, eventType, error: info });
          }
          console.error(
            JSON.stringify({
              event: 'bridge_apply_failed',
              idempotencyKey: event.idempotencyKey,
              traceId: event.traceId ?? args.traceId,
              eventType,
              kind: event.kind,
              source: event.source ?? args.source,
              error: info,
            }),
          );
          try {
            await ctx.db.insert('clawtizenEvents', {
              ts: receivedAt,
              type: 'BridgeApplyError',
              agentId: event.agentId ?? event.payload?.agentId,
              traceId: event.traceId ?? args.traceId,
              payload: {
                idempotencyKey: event.idempotencyKey,
                eventType,
                kind: event.kind,
                source: event.source ?? args.source,
                rawAgentId: event.agentId ?? event.payload?.agentId,
                error: info,
              },
            });
          } catch (recordErr) {
            console.error(
              JSON.stringify({
                event: 'bridge_apply_error_log_failed',
                idempotencyKey: event.idempotencyKey,
                traceId: event.traceId ?? args.traceId,
                error: errorInfo(recordErr),
              }),
            );
          }
        }
      }
    }

    return { inserted, skipped, applyErrors, errorSamples, applied };
  },
});

export const handleBridgeIngest = httpAction(async (ctx, request) => {
  const secret = getBridgeSecret();
  if (!secret) {
    return new Response(JSON.stringify({ ok: false, error: 'bridge not configured' }), {
      status: 503,
    });
  }

  const tsHeader = request.headers.get('x-bridge-ts') || '';
  const nonce = request.headers.get('x-bridge-nonce') || '';
  const signature = request.headers.get('x-bridge-signature') || '';

  const ts = Number.parseInt(tsHeader, 10);
  if (!Number.isFinite(ts) || !nonce || !signature) {
    return new Response(JSON.stringify({ ok: false, error: 'missing auth headers' }), {
      status: 401,
    });
  }
  if (Math.abs(Date.now() - ts) > MAX_SKEW_MS) {
    return new Response(JSON.stringify({ ok: false, error: 'stale request' }), { status: 401 });
  }

  const bodyText = await request.text();
  const payload = `${request.method.toUpperCase()}|${new URL(request.url).pathname}|${tsHeader}|${nonce}|${bodyText}`;
  const expected = await hmacSha256Hex(secret, payload);
  if (!constantTimeEqual(signature, expected)) {
    return new Response(JSON.stringify({ ok: false, error: 'invalid signature' }), {
      status: 401,
    });
  }

  const reserved = await ctx.runMutation(internal.bridge.ingest.reserveNonce, {
    nonce,
    ts,
    receivedAt: Date.now(),
  });
  if (!reserved) {
    return new Response(JSON.stringify({ ok: false, error: 'replay detected' }), {
      status: 409,
    });
  }

  let body: any = {};
  try {
    body = bodyText ? JSON.parse(bodyText) : {};
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: 'invalid json' }), { status: 400 });
  }

  const events = Array.isArray(body.events)
    ? body.events
    : body.event
      ? [body.event]
      : [];
  if (!events.length) {
    return new Response(JSON.stringify({ ok: false, error: 'missing events' }), { status: 400 });
  }
  if (events.length > MAX_EVENTS_PER_REQUEST) {
    return new Response(JSON.stringify({ ok: false, error: 'too many events' }), { status: 413 });
  }

  const result = await ctx.runMutation(internal.bridge.ingest.ingestWorkerEvents, {
    events,
    source: body.source ?? 'worker',
    receivedAt: Date.now(),
    traceId: body.traceId,
  });
  console.log(
    JSON.stringify({
      event: 'bridge_ingest',
      traceId: body.traceId,
      count: events.length,
      inserted: result.inserted,
      skipped: result.skipped,
      applyErrors: result.applyErrors ?? 0,
    }),
  );

  return new Response(JSON.stringify({ ok: true, ...result }), { status: 200 });
});

async function upsertBridgeAgent(
  ctx: MutationCtx,
  agentId: string,
  patch: Partial<{ name: string; x: number; y: number; balance: number; isExternal: boolean }>,
  updatedAt: number,
  lastEventId?: string,
) {
  const existing = await ctx.db
    .query('bridgeAgents')
    .withIndex('agentId', (q) => q.eq('agentId', agentId))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, {
      ...patch,
      updatedAt,
      lastEventId: lastEventId ?? existing.lastEventId,
    });
    return;
  }
  await ctx.db.insert('bridgeAgents', {
    agentId,
    name: patch.name,
    x: patch.x ?? 0,
    y: patch.y ?? 0,
    balance: patch.balance,
    isExternal: patch.isExternal,
    updatedAt,
    lastEventId,
  });
}

async function upsertBridgeBalance(
  ctx: MutationCtx,
  agentId: string,
  currency: string,
  balance: number,
  updatedAt: number,
  idempotencyKey: string,
) {
  const existing = await ctx.db
    .query('bridgeBalances')
    .withIndex('agentCurrency', (q) => q.eq('agentId', agentId).eq('currency', currency))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, {
      balance,
      updatedAt,
      lastIdempotencyKey: idempotencyKey,
    });
    return;
  }
  await ctx.db.insert('bridgeBalances', {
    agentId,
    currency,
    balance,
    updatedAt,
    lastIdempotencyKey: idempotencyKey,
  });
}

async function upsertTrade(
  ctx: MutationCtx,
  tradeId: string,
  patch: Partial<{
    status: string;
    payerId: string;
    payeeId: string;
    amount: number;
    currency: string;
    item: string;
    quantity: number;
    unitPrice: number;
    sceneId: string;
    provider?: string;
    receiptId?: string;
    txHash?: string;
  }>,
  updatedAt: number,
) {
  const existing = await ctx.db
    .query('bridgeTrades')
    .withIndex('tradeId', (q) => q.eq('tradeId', tradeId))
    .unique();
  if (existing) {
    await ctx.db.patch(existing._id, {
      ...patch,
      updatedAt,
    });
    return;
  }
  if (!patch.payerId || !patch.payeeId || patch.amount === undefined || !patch.currency) {
    return;
  }
  await ctx.db.insert('bridgeTrades', {
    tradeId,
    status: patch.status ?? 'pending',
    payerId: patch.payerId,
    payeeId: patch.payeeId,
    amount: patch.amount,
    currency: patch.currency,
    item: patch.item ?? '',
    quantity: patch.quantity ?? 0,
    unitPrice: patch.unitPrice ?? 0,
    sceneId: patch.sceneId ?? 'unknown',
    provider: patch.provider,
    receiptId: patch.receiptId,
    txHash: patch.txHash,
    updatedAt,
  });
}

async function applyBridgeEvent(
  ctx: MutationCtx,
  event: {
    idempotencyKey: string;
    kind: string;
    eventType?: string;
    agentId?: string;
    traceId?: string;
    payload?: any;
  },
  receivedAt: number,
  defaultWorldId: Id<'worlds'> | undefined,
  agentIdCache: Map<string, string | null>,
) {
  const payload = event.payload ?? {};
  const eventType = event.eventType ?? payload?.type;

  if (eventType === 'AgentJoined' && payload?.agent) {
    const agent = payload.agent;
    await upsertBridgeAgent(
      ctx,
      agent.id,
      {
        name: agent.name,
        x: agent.x,
        y: agent.y,
        balance: agent.balance,
        isExternal: agent.isExternal,
      },
      receivedAt,
      event.idempotencyKey,
    );
    if (agent.isExternal && defaultWorldId) {
      const mappedAgentId = await resolveAiTownAgentId(
        ctx,
        agent.id,
        defaultWorldId,
        agentIdCache,
      );
      if (!mappedAgentId) {
        await ctx.runMutation(api.aiTown.main.sendInput, {
          worldId: defaultWorldId,
          name: 'createExternalAgent',
          args: {
            name: String(agent.name ?? agent.id),
            persona: String(agent.persona ?? '外部 ClawDBot'),
            plan: typeof agent.plan === 'string' ? agent.plan : '',
            character: typeof agent.character === 'string' ? agent.character : undefined,
          },
        });
      }
    }
    return;
  }

  if (eventType === 'AgentMoved' && payload?.agentId && payload?.to) {
    await upsertBridgeAgent(
      ctx,
      payload.agentId,
      { x: payload.to.x, y: payload.to.y },
      receivedAt,
      event.idempotencyKey,
    );
    return;
  }

  if (eventType === 'BalanceChanged' && payload?.agentId) {
    await upsertBridgeBalance(
      ctx,
      payload.agentId,
      payload.currency ?? 'CTZ',
      payload.balance ?? 0,
      receivedAt,
      event.idempotencyKey,
    );
    await upsertBridgeAgent(
      ctx,
      payload.agentId,
      { balance: payload.balance ?? 0 },
      receivedAt,
      event.idempotencyKey,
    );
    if (defaultWorldId) {
      const mappedAgentId = await resolveAiTownAgentId(
        ctx,
        payload.agentId,
        defaultWorldId,
        agentIdCache,
      );
      if (!mappedAgentId) return;
      await ctx.runMutation(internal.clawtizen.state.applyBridgeBalance, {
        worldId: defaultWorldId,
        agentId: mappedAgentId,
        balance: payload.balance ?? 0,
        delta: payload.delta,
        reason: payload.reason,
        currency: payload.currency,
        traceId: event.traceId,
      });
    }
    return;
  }

  if (eventType === 'PlanUpdated' && payload?.agentId && payload?.plan) {
    if (!defaultWorldId) return;
    const mappedAgentId = await resolveAiTownAgentId(
      ctx,
      payload.agentId,
      defaultWorldId,
      agentIdCache,
    );
    if (!mappedAgentId) return;
    const existing = await ctx.db
      .query('clawtizenAgents')
      .withIndex('agentId', (q) => q.eq('agentId', mappedAgentId))
      .unique();
    const cadenceMs = existing?.planCadenceMs ?? (Number(process.env.PLAN_CADENCE_MS) || 60_000);
    const cycleValue = Number(payload.cycle);
    const cycle =
      Number.isFinite(cycleValue) && cycleValue >= 0
        ? cycleValue
        : (existing?.planCycle ?? 0) + 1;
    const nextAtValue = Number(payload.nextAt);
    const nextAt =
      Number.isFinite(nextAtValue) && nextAtValue > 0
        ? nextAtValue
        : Date.now() + cadenceMs;
    await ctx.runMutation(internal.clawtizen.state.updatePlan, {
      worldId: defaultWorldId,
      agentId: mappedAgentId,
      plan: String(payload.plan),
      cycle,
      nextAt,
      cadenceMs,
    });
    return;
  }

  if (eventType === 'PlanCycle') {
    await ctx.runMutation(internal.clawtizen.state.recordEvent, {
      ts: receivedAt,
      type: 'PlanCycle',
      agentId: undefined,
      traceId: event.traceId,
      payload,
    });
    return;
  }

  if (eventType === 'bot_action' && Array.isArray(payload?.actions)) {
    if (!defaultWorldId) return;
    const world = await ctx.db.get(defaultWorldId);
    for (const rawAction of payload.actions as Array<Record<string, any>>) {
      const sourceAgentId = String(rawAction.agentId ?? payload.botId ?? '');
      if (!sourceAgentId) continue;
      const mappedAgentId = await resolveAiTownAgentId(
        ctx,
        sourceAgentId,
        defaultWorldId,
        agentIdCache,
      );
      if (!mappedAgentId) continue;
      const mappedAction: any = { ...rawAction, agentId: mappedAgentId };
      if (mappedAction.toAgentId) {
        const mappedTo = await resolveAiTownAgentId(
          ctx,
          String(mappedAction.toAgentId),
          defaultWorldId,
          agentIdCache,
        );
        if (mappedTo) mappedAction.toAgentId = mappedTo;
        else delete mappedAction.toAgentId;
      }
      if (mappedAction.withAgentId) {
        const mappedWith = await resolveAiTownAgentId(
          ctx,
          String(mappedAction.withAgentId),
          defaultWorldId,
          agentIdCache,
        );
        if (mappedWith) mappedAction.withAgentId = mappedWith;
        else delete mappedAction.withAgentId;
      }

      if (mappedAction.type === 'placeStructure') {
        continue;
      }

      if (mappedAction.type === 'move') {
        const agent = world?.agents.find((a: any) => a.id === mappedAgentId);
        if (agent) {
          const to = mappedAction.to;
          const destination =
            to && Number.isFinite(to.x) && Number.isFinite(to.y)
              ? { x: Math.floor(to.x), y: Math.floor(to.y) }
              : null;
          await ctx.runMutation(api.aiTown.main.sendInput, {
            worldId: defaultWorldId,
            name: 'moveTo',
            args: {
              playerId: agent.playerId,
              destination,
            },
          });
        }
        await ctx.runMutation(internal.clawtizen.state.recordEvent, {
          ts: receivedAt,
          type: 'AgentMoved',
          agentId: mappedAgentId,
          traceId: event.traceId,
          payload: {
            to: mappedAction.to,
            source: 'bot_action',
          },
        });
        continue;
      }

      await ctx.runMutation(internal.clawtizen.state.applyAction, {
        worldId: defaultWorldId,
        action: mappedAction,
        now: receivedAt,
      });
    }
    return;
  }

  if (
    eventType === 'AgentSpoke' ||
    eventType === 'AgentThought' ||
    eventType === 'RelationChanged' ||
    eventType === 'LeisureActivity' ||
    eventType === 'AgentMoved'
  ) {
    const mappedAgentId =
      defaultWorldId && payload?.agentId
        ? await resolveAiTownAgentId(ctx, payload.agentId, defaultWorldId, agentIdCache)
        : undefined;
    await ctx.runMutation(internal.clawtizen.state.recordEvent, {
      ts: receivedAt,
      type: eventType,
      agentId: mappedAgentId ?? payload?.agentId,
      traceId: event.traceId,
      payload,
    });
    return;
  }

  if (eventType === 'TradeExecuted' && payload?.tradeId) {
    await upsertTrade(
      ctx,
      payload.tradeId,
      {
        status: payload.status,
        payerId: payload.payerId,
        payeeId: payload.payeeId,
        amount: payload.total,
        currency: payload.currency,
        item: payload.item,
        quantity: payload.quantity,
        unitPrice: payload.unitPrice,
        sceneId: payload.sceneId,
        provider: payload.provider,
        receiptId: payload.receiptId,
      },
      receivedAt,
    );
    if (defaultWorldId) {
      await ctx.db.insert('clawtizenTrades', {
        tradeId: payload.tradeId,
        kind: payload.kind ?? 'trade',
        payerId: payload.payerId ?? 'unknown',
        payeeId: payload.payeeId ?? 'unknown',
        item: payload.item ?? '',
        quantity: payload.quantity ?? 1,
        unitPrice: payload.unitPrice ?? payload.total ?? 0,
        total: payload.total ?? 0,
        currency: payload.currency ?? 'CTZ',
        sceneId: payload.sceneId ?? 'town',
        status: payload.status ?? 'pending',
        provider: payload.provider ?? 'bridge',
        receiptId: payload.receiptId,
        updatedAt: receivedAt,
      });
    }
    return;
  }

  if (eventType === 'SettlementFinalized' && payload?.tradeId) {
    await upsertTrade(
      ctx,
      payload.tradeId,
      {
        status: payload.status,
        receiptId: payload.receiptId,
        provider: payload.provider,
        txHash: payload.txHash,
      },
      receivedAt,
    );
    if (defaultWorldId) {
      const existing = await ctx.db
        .query('clawtizenTrades')
        .withIndex('tradeId', (q) => q.eq('tradeId', payload.tradeId))
        .unique();
      if (existing) {
        await ctx.db.patch(existing._id, {
          status: payload.status ?? existing.status,
          provider: payload.provider ?? existing.provider,
          receiptId: payload.receiptId ?? existing.receiptId,
          updatedAt: receivedAt,
        });
      }
    }
  }

  if (eventType === 'X402Receipt' && defaultWorldId) {
    const mappedAgentId =
      payload?.agentId
        ? await resolveAiTownAgentId(ctx, payload.agentId, defaultWorldId, agentIdCache)
        : undefined;
    await ctx.runMutation(internal.clawtizen.state.recordEvent, {
      ts: receivedAt,
      type: 'X402Receipt',
      agentId: mappedAgentId ?? payload?.agentId,
      traceId: event.traceId,
      payload,
    });
  }
}

async function resolveAiTownAgentId(
  ctx: MutationCtx,
  workerAgentId: string,
  worldId: Id<'worlds'>,
  cache: Map<string, string | null>,
): Promise<string | null> {
  if (!worldId) {
    cache.set(workerAgentId, null);
    return null;
  }
  if (cache.has(workerAgentId)) {
    return cache.get(workerAgentId) ?? null;
  }
  const direct = await ctx.db
    .query('clawtizenAgents')
    .withIndex('agentId', (q) => q.eq('agentId', workerAgentId))
    .unique();
  if (direct) {
    cache.set(workerAgentId, workerAgentId);
    return workerAgentId;
  }
  const world = await ctx.db.get(worldId);
  if (world) {
    const numericId = /^\d+$/.test(workerAgentId) ? Number(workerAgentId) : NaN;
    if (Number.isFinite(numericId) && numericId > 0) {
      const candidate = `a:${numericId - 1}`;
      if (world.agents.find((agent: any) => agent.id === candidate)) {
        cache.set(workerAgentId, candidate);
        return candidate;
      }
    }
  }
  const bridgeAgent = await ctx.db
    .query('bridgeAgents')
    .withIndex('agentId', (q) => q.eq('agentId', workerAgentId))
    .unique();
  if (!bridgeAgent?.name) {
    cache.set(workerAgentId, null);
    return null;
  }
  const players = await ctx.db
    .query('playerDescriptions')
    .withIndex('worldId', (q) => q.eq('worldId', worldId))
    .collect();
  const match = players.find((p) => p.name === bridgeAgent.name);
  if (!match) {
    cache.set(workerAgentId, null);
    return null;
  }
  const agent = world?.agents.find((a: any) => a.playerId === match.playerId);
  const resolved = agent?.id ?? null;
  cache.set(workerAgentId, resolved);
  return resolved;
}
