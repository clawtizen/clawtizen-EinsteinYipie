import { v } from 'convex/values';
import { ActionCtx, DatabaseReader, internalMutation, internalQuery } from '../_generated/server';
import { Doc, Id } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import { LLMMessage, chatCompletion, fetchEmbedding } from '../util/llm';
import { asyncMap } from '../util/asyncMap';
import { GameId, agentId, conversationId, playerId } from '../aiTown/ids';
import { SerializedPlayer } from '../aiTown/player';
import { memoryFields } from './schema';

// How long to wait before updating a memory's last access time.
export const MEMORY_ACCESS_THROTTLE = 300_000; // In ms
// We fetch 10x the number of memories by relevance, to have more candidates
// for sorting by relevance + recency + importance.
const MEMORY_OVERFETCH = 10;
const MEMORY_RECENT_CANDIDATES = Number(process.env.MEMORY_RECENT_CANDIDATES ?? 12) || 12;
const MEMORY_IMPORTANT_CANDIDATES = Number(process.env.MEMORY_IMPORTANT_CANDIDATES ?? 12) || 12;
const MEMORY_RELEVANCE_WEIGHT = Number(process.env.MEMORY_RELEVANCE_WEIGHT ?? 3) || 3;
const MEMORY_IMPORTANCE_WEIGHT = Number(process.env.MEMORY_IMPORTANCE_WEIGHT ?? 2) || 2;
const MEMORY_RECENCY_WEIGHT = Number(process.env.MEMORY_RECENCY_WEIGHT ?? 0.5) || 0.5;
const REFLECTION_IMPORTANCE_THRESHOLD =
  Number(process.env.REFLECTION_IMPORTANCE_THRESHOLD ?? 70) || 70;
const REFLECTION_MIN_NEW_MEMORIES = Number(process.env.REFLECTION_MIN_NEW_MEMORIES ?? 8) || 8;
const selfInternal = internal.agent.memory;

export type Memory = Doc<'memories'>;
export type MemoryType = Memory['data']['type'];
export type MemoryOfType<T extends MemoryType> = Omit<Memory, 'data'> & {
  data: Extract<Memory['data'], { type: T }>;
};

export async function rememberConversation(
  ctx: ActionCtx,
  worldId: Id<'worlds'>,
  agentId: GameId<'agents'>,
  playerId: GameId<'players'>,
  conversationId: GameId<'conversations'>,
) {
  const data = await ctx.runQuery(selfInternal.loadConversation, {
    worldId,
    playerId,
    conversationId,
  });
  const { player, otherPlayer } = data;
  const messages = await ctx.runQuery(selfInternal.loadMessages, { worldId, conversationId });
  if (!messages.length) {
    return;
  }

  const llmMessages: LLMMessage[] = [
    {
      role: 'user',
      content: `你是${player.name}，你刚刚和${otherPlayer.name}结束了一段对话。
请用第一人称（“我”）总结这次对话，补充你对这次互动的主观感受（喜欢/不喜欢/中立及原因）。
输出 1-3 句中文，不要编造对话中不存在的细节。`,
    },
  ];
  const authors = new Set<GameId<'players'>>();
  for (const message of messages) {
    const author = message.author === player.id ? player : otherPlayer;
    authors.add(author.id as GameId<'players'>);
    const recipient = message.author === player.id ? otherPlayer : player;
    llmMessages.push({
      role: 'user',
      content: `${author.name}对${recipient.name}说：${message.text}`,
    });
  }
  llmMessages.push({ role: 'user', content: '总结：' });
  const { content } = await chatCompletion({
    messages: llmMessages,
    max_tokens: 500,
  });
  const description = `与${otherPlayer.name}在${new Date(
    data.conversation._creationTime,
  ).toLocaleString()}的对话总结：${content}`;
  const importance = await calculateImportance(description);
  const { embedding } = await fetchEmbedding(description);
  authors.delete(player.id as GameId<'players'>);
  await ctx.runMutation(selfInternal.insertMemory, {
    agentId,
    playerId: player.id,
    description,
    importance,
    lastAccess: messages[messages.length - 1]._creationTime,
    data: {
      type: 'conversation',
      conversationId,
      playerIds: [...authors],
    },
    embedding,
  });
  await reflectOnMemories(ctx, worldId, playerId);
  return description;
}

