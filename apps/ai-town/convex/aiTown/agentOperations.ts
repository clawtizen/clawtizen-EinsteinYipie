import { v } from 'convex/values';
import { internalAction } from '../_generated/server';
import { WorldMap, serializedWorldMap } from './worldMap';
import { rememberConversation } from '../agent/memory';
import { GameId, agentId, conversationId, playerId } from './ids';
import {
  continueConversationMessage,
  leaveConversationMessage,
  startConversationMessage,
} from '../agent/conversation';
import { assertNever } from '../util/assertNever';
import { serializedAgent } from './agent';
import { ACTIVITIES, ACTIVITY_COOLDOWN, CONVERSATION_COOLDOWN } from '../constants';
import { api, internal } from '../_generated/api';
import { sleep } from '../util/sleep';
import { serializedPlayer } from './player';
import { buildNearbyGoalHint } from '../../data/poiBindings';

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

async function logFallback(
  ctx: any,
  args: {
    phase: string;
    worldId: string;
    agentId?: string;
    operationId?: string;
    error: unknown;
    extra?: Record<string, unknown>;
  },
) {
  const info = errorInfo(args.error);
  const payload = {
    phase: args.phase,
    worldId: args.worldId,
    agentId: args.agentId,
    operationId: args.operationId,
    error: info,
    ...(args.extra ?? {}),
  };
  console.error(JSON.stringify({ event: 'agent_operation_fallback', ...payload }));
  try {
    await ctx.runMutation(internal.clawtizen.state.recordEvent, {
      ts: Date.now(),
      type: 'AgentOperationFallback',
      agentId: args.agentId,
      traceId: args.operationId,
      payload,
    });
  } catch (inner) {
    const nested = errorInfo(inner);
    console.error(
      JSON.stringify({
        event: 'agent_operation_fallback_log_failed',
        phase: args.phase,
        worldId: args.worldId,
        agentId: args.agentId,
        operationId: args.operationId,
        error: nested,
      }),
    );
  }
}

function fallbackConversationText(type: 'start' | 'continue' | 'leave') {
  if (type === 'leave') return '我先去处理点事情，稍后再聊。';
  if (type === 'start') return '你好，我在这附近逛逛，有空可以聊聊。';
  return '我先整理下思路，稍后继续。';
}

async function recordSpokenEvent(
  ctx: any,
  args: {
    ts: number;
    type: 'AgentSpokePartial' | 'AgentSpoke';
    agentId: string;
    operationId: string;
    text: string;
    messageUuid: string;
    conversationId: string;
    otherPlayerId: string;
    messageType: 'start' | 'continue' | 'leave';
  },
) {
  const text = String(args.text ?? '').trim();
  if (!text) return;
  await ctx.runMutation(internal.clawtizen.state.recordEvent, {
    ts: args.ts,
    type: args.type,
    agentId: args.agentId,
    traceId: args.operationId,
    payload: {
      text,
      messageUuid: args.messageUuid,
      conversationId: args.conversationId,
      toPlayerId: args.otherPlayerId,
      messageType: args.messageType,
      partial: args.type === 'AgentSpokePartial',
    },
  });
}

export const agentRememberConversation = internalAction({
  args: {
    worldId: v.id('worlds'),
    playerId,
    agentId,
    conversationId,
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      await rememberConversation(
        ctx,
        args.worldId,
        args.agentId as GameId<'agents'>,
        args.playerId as GameId<'players'>,
        args.conversationId as GameId<'conversations'>,
      );
    } catch (err) {
      await logFallback(ctx, {
        phase: 'remember_conversation',
        worldId: String(args.worldId),
        agentId: String(args.agentId),
        operationId: args.operationId,
        error: err,
      });
    } finally {
      await sleep(Math.random() * 1000);
      try {
        await ctx.runMutation(api.aiTown.main.sendInput, {
          worldId: args.worldId,
          name: 'finishRememberConversation',
          args: {
            agentId: args.agentId,
            operationId: args.operationId,
          },
        });
      } catch (err) {
        await logFallback(ctx, {
          phase: 'remember_conversation_finish',
          worldId: String(args.worldId),
          agentId: String(args.agentId),
          operationId: args.operationId,
          error: err,
        });
      }
    }
  },
});

