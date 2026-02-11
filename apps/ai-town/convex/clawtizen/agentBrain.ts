import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { chatCompletion, fetchEmbedding } from '../util/llm';
import { buildActionPrompt, buildPlanPrompt } from './prompts';
import { internal } from '../_generated/api';
import { findPoiAt } from '../../data/poiBindings';
import { buildTileSemanticHint } from './tileSemantics';
import { GameId } from '../aiTown/ids';
import * as agentMemory from '../agent/memory';
import { NUM_MEMORIES_TO_SEARCH } from '../constants';

type AgentAction =
  | { type: 'move'; agentId: string; to: { x: number; y: number }; thought?: string }
  | {
      type: 'talk';
      agentId: string;
      text: string;
      toAgentId?: string;
      intent?: string;
      thought?: string;
    }
  | { type: 'think'; agentId: string; thought: string }
  | { type: 'leisure'; agentId: string; activity: string; withAgentId?: string }
  | { type: 'work'; agentId: string; venueId: string }
  | { type: 'buy'; agentId: string; venueId: string; item: string; quantity: number }
  | { type: 'sell'; agentId: string; venueId: string; item: string; quantity: number }
  | {
      type: 'trade';
      agentId: string;
      withAgentId: string;
      side: 'buy' | 'sell';
      item: string;
      quantity: number;
      unitPrice: number;
    };

type MoveAction = Extract<AgentAction, { type: 'move' }>;

const allowedTypes = new Set([
  'move',
  'talk',
  'think',
  'leisure',
  'work',
  'buy',
  'sell',
  'trade',
]);

const AGENT_LLM_TIMEOUT_MS = (() => {
  const raw = Number(process.env.AGENT_LLM_TIMEOUT_MS ?? 12_000);
  return Number.isFinite(raw) && raw >= 2_000 ? Math.floor(raw) : 12_000;
})();
const MAX_RAW_LOG_CHARS = 320;
const AGENT_MEMORY_HINT_COUNT = (() => {
  const raw = Number(process.env.AGENT_MEMORY_HINT_COUNT ?? NUM_MEMORIES_TO_SEARCH);
  return Number.isFinite(raw) && raw > 0 ? Math.min(8, Math.floor(raw)) : NUM_MEMORIES_TO_SEARCH;
})();

type ErrorInfo = {
  name: string;
  message: string;
  stack?: string;
};

function asPositiveInt(value: unknown, fallback = 1) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(1, Math.floor(parsed));
}

function asPositiveNumber(value: unknown, fallback = 1) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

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

function fallbackMove(agentId: string, position: { x: number; y: number }, thought?: string): MoveAction {
  return {
    type: 'move',
    agentId,
    to: {
      x: Math.max(0, Math.floor(position.x + (Math.random() < 0.5 ? 1 : -1))),
      y: Math.max(0, Math.floor(position.y + (Math.random() < 0.5 ? 1 : -1))),
    },
    thought,
  };
}

function parseJsonLoose(raw: string): Record<string, any> | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const tryParse = (candidate: string) => {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, any>;
      }
    } catch {
      // ignore
    }
    return null;
  };
  const direct = tryParse(text);
  if (direct) return direct;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const fencedParsed = tryParse(fenced[1].trim());
    if (fencedParsed) return fencedParsed;
  }

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return tryParse(text.slice(start, end + 1));
  }
  return null;
}