export const loadConversation = internalQuery({
  args: {
    worldId: v.id('worlds'),
    playerId,
    conversationId,
  },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) {
      throw new Error(`World ${args.worldId} not found`);
    }
    const player = world.players.find((p) => p.id === args.playerId);
    if (!player) {
      throw new Error(`Player ${args.playerId} not found`);
    }
    const playerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .first();
    if (!playerDescription) {
      throw new Error(`Player description for ${args.playerId} not found`);
    }
    const conversation = await ctx.db
      .query('archivedConversations')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('id', args.conversationId))
      .first();
    if (!conversation) {
      throw new Error(`Conversation ${args.conversationId} not found`);
    }
    const otherParticipator = await ctx.db
      .query('participatedTogether')
      .withIndex('conversation', (q) =>
        q
          .eq('worldId', args.worldId)
          .eq('player1', args.playerId)
          .eq('conversationId', args.conversationId),
      )
      .first();
    if (!otherParticipator) {
      throw new Error(
        `Couldn't find other participant in conversation ${args.conversationId} with player ${args.playerId}`,
      );
    }
    const otherPlayerId = otherParticipator.player2;
    let otherPlayer: SerializedPlayer | Doc<'archivedPlayers'> | null =
      world.players.find((p) => p.id === otherPlayerId) ?? null;
    if (!otherPlayer) {
      otherPlayer = await ctx.db
        .query('archivedPlayers')
        .withIndex('worldId', (q) => q.eq('worldId', world._id).eq('id', otherPlayerId))
        .first();
    }
    if (!otherPlayer) {
      throw new Error(`Conversation ${args.conversationId} other player not found`);
    }
    const otherPlayerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('playerId', otherPlayerId))
      .first();
    if (!otherPlayerDescription) {
      throw new Error(`Player description for ${otherPlayerId} not found`);
    }
    return {
      player: { ...player, name: playerDescription.name },
      conversation,
      otherPlayer: { ...otherPlayer, name: otherPlayerDescription.name },
    };
  },
});

export async function searchMemories(
  ctx: ActionCtx,
  playerId: GameId<'players'>,
  searchEmbedding: number[],
  n: number = 3,
) {
  const candidates = await ctx.vectorSearch('memoryEmbeddings', 'embedding', {
    vector: searchEmbedding,
    filter: (q) => q.eq('playerId', playerId),
    limit: n * MEMORY_OVERFETCH,
  });
  const rankedMemories = await ctx.runMutation(selfInternal.rankAndTouchMemories, {
    candidates,
    n,
  });
  return rankedMemories.map(({ memory }) => memory);
}

function makeRange(values: number[]) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  return [min, max] as const;
}

function normalize(value: number, range: readonly [number, number]) {
  const [min, max] = range;
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) {
    return 0;
  }
  if (max <= min) {
    return 0.5;
  }
  return (value - min) / (max - min);
}

export const rankAndTouchMemories = internalMutation({
  args: {
    candidates: v.array(v.object({ _id: v.id('memoryEmbeddings'), _score: v.number() })),
    n: v.number(),
  },
  handler: async (ctx, args) => {
    const ts = Date.now();
    const relatedFromVector = await asyncMap(args.candidates, async ({ _id }) => {
      const memory = await ctx.db
        .query('memories')
        .withIndex('embeddingId', (q) => q.eq('embeddingId', _id))
        .first();
      if (!memory) throw new Error(`Memory for embedding ${_id} not found`);
      return memory;
    });

    if (relatedFromVector.length === 0) {
      return [];
    }

    const playerId = relatedFromVector[0].playerId;
    const recentMemories = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', playerId))
      .order('desc')
      .take(Math.max(1, MEMORY_RECENT_CANDIDATES));
    const importantWindow = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', playerId))
      .order('desc')
      .take(Math.max(24, MEMORY_IMPORTANT_CANDIDATES * 4));
    const importantMemories = [...importantWindow]
      .sort((a, b) => b.importance - a.importance)
      .slice(0, Math.max(1, MEMORY_IMPORTANT_CANDIDATES));

    const byId = new Map<string, (typeof relatedFromVector)[number]>();
    for (const memory of [...relatedFromVector, ...recentMemories, ...importantMemories]) {
      byId.set(String(memory._id), memory);
    }
    const candidateMemories = [...byId.values()];

    const relevanceByEmbedding = new Map(args.candidates.map((entry) => [String(entry._id), entry._score]));
    const defaultRelevance =
      args.candidates.length > 0
        ? Math.min(...args.candidates.map((candidate) => candidate._score))
        : 0;
    const relevanceScore = candidateMemories.map((memory) => {
      const score = relevanceByEmbedding.get(String(memory.embeddingId));
      return Number.isFinite(score) ? Number(score) : defaultRelevance;
    });
    const recencyScore = candidateMemories.map((memory) => {
      const hoursSinceAccess = (ts - memory.lastAccess) / 1000 / 60 / 60;
      return 0.99 ** Math.floor(hoursSinceAccess);
    });
    const relevanceRange = makeRange(relevanceScore);
    const importanceRange = makeRange(candidateMemories.map((m) => m.importance));
    const recencyRange = makeRange(recencyScore);
    const memoryScores = candidateMemories.map((memory, idx) => ({
      memory,
      overallScore:
        MEMORY_RELEVANCE_WEIGHT * normalize(relevanceScore[idx], relevanceRange) +
        MEMORY_IMPORTANCE_WEIGHT * normalize(memory.importance, importanceRange) +
        MEMORY_RECENCY_WEIGHT * normalize(recencyScore[idx], recencyRange),
    }));
    memoryScores.sort((a, b) => b.overallScore - a.overallScore);
    const accessed = memoryScores.slice(0, args.n);
    await asyncMap(accessed, async ({ memory }) => {
      if (memory.lastAccess < ts - MEMORY_ACCESS_THROTTLE) {
        await ctx.db.patch(memory._id, { lastAccess: ts });
      }
    });
    return accessed;
  },
});

