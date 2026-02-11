import type { AgentAction } from "@clawtizen/shared";
import type { WorldStore } from "./store.js";
import { tickAgent } from "./agents.js";
import type { LlmClient, LlmContext } from "../llm/client.js";
import type { LlmBudget } from "../llm/budget.js";
import { economySettings } from "./economy.js";

export interface TickOptions {
  tickMs: number;
  agentCooldownMs: number;
  seed: number;
  llmClient?: LlmClient;
  llmBudget?: LlmBudget;
  planCadenceMs: number;
  enqueue?: (action: AgentAction) => void;
}

export const startTickLoop = (store: WorldStore, options: TickOptions): NodeJS.Timer => {
  let running = false;
  let planCycle = store.getState().planCycle ?? 0;
  let nextPlanAt = store.getState().planNextAt ?? Date.now() + options.planCadenceMs;
  store.setPlanCadence(planCycle, nextPlanAt, options.planCadenceMs);
  return setInterval(() => {
    if (running) return;
    running = true;
    const run = async () => {
      const now = Date.now();
      if (now >= nextPlanAt) {
        planCycle += 1;
        nextPlanAt = now + options.planCadenceMs;
        if (options.llmBudget) options.llmBudget.reset();
        store.setPlanCadence(planCycle, nextPlanAt, options.planCadenceMs);
        const agents = store.listAgents();
        for (let idx = 0; idx < agents.length; idx += 1) {
          const agent = agents[idx];
          if (agent.isExternal) continue;
          if (agent.wage > 0) {
            store.adjustBalance(agent.id, agent.wage, "salary");
          }
          const rulePlan = buildRulePlan(agent);
          let plan = rulePlan;
          let source: "rule" | "llm" = "rule";
          if (options.llmClient && options.llmBudget && shouldTriggerLlmPlan(agent, planCycle)) {
            if (options.llmBudget.consume(agent.id)) {
              const context: LlmContext = {
                relations: buildTopRelations(store, agent.id),
                economyHint: buildEconomyHint()
              };
              const llmPlan = await options.llmClient.generatePlan(agent, context);
              if (llmPlan?.plan) {
                plan = llmPlan.plan;
                source = "llm";
                if (llmPlan.thought) {
                  store.agentThink(agent.id, llmPlan.thought, llmPlan._meta?.model);
                }
              }
            }
          }
          store.updatePlan(agent.id, plan, source, planCycle);
        }
      }
      const agents = store.listAgents();
      for (let idx = 0; idx < agents.length; idx += 1) {
        const agent = agents[idx];
        if (agent.isExternal) {
          continue;
        }
        if (now - agent.lastActionAt < options.agentCooldownMs) {
          continue;
        }
        const action = await tickAgent(
          store,
          agent,
          now,
          options.seed + idx * 13,
          options.llmClient,
          options.llmBudget
        );
        store.upsertAgent(agent);
        if (action) {
          if (options.enqueue) {
            options.enqueue(action);
          } else {
            store.applyAction(action);
          }
        }
      }
      maybePeerTrade(store);
    };
    void run().finally(() => {
      running = false;
    });
  }, options.tickMs);
};

const buildRulePlan = (agent: { stats: { hunger: number; energy: number }; balance: number; wage: number }) => {
  const lines = [];
  if (agent.balance < economySettings.lowBalanceThreshold) {
    lines.push("优先补足余额，安排一次工作。");
  } else {
    lines.push("保持资产充足，观察价格与需求。");
  }
  if (agent.stats.hunger > 60) {
    lines.push("尽快去咖啡馆补充能量。");
  } else if (agent.stats.energy < 40) {
    lines.push("安排短暂休息，避免精力见底。");
  } else {
    lines.push("巡游镇区，寻找可交易机会。");
  }
  if (agent.wage > 0) {
    lines.push(`工资结算：每刻 +${agent.wage}。`);
  }
  return lines.join(" ");
};

const shouldTriggerLlmPlan = (agent: { plan?: { cycle: number }; stats: { hunger: number }; balance: number }, cycle: number) => {
  if (!agent.plan) return true;
  if (agent.plan.cycle < cycle - 1) return true;
  if (agent.balance < economySettings.lowBalanceThreshold) return true;
  if (agent.stats.hunger > 75) return true;
  return Math.random() < 0.18;
};

const maybePeerTrade = (store: WorldStore) => {
  if (Math.random() > 0.12) return;
  const agents = store.listAgents().filter((agent) => !agent.isExternal);
  if (agents.length < 2) return;
  const buyer = agents[Math.floor(Math.random() * agents.length)];
  let seller = buyer;
  let guard = 0;
  while (seller.id === buyer.id && guard < 5) {
    seller = agents[Math.floor(Math.random() * agents.length)];
    guard += 1;
  }
  if (buyer.id === seller.id) return;
  const amount = 8 + Math.floor(Math.random() * 12);
  const item = "协作咨询";
  store.peerTrade(buyer.id, seller.id, amount, item, "town");
};

const buildTopRelations = (store: WorldStore, agentId: string) => {
  const agent = store.getAgent(agentId);
  if (!agent?.relationships) return [];
  const entries = Object.entries(agent.relationships).map(([id, rel]) => ({ id, ...rel }));
  entries.sort((a, b) => b.affinity + b.romance - (a.affinity + a.romance));
  return entries.slice(0, 3).map((rel) => {
    const other = store.getAgent(rel.id);
    return {
      id: rel.id,
      name: other?.name ?? rel.id,
      affinity: rel.affinity,
      romance: rel.romance,
      trust: rel.trust,
      status: rel.status
    };
  });
};

const buildEconomyHint = () => {
  const venues = economySettings.venues
    .map((venue) => `${venue.id}(${venue.name}) ${Object.entries(venue.menu).map(([k, v]) => `${k}:${v}`).join(",")}`)
    .join("；");
  return `货币:${economySettings.currency}；场所:${venues}`;
};