function buildMemoryFocalQuery(args: {
  name: string;
  plan?: string;
  goalHint?: string;
  poiHint?: string;
  nearby: Array<{ name: string }>;
  stats: { hunger: number; energy: number; mood: number; reputation: number };
}) {
  const nearbyNames = args.nearby.map((p) => p.name).join('、') || '无';
  return [
    `${args.name} 的当前关注点`,
    args.plan ? `计划: ${args.plan}` : '',
    args.goalHint ? `目标提示: ${args.goalHint}` : '',
    args.poiHint ? `地点语义: ${args.poiHint}` : '',
    `附近角色: ${nearbyNames}`,
    `状态: 饥饿${Math.round(args.stats.hunger)}, 精力${Math.round(args.stats.energy)}, 心情${Math.round(
      args.stats.mood,
    )}, 声望${Math.round(args.stats.reputation)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, phase: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${phase} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function logBrainIssue(
  ctx: any,
  args: {
    level: 'error' | 'warn';
    type: 'AgentBrainError' | 'AgentBrainFallback';
    phase: string;
    worldId: string;
    agentId: string;
    operationId?: string;
    error?: unknown;
    extra?: Record<string, unknown>;
  },
) {
  const info = args.error ? errorInfo(args.error) : undefined;
  const payload = {
    phase: args.phase,
    worldId: args.worldId,
    agentId: args.agentId,
    operationId: args.operationId,
    error: info,
    ...(args.extra ?? {}),
  };
  const eventName = args.type === 'AgentBrainError' ? 'agent_brain_error' : 'agent_brain_fallback';
  const writer = args.level === 'error' ? console.error : console.warn;
  writer(JSON.stringify({ event: eventName, ...payload }));
  try {
    await ctx.runMutation(internal.clawtizen.state.recordEvent, {
      ts: Date.now(),
      type: args.type,
      agentId: args.agentId,
      traceId: args.operationId,
      payload,
    });
  } catch (recordErr) {
    console.error(
      JSON.stringify({
        event: 'agent_brain_issue_log_failed',
        phase: args.phase,
        worldId: args.worldId,
        agentId: args.agentId,
        operationId: args.operationId,
        error: errorInfo(recordErr),
      }),
    );
  }
}

function safeParseAction(raw: string, agentId: string): AgentAction | null {
  try {
    const obj = parseJsonLoose(raw);
    if (!obj || typeof obj !== 'object') return null;
    const type = obj.type;
    if (!allowedTypes.has(type)) return null;
    switch (type) {
      case 'move':
        if (!obj.to || !Number.isFinite(obj.to.x) || !Number.isFinite(obj.to.y)) return null;
        return {
          type,
          agentId,
          to: { x: Math.floor(obj.to.x), y: Math.floor(obj.to.y) },
          thought: typeof obj.thought === 'string' ? obj.thought : undefined,
        };
      case 'talk':
        if (typeof obj.text !== 'string' || !obj.text.trim()) return null;
        return {
          type,
          agentId,
          text: obj.text.trim(),
          toAgentId: typeof obj.toAgentId === 'string' ? obj.toAgentId : undefined,
          intent: typeof obj.intent === 'string' ? obj.intent : undefined,
          thought: typeof obj.thought === 'string' ? obj.thought : undefined,
        };
      case 'think':
        if (!obj.thought) return null;
        return { type, agentId, thought: String(obj.thought) };
      case 'leisure':
        if (!obj.activity) return null;
        return {
          type,
          agentId,
          activity: String(obj.activity),
          withAgentId: typeof obj.withAgentId === 'string' ? obj.withAgentId : undefined,
        };
      case 'work':
        if (!obj.venueId) return null;
        return { type, agentId, venueId: String(obj.venueId) };
      case 'buy':
        if (!obj.venueId || !obj.item) return null;
        return {
          type,
          agentId,
          venueId: String(obj.venueId),
          item: String(obj.item),
          quantity: asPositiveInt(obj.quantity, 1),
        };
      case 'sell':
        if (!obj.venueId || !obj.item) return null;
        return {
          type,
          agentId,
          venueId: String(obj.venueId),
          item: String(obj.item),
          quantity: asPositiveInt(obj.quantity, 1),
        };
      case 'trade':
        if (!obj.withAgentId || !obj.item) return null;
        return {
          type,
          agentId,
          withAgentId: String(obj.withAgentId),
          side: obj.side === 'buy' ? 'buy' : 'sell',
          item: String(obj.item),
          quantity: asPositiveInt(obj.quantity, 1),
          unitPrice: asPositiveNumber(obj.unitPrice, 1),
        };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export const decideAction = internalAction({
  args: {
    worldId: v.id('worlds'),
    agentId: v.string(),
    playerId: v.string(),
    position: v.object({ x: v.number(), y: v.number() }),
    otherPlayers: v.array(v.object({ id: v.string(), position: v.object({ x: v.number(), y: v.number() }) })),
    otherAgents: v.array(v.object({ id: v.string(), playerId: v.string() })),
    tileContext: v.optional(
      v.object({
        currentObjectTileIds: v.array(v.number()),
        currentBgTileIds: v.array(v.number()),
        nearObjectTileIds: v.array(v.number()),
        nearBgTileIds: v.array(v.number()),
      }),
    ),
    goalHint: v.optional(v.string()),
    operationId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const fallback = fallbackMove(args.agentId, args.position, '我先在附近走走，稍后再细化计划。');
    try {
      const agentState = await ctx.runMutation(internal.clawtizen.state.ensureAgentState, {
        worldId: args.worldId,
        agentId: args.agentId,
        playerId: args.playerId,
      });

      const advancedStats = await ctx.runMutation(internal.clawtizen.state.advanceAgentState, {
        agentId: args.agentId,
        now,
      });
      const stats = advancedStats ?? agentState.stats;

      const namesArr = await ctx.runQuery(internal.clawtizen.state.getPlayerNames, {
        worldId: args.worldId,
      });
      const nameMap = new Map<string, string>(namesArr);

      const nearby = args.otherPlayers
        .map((p) => ({
          id: p.id,
          name: nameMap.get(p.id) ?? p.id,
          x: Math.floor(p.position.x),
          y: Math.floor(p.position.y),
          distance: Math.abs(p.position.x - args.position.x) + Math.abs(p.position.y - args.position.y),
        }))
        .filter((p) => p.distance <= 3)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 4);

      const poi = findPoiAt({ x: Math.floor(args.position.x), y: Math.floor(args.position.y) });
      const poiBindingHint = poi
        ? `${poi.label}(${poi.kind})，scene=${poi.sceneId}` +
          `${poi.venueId ? `，venue=${poi.venueId}` : ''}，services=${poi.services.join('/')}`
        : '当前位置无已绑定功能点（普通区域）';
      const tileSemanticHint = buildTileSemanticHint(args.tileContext);
      const poiHint = tileSemanticHint ? `${poiBindingHint}；${tileSemanticHint}` : poiBindingHint;

      const shouldRefreshPlan = agentState.planNextAt <= now;
      let memoryHints: string[] = [];
      if (shouldRefreshPlan || !agentState.plan?.trim()) {
        try {
          const focalQuery = buildMemoryFocalQuery({
            name: agentState.name,
            plan: agentState.plan,
            goalHint: args.goalHint,
            poiHint,
            nearby: nearby.map((p) => ({ name: p.name })),
            stats,
          });
          const { embedding } = await withTimeout(
            fetchEmbedding(focalQuery),
            AGENT_LLM_TIMEOUT_MS,
            'memory_embedding',
          );
          const memories = await agentMemory.searchMemories(
            ctx,
            args.playerId as GameId<'players'>,
            embedding,
            AGENT_MEMORY_HINT_COUNT,
          );
          memoryHints = memories
            .map((entry) => String(entry.description ?? '').trim())
            .filter(Boolean)
            .slice(0, AGENT_MEMORY_HINT_COUNT);
        } catch (err) {
          await logBrainIssue(ctx, {
            level: 'warn',
            type: 'AgentBrainError',
            phase: 'memory_retrieval',
            worldId: String(args.worldId),
            agentId: args.agentId,
            operationId: args.operationId,
            error: err,
          });
        }
      }

      let currentPlan = agentState.plan;
      if (shouldRefreshPlan) {
        const planPrompt = buildPlanPrompt({
          name: agentState.name,
          persona: agentState.persona,
          position: { x: Math.floor(args.position.x), y: Math.floor(args.position.y) },
          stats,
          balance: agentState.balance,
          wage: agentState.wage,
          poiHint,
          goalHint: args.goalHint,
          memoryHints,
          nearby: nearby.map((p) => ({ name: p.name, x: p.x, y: p.y })),
        });
        let plan = agentState.plan;
        try {
          const { content: planContent } = await withTimeout(
            chatCompletion({
              messages: [
                { role: 'system', content: '你是一个严格输出 JSON 的规划引擎。' },
                { role: 'user', content: planPrompt },
              ],
              max_tokens: 300,
            }),
            AGENT_LLM_TIMEOUT_MS,
            'plan_completion',
          );
          try {
            const parsed = parseJsonLoose(String(planContent));
            if (parsed && typeof parsed.plan === 'string' && parsed.plan.trim()) {
              plan = parsed.plan.trim();
            }
            if (parsed && typeof parsed.thought === 'string' && parsed.thought.trim()) {
              await ctx.runMutation(internal.clawtizen.state.recordEvent, {
                ts: Date.now(),
                type: 'AgentThought',
                agentId: args.agentId,
                traceId: args.operationId,
                payload: { thought: parsed.thought.trim(), source: 'plan' },
              });
            }
          } catch (err) {
            await logBrainIssue(ctx, {
              level: 'warn',
              type: 'AgentBrainError',
              phase: 'plan_parse',
              worldId: String(args.worldId),
              agentId: args.agentId,
              operationId: args.operationId,
              error: err,
              extra: { raw: String(planContent).slice(0, MAX_RAW_LOG_CHARS) },
            });
          }
        } catch (err) {
          await logBrainIssue(ctx, {
            level: 'error',
            type: 'AgentBrainError',
            phase: 'plan_completion',
            worldId: String(args.worldId),
            agentId: args.agentId,
            operationId: args.operationId,
            error: err,
          });
        }
        currentPlan = plan;
        const nextAt = now + agentState.planCadenceMs;
        try {
          await ctx.runMutation(internal.clawtizen.state.updatePlan, {
            worldId: args.worldId,
            agentId: args.agentId,
            plan,
            cycle: agentState.planCycle + 1,
            nextAt,
            cadenceMs: agentState.planCadenceMs,
          });
        } catch (err) {
          await logBrainIssue(ctx, {
            level: 'error',
            type: 'AgentBrainError',
            phase: 'plan_persist',
            worldId: String(args.worldId),
            agentId: args.agentId,
            operationId: args.operationId,
            error: err,
            extra: { nextAt },
          });
        }
      }

      const prompt = buildActionPrompt({
        name: agentState.name,
        persona: agentState.persona,
        position: { x: Math.floor(args.position.x), y: Math.floor(args.position.y) },
        stats,
        balance: agentState.balance,
        wage: agentState.wage,
        poiHint,
        goalHint: args.goalHint,
        plan: currentPlan,
        memoryHints,
        nearby: nearby.map((p) => ({ name: p.name, x: p.x, y: p.y })),
      });

      let actionContent = '';
      try {
        const { content } = await withTimeout(
          chatCompletion({
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 300,
          }),
          AGENT_LLM_TIMEOUT_MS,
          'action_completion',
        );
        actionContent = String(content ?? '');
      } catch (err) {
        await logBrainIssue(ctx, {
          level: 'error',
          type: 'AgentBrainError',
          phase: 'action_completion',
          worldId: String(args.worldId),
          agentId: args.agentId,
          operationId: args.operationId,
          error: err,
        });
        await logBrainIssue(ctx, {
          level: 'warn',
          type: 'AgentBrainFallback',
          phase: 'action_completion_fallback',
          worldId: String(args.worldId),
          agentId: args.agentId,
          operationId: args.operationId,
          extra: { fallbackType: fallback.type, to: fallback.to },
        });
        return fallback;
      }

      const action = safeParseAction(actionContent, args.agentId);
      if (action) {
        return action;
      }
      await logBrainIssue(ctx, {
        level: 'warn',
        type: 'AgentBrainError',
        phase: 'action_parse',
        worldId: String(args.worldId),
        agentId: args.agentId,
        operationId: args.operationId,
        extra: { raw: actionContent.slice(0, MAX_RAW_LOG_CHARS) },
      });
      await logBrainIssue(ctx, {
        level: 'warn',
        type: 'AgentBrainFallback',
        phase: 'action_parse_fallback',
        worldId: String(args.worldId),
        agentId: args.agentId,
        operationId: args.operationId,
        extra: { fallbackType: fallback.type, to: fallback.to },
      });
      return fallback;
    } catch (err) {
      await logBrainIssue(ctx, {
        level: 'error',
        type: 'AgentBrainError',
        phase: 'decide_action_unhandled',
        worldId: String(args.worldId),
        agentId: args.agentId,
        operationId: args.operationId,
        error: err,
      });
      await logBrainIssue(ctx, {
        level: 'warn',
        type: 'AgentBrainFallback',
        phase: 'decide_action_unhandled_fallback',
        worldId: String(args.worldId),
        agentId: args.agentId,
        operationId: args.operationId,
        extra: { fallbackType: fallback.type, to: fallback.to },
      });
      return fallback;
    }
  },
});