export const loadMessages = internalQuery({
  args: {
    worldId: v.id('worlds'),
    conversationId,
  },
  handler: async (ctx, args): Promise<Doc<'messages'>[]> => {
    const messages = await ctx.db
      .query('messages')
      .withIndex('conversationId', (q) =>
        q.eq('worldId', args.worldId).eq('conversationId', args.conversationId),
      )
      .collect();
    return messages;
  },
});

async function calculateImportance(description: string) {
  const { content: importanceRaw } = await chatCompletion({
    messages: [
      {
        role: 'user',
        content: `请按 0 到 9 对下述记忆的重要性打分：0=非常日常，9=非常重大。
记忆：${description}
仅输出一个数字（例如 5）。`,
      },
    ],
    temperature: 0.0,
    max_tokens: 1,
  });

  let importance = parseFloat(importanceRaw);
  if (isNaN(importance)) {
    importance = +(importanceRaw.match(/\d+/)?.[0] ?? NaN);
  }
  if (isNaN(importance)) {
    console.debug('Could not parse memory importance from: ', importanceRaw);
    importance = 5;
  }
  return importance;
}

function parseReflectionInsights(raw: string): { insight: string; statementIds: number[] }[] | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const tryParse = (candidate: string) => {
    try {
      const parsed = JSON.parse(candidate);
      if (!Array.isArray(parsed)) return null;
      const normalized = parsed
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const insight = String((item as any).insight ?? '').trim();
          const statementIds = Array.isArray((item as any).statementIds)
            ? (item as any).statementIds
                .map((value: unknown) => Number(value))
                .filter((value: number) => Number.isInteger(value) && value >= 0)
            : [];
          if (!insight) return null;
          return { insight, statementIds };
        })
        .filter(Boolean) as { insight: string; statementIds: number[] }[];
      return normalized.length > 0 ? normalized : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(text);
  if (direct) return direct;

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const fencedParsed = tryParse(fenced[1].trim());
    if (fencedParsed) return fencedParsed;
  }

  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start >= 0 && end > start) {
    return tryParse(text.slice(start, end + 1));
  }
  return null;
}

const { embeddingId: _embeddingId, ...memoryFieldsWithoutEmbeddingId } = memoryFields;

export const insertMemory = internalMutation({
  args: {
    agentId,
    embedding: v.array(v.float64()),
    ...memoryFieldsWithoutEmbeddingId,
  },
  handler: async (ctx, { agentId: _, embedding, ...memory }): Promise<void> => {
    const embeddingId = await ctx.db.insert('memoryEmbeddings', {
      playerId: memory.playerId,
      embedding,
    });
    await ctx.db.insert('memories', {
      ...memory,
      embeddingId,
    });
  },
});

export const insertReflectionMemories = internalMutation({
  args: {
    worldId: v.id('worlds'),
    playerId,
    reflections: v.array(
      v.object({
        description: v.string(),
        relatedMemoryIds: v.array(v.id('memories')),
        importance: v.number(),
        embedding: v.array(v.float64()),
      }),
    ),
  },
  handler: async (ctx, { playerId, reflections }) => {
    const lastAccess = Date.now();
    for (const { embedding, relatedMemoryIds, ...rest } of reflections) {
      const embeddingId = await ctx.db.insert('memoryEmbeddings', {
        playerId,
        embedding,
      });
      await ctx.db.insert('memories', {
        playerId,
        embeddingId,
        lastAccess,
        ...rest,
        data: {
          type: 'reflection',
          relatedMemoryIds,
        },
      });
    }
  },
});

