import { v } from 'convex/values';
import { defineTable } from 'convex/server';

const stats = v.object({
  hunger: v.number(),
  energy: v.number(),
  mood: v.number(),
  reputation: v.number(),
});

const inventory = v.object({
  berries: v.number(),
  wood: v.number(),
  stone: v.number(),
  fish: v.number(),
});

const relationship = v.object({
  targetId: v.string(),
  affinity: v.number(),
  romance: v.number(),
  trust: v.number(),
  status: v.optional(v.string()),
  lastInteractionAt: v.optional(v.number()),
});

export const clawtizenTables = {
  clawtizenTreasury: defineTable({
    accountId: v.string(),
    balance: v.number(),
    currency: v.string(),
    chainWallet: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('accountId', ['accountId']),

  clawtizenAgents: defineTable({
    agentId: v.string(),
    name: v.string(),
    persona: v.string(),
    stats,
    inventory,
    balance: v.number(),
    wage: v.number(),
    relationships: v.array(relationship),
    isExternal: v.boolean(),
    lastActionAt: v.number(),
    plan: v.string(),
    planCycle: v.number(),
    planNextAt: v.number(),
    planCadenceMs: v.number(),
    updatedAt: v.number(),
  }).index('agentId', ['agentId']),

  clawtizenEvents: defineTable({
    ts: v.number(),
    type: v.string(),
    agentId: v.optional(v.string()),
    traceId: v.optional(v.string()),
    payload: v.optional(v.any()),
  })
    .index('agentId', ['agentId', 'ts'])
    .index('type', ['type', 'ts']),

  clawtizenTrades: defineTable({
    tradeId: v.string(),
    kind: v.string(),
    payerId: v.string(),
    payeeId: v.string(),
    item: v.string(),
    quantity: v.number(),
    unitPrice: v.number(),
    total: v.number(),
    currency: v.string(),
    sceneId: v.string(),
    status: v.string(),
    provider: v.optional(v.string()),
    receiptId: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index('tradeId', ['tradeId'])
    .index('updatedAt', ['updatedAt'])
    .index('payerUpdatedAt', ['payerId', 'updatedAt'])
    .index('payeeUpdatedAt', ['payeeId', 'updatedAt']),
};
