import { v } from 'convex/values';
import { defineTable } from 'convex/server';

export const bridgeTables = {
  bridgeEvents: defineTable({
    idempotencyKey: v.string(),
    traceId: v.optional(v.string()),
    kind: v.string(),
    version: v.number(),
    ts: v.number(),
    receivedAt: v.number(),
    source: v.optional(v.string()),
    agentId: v.optional(v.string()),
    sceneId: v.optional(v.string()),
    eventType: v.optional(v.string()),
    payload: v.optional(v.any()),
    raw: v.optional(v.any()),
  })
    .index('idempotencyKey', ['idempotencyKey'])
    .index('traceId', ['traceId'])
    .index('kind', ['kind', 'ts'])
    .index('agentId', ['agentId', 'ts']),

  bridgeNonces: defineTable({
    nonce: v.string(),
    ts: v.number(),
    receivedAt: v.number(),
  }).index('nonce', ['nonce']),

  bridgeBalances: defineTable({
    agentId: v.string(),
    currency: v.string(),
    balance: v.number(),
    updatedAt: v.number(),
    lastIdempotencyKey: v.string(),
  }).index('agentCurrency', ['agentId', 'currency']),

  bridgeAgents: defineTable({
    agentId: v.string(),
    name: v.optional(v.string()),
    x: v.number(),
    y: v.number(),
    balance: v.optional(v.number()),
    isExternal: v.optional(v.boolean()),
    updatedAt: v.number(),
    lastEventId: v.optional(v.string()),
  }).index('agentId', ['agentId']),

  bridgeTrades: defineTable({
    tradeId: v.string(),
    status: v.string(),
    payerId: v.string(),
    payeeId: v.string(),
    amount: v.number(),
    currency: v.string(),
    item: v.string(),
    quantity: v.number(),
    unitPrice: v.number(),
    sceneId: v.string(),
    provider: v.optional(v.string()),
    receiptId: v.optional(v.string()),
    txHash: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('tradeId', ['tradeId']),
};