async function reflectOnMemories(
  ctx: ActionCtx,
  worldId: Id<'worlds'>,
  playerId: GameId<'players'>,
) {
  const { memories, lastReflectionTs, name } = await ctx.runQuery(
    internal.agent.memory.getReflectionMemories,
    {
      worldId,
      playerId,
      numberOfItems: 100,
    },
  );

  const newMemories = memories.filter((m) => m._creationTime > (lastReflectionTs ?? 0));
  const sumOfImportanceScore = newMemories.reduce((acc, curr) => acc + curr.importance, 0);
  const shouldReflect =
    newMemories.length >= REFLECTION_MIN_NEW_MEMORIES &&
    sumOfImportanceScore >= REFLECTION_IMPORTANCE_THRESHOLD;

  if (!shouldReflect) {
    return false;
  }
  console.debug(
    `Reflecting memories for ${name}: new=${newMemories.length}, sumImportance=${sumOfImportanceScore}`,
  );
  const prompt = [
    `你是${name}。下面是最近与你相关的记忆陈述，请提炼 3 条高层洞见，帮助你后续决策。`,
    '仅输出 JSON 数组，不要输出解释性文本。',
    '格式严格为: [{"insight":"...","statementIds":[0,3]}, ...]',
    'statementIds 必须引用下方陈述编号。',
  ];
  memories.forEach((m, idx) => {
    prompt.push(`${idx}. ${m.description}`);
  });
  prompt.push('请确保 insight 是简洁中文短句，避免空话。');

  const { content: reflection } = await chatCompletion({
    messages: [
      {
        role: 'user',
        content: prompt.join('\n'),
      },
    ],
  });

  try {
    const insights = parseReflectionInsights(reflection);
    if (!insights) {
      console.error('error parsing reflection insights');
      console.debug('reflection', reflection);
      return false;
    }
    const memoriesToSave = await asyncMap(insights, async (item) => {
      const relatedMemoryIds = item.statementIds
        .map((idx: number) => memories[idx]?._id)
        .filter(Boolean) as Id<'memories'>[];
      const importance = await calculateImportance(item.insight);
      const { embedding } = await fetchEmbedding(item.insight);
      console.debug('adding reflection memory...', item.insight);
      return {
        description: item.insight,
        embedding,
        importance,
        relatedMemoryIds,
      };
    });

    await ctx.runMutation(selfInternal.insertReflectionMemories, {
      worldId,
      playerId,
      reflections: memoriesToSave,
    });
  } catch (e) {
    console.error('error saving or parsing reflection', e);
    console.debug('reflection', reflection);
    return false;
  }
  return true;
}
export const getReflectionMemories = internalQuery({
  args: { worldId: v.id('worlds'), playerId, numberOfItems: v.number() },
  handler: async (ctx, args) => {
    const world = await ctx.db.get(args.worldId);
    if (!world) {
      throw new Error(`World ${args.worldId} not found`);
    }
    const player = world.players.find((p) => p.id === args.playerId);
    if (!player) {
      throw new Error(`Player ${args.playerId} not found`);
    }
    const playerDescription = await ctx.db
      .query('playerDescriptions')
      .withIndex('worldId', (q) => q.eq('worldId', args.worldId).eq('playerId', args.playerId))
      .first();
    if (!playerDescription) {
      throw new Error(`Player description for ${args.playerId} not found`);
    }
    const memories = await ctx.db
      .query('memories')
      .withIndex('playerId', (q) => q.eq('playerId', player.id))
      .order('desc')
      .take(args.numberOfItems);

    const lastReflection = await ctx.db
      .query('memories')
      .withIndex('playerId_type', (q) =>
        q.eq('playerId', args.playerId).eq('data.type', 'reflection'),
      )
      .order('desc')
      .first();

    return {
      name: playerDescription.name,
      memories,
      lastReflectionTs: lastReflection?._creationTime,
    };
  },
});

export async function latestMemoryOfType<T extends MemoryType>(
  db: DatabaseReader,
  playerId: GameId<'players'>,
  type: T,
) {
  const entry = await db
    .query('memories')
    .withIndex('playerId_type', (q) => q.eq('playerId', playerId).eq('data.type', type))
    .order('desc')
    .first();
  if (!entry) return null;
  return entry as MemoryOfType<T>;
}