export const agentGenerateMessage = internalAction({
  args: {
    worldId: v.id('worlds'),
    playerId,
    agentId,
    conversationId,
    otherPlayerId: playerId,
    operationId: v.string(),
    type: v.union(v.literal('start'), v.literal('continue'), v.literal('leave')),
    messageUuid: v.string(),
  },
  handler: async (ctx, args) => {
    let completionFn;
    switch (args.type) {
      case 'start':
        completionFn = startConversationMessage;
        break;
      case 'continue':
        completionFn = continueConversationMessage;
        break;
      case 'leave':
        completionFn = leaveConversationMessage;
        break;
      default:
        assertNever(args.type);
    }
    let text = fallbackConversationText(args.type);
    let lastPartialEmitTs = 0;
    let lastPartialText = '';
    try {
      text = await completionFn(
        ctx,
        args.worldId,
        args.conversationId as GameId<'conversations'>,
        args.playerId as GameId<'players'>,
        args.otherPlayerId as GameId<'players'>,
        {
          onPartial: async (partial) => {
            const now = Date.now();
            const normalized = String(partial ?? '').trim();
            if (!normalized || normalized === lastPartialText) return;
            // Avoid flooding writes while still giving a streaming feel.
            if (now - lastPartialEmitTs < 140 && normalized.length - lastPartialText.length < 6) {
              return;
            }
            lastPartialEmitTs = now;
            lastPartialText = normalized;
            await recordSpokenEvent(ctx, {
              ts: now,
              type: 'AgentSpokePartial',
              agentId: String(args.agentId),
              operationId: args.operationId,
              text: normalized,
              messageUuid: args.messageUuid,
              conversationId: String(args.conversationId),
              otherPlayerId: String(args.otherPlayerId),
              messageType: args.type,
            });
          },
        },
      );
    } catch (err) {
      await logFallback(ctx, {
        phase: 'generate_message_text',
        worldId: String(args.worldId),
        agentId: String(args.agentId),
        operationId: args.operationId,
        error: err,
        extra: { messageType: args.type, fallbackText: text },
      });
    }
    if (!String(text ?? '').trim()) {
      text = fallbackConversationText(args.type);
    }
    await recordSpokenEvent(ctx, {
      ts: Date.now(),
      type: 'AgentSpoke',
      agentId: String(args.agentId),
      operationId: args.operationId,
      text,
      messageUuid: args.messageUuid,
      conversationId: String(args.conversationId),
      otherPlayerId: String(args.otherPlayerId),
      messageType: args.type,
    });

    try {
      await ctx.runMutation(internal.aiTown.agent.agentSendMessage, {
        worldId: args.worldId,
        conversationId: args.conversationId,
        agentId: args.agentId,
        playerId: args.playerId,
        text,
        messageUuid: args.messageUuid,
        leaveConversation: args.type === 'leave',
        operationId: args.operationId,
      });
    } catch (err) {
      await logFallback(ctx, {
        phase: 'generate_message_send',
        worldId: String(args.worldId),
        agentId: String(args.agentId),
        operationId: args.operationId,
        error: err,
        extra: { messageType: args.type },
      });
      // Ensure this operation doesn't block the agent loop on send failures.
      try {
        await ctx.runMutation(api.aiTown.main.sendInput, {
          worldId: args.worldId,
          name: 'agentFinishSendingMessage',
          args: {
            agentId: args.agentId,
            conversationId: args.conversationId,
            timestamp: Date.now(),
            operationId: args.operationId,
            leaveConversation: false,
          },
        });
      } catch (finishErr) {
        await logFallback(ctx, {
          phase: 'generate_message_finish_fallback',
          worldId: String(args.worldId),
          agentId: String(args.agentId),
          operationId: args.operationId,
          error: finishErr,
        });
      }
    }
  },
});

