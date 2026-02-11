import { Infer, v } from 'convex/values';

export const bridgeEvent = v.object({
  idempotencyKey: v.string(),
  traceId: v.optional(v.string()),
  kind: v.string(),
  version: v.number(),
  ts: v.number(),
  source: v.optional(v.string()),
  agentId: v.optional(v.string()),
  sceneId: v.optional(v.string()),
  eventType: v.optional(v.string()),
  payload: v.optional(v.any()),
  raw: v.optional(v.any()),
});

export type BridgeEvent = Infer<typeof bridgeEvent>;