export const agentDoSomething = internalAction({
  args: {
    worldId: v.id('worlds'),
    player: v.object(serializedPlayer),
    agent: v.object(serializedAgent),
    map: v.object(serializedWorldMap),
    otherFreePlayers: v.array(v.object(serializedPlayer)),
    otherAgents: v.array(v.object(serializedAgent)),
    operationId: v.string(),
  },
  handler: async (ctx, args) => {
    const { player, agent } = args;
    const map = new WorldMap(args.map);
    const now = Date.now();
    const justLeftConversation =
      agent.lastConversation && now < agent.lastConversation + CONVERSATION_COOLDOWN;
    const recentlyAttemptedInvite =
      agent.lastInviteAttempt && now < agent.lastInviteAttempt + CONVERSATION_COOLDOWN;
    const recentActivity = player.activity && now < player.activity.until + ACTIVITY_COOLDOWN;

    const tileContext = sampleTileContext(
      map,
      Math.floor(player.position.x),
      Math.floor(player.position.y),
      2
    );
    const goalHint = buildNearbyGoalHint(
      {
        x: Math.floor(player.position.x),
        y: Math.floor(player.position.y)
      },
      6
    );

    let decision: any;
    try {
      decision = await ctx.runAction(internal.clawtizen.agentBrain.decideAction, {
        worldId: args.worldId,
        agentId: agent.id,
        playerId: player.id,
        position: player.position,
        otherPlayers: args.otherFreePlayers.map((p) => ({ id: p.id, position: p.position })),
        otherAgents: args.otherAgents.map((a) => ({ id: a.id, playerId: a.playerId })),
        tileContext,
        goalHint,
        operationId: args.operationId,
      });
    } catch (err) {
      await logFallback(ctx, {
        phase: 'do_something_decide',
        worldId: String(args.worldId),
        agentId: String(agent.id),
        operationId: args.operationId,
        error: err,
      });
      decision = {
        type: 'move',
        agentId: agent.id,
        to: wanderDestination(map),
      };
    }

    try {
      await ctx.runMutation(internal.clawtizen.state.applyAction, {
        worldId: args.worldId,
        action: decision,
        now,
      });
    } catch (err) {
      await logFallback(ctx, {
        phase: 'do_something_apply',
        worldId: String(args.worldId),
        agentId: String(agent.id),
        operationId: args.operationId,
        error: err,
        extra: { decisionType: decision?.type },
      });
      decision = {
        type: 'move',
        agentId: agent.id,
        to: wanderDestination(map),
      };
    }

    let destination: { x: number; y: number } | undefined;
    let invitee: string | undefined;
    let activity:
      | {
          description: string;
          emoji?: string;
          until: number;
        }
      | undefined;

    if (decision.type === 'move') {
      destination = {
        x: Math.max(0, Math.min(map.width - 1, Math.floor(decision.to.x))),
        y: Math.max(0, Math.min(map.height - 1, Math.floor(decision.to.y))),
      };
    }

    if (decision.type === 'leisure') {
      const fallback = ACTIVITIES[Math.floor(Math.random() * ACTIVITIES.length)];
      activity = {
        description: decision.activity || fallback.description,
        emoji: fallback.emoji,
        until: Date.now() + fallback.duration,
      };
    }

    if (decision.type === 'talk' && !justLeftConversation && !recentlyAttemptedInvite) {
      if (decision.toAgentId) {
        const match = args.otherAgents.find((a) => a.id === decision.toAgentId);
        if (match) {
          invitee = match.playerId;
        }
      }
      if (!invitee && args.otherFreePlayers.length > 0) {
        const candidate = await ctx.runQuery(internal.aiTown.agent.findConversationCandidate, {
          now,
          worldId: args.worldId,
          player: args.player,
          otherFreePlayers: args.otherFreePlayers,
        });
        invitee = candidate ?? undefined;
      }
    }

    if (!destination && !invitee && !activity) {
      if (!player.pathfinding && !recentActivity && !justLeftConversation) {
        const fallback = ACTIVITIES[Math.floor(Math.random() * ACTIVITIES.length)];
        activity = {
          description: fallback.description,
          emoji: fallback.emoji,
          until: Date.now() + fallback.duration,
        };
      } else if (!player.pathfinding) {
        destination = wanderDestination(map);
      }
    }

    await sleep(Math.random() * 1000);
    try {
      await ctx.runMutation(api.aiTown.main.sendInput, {
        worldId: args.worldId,
        name: 'finishDoSomething',
        args: {
          operationId: args.operationId,
          agentId: agent.id,
          destination,
          invitee,
          activity,
        },
      });
    } catch (err) {
      await logFallback(ctx, {
        phase: 'do_something_finish',
        worldId: String(args.worldId),
        agentId: String(agent.id),
        operationId: args.operationId,
        error: err,
      });
    }
  },
});

function wanderDestination(worldMap: WorldMap) {
  // Wander someonewhere at least one tile away from the edge.
  return {
    x: 1 + Math.floor(Math.random() * (worldMap.width - 2)),
    y: 1 + Math.floor(Math.random() * (worldMap.height - 2)),
  };
}

function sampleTileContext(
  map: WorldMap,
  centerX: number,
  centerY: number,
  radius: number
): {
  currentObjectTileIds: number[];
  currentBgTileIds: number[];
  nearObjectTileIds: number[];
  nearBgTileIds: number[];
} {
  const clampX = (x: number) => Math.max(0, Math.min(map.width - 1, x));
  const clampY = (y: number) => Math.max(0, Math.min(map.height - 1, y));
  const cx = clampX(centerX);
  const cy = clampY(centerY);

  const readAt = (layers: number[][][], x: number, y: number): number[] =>
    layers.map((layer) => layer[x]?.[y] ?? -1).filter((id) => id >= 0);

  const currentObjectTileIds = readAt(map.objectTiles, cx, cy);
  const currentBgTileIds = readAt(map.bgTiles, cx, cy);

  const nearObj = new Set<number>();
  const nearBg = new Set<number>();
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dy = -radius; dy <= radius; dy++) {
      if (dx === 0 && dy === 0) continue;
      const x = clampX(cx + dx);
      const y = clampY(cy + dy);
      for (const id of readAt(map.objectTiles, x, y)) nearObj.add(id);
      for (const id of readAt(map.bgTiles, x, y)) nearBg.add(id);
    }
  }

  return {
    currentObjectTileIds,
    currentBgTileIds,
    nearObjectTileIds: [...nearObj].slice(0, 24),
    nearBgTileIds: [...nearBg].slice(0, 24),
  };
}
