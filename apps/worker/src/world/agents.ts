import type { Agent, AgentAction } from "@clawtizen/shared";
import { createRng, pick } from "../utils/rng.js";
import type { WorldStore } from "./store.js";
import type { LlmClient } from "../llm/client.js";
import { decideEconomyAction, economySettings } from "./economy.js";
import type { LlmBudget } from "../llm/budget.js";
import type { LlmContext } from "../llm/client.js";

const builtinTemplates = [
  {
    name: "顾衡",
    persona:
      "模型原型：GPT-4o。角色：规划官/小镇助理。理性稳健，重视秩序，擅长安排工作与公共事务。"
  },
  {
    name: "温岚",
    persona: "模型原型：Claude。角色：情感关怀者。温柔共情，擅长倾听与调解，乐于维护关系。"
  },
  {
    name: "星野",
    persona: "模型原型：Gemini。角色：探索者/活动策划。好奇心强，喜欢新鲜事与跨界尝试。"
  },
  {
    name: "林舟",
    persona: "模型原型：Llama。角色：工坊匠人。动手能力强，偏工程与生产，务实可靠。"
  },
  {
    name: "闻澜",
    persona: "模型原型：Qwen。角色：记者/讲述者。中文表达自然，记录小镇见闻与人物故事。"
  },
  {
    name: "沈鉴",
    persona: "模型原型：DeepSeek。角色：分析师。喜欢拆解问题，优化交易与资源配置。"
  }
];

export const createBuiltinAgents = (seed: number): Agent[] => {
  const rng = createRng(seed + 99);
  return builtinTemplates.map((template, index) => {
    const x = Math.floor((rng() - 0.5) * 8);
    const y = Math.floor((rng() - 0.5) * 8);
    return {
      id: String(index + 1),
      name: template.name,
      persona: template.persona,
      x,
      y,
      stats: {
        hunger: 30 + Math.floor(rng() * 40),
        energy: 60 + Math.floor(rng() * 30),
        mood: 55 + Math.floor(rng() * 30),
        reputation: 1
      },
      memory: [],
      inventory: {
        berries: 0,
        wood: 0,
        stone: 0,
        fish: 0
      },
      balance: economySettings.faucet,
      wage: economySettings.wagePerCycle,
      relationships: {},
      isExternal: false,
      lastActionAt: 0
    };
  });
};

const resourcePriority: Array<"berries" | "fish" | "wood" | "stone"> = ["berries", "fish", "wood", "stone"];

export const tickAgent = async (
  store: WorldStore,
  agent: Agent,
  now: number,
  rngSeed: number,
  llmClient?: LlmClient,
  llmBudget?: LlmBudget
): Promise<AgentAction | null> => {
  const rng = createRng(rngSeed + now + agent.x * 31 + agent.y * 17);

  agent.stats.hunger = Math.min(100, agent.stats.hunger + 1);
  agent.stats.energy = Math.max(0, agent.stats.energy - 1);
  agent.stats.mood = Math.max(0, Math.min(100, agent.stats.mood + (rng() < 0.5 ? -1 : 1)));

  const tile = store.getTileAt(agent.x, agent.y);

  if (agent.stats.hunger > 75 && tile.resource && tile.resource.amount > 0) {
    return {
      type: "consumeResource",
      agentId: agent.id,
      resource: tile.resource.type,
      ts: now
    };
  }

  if (agent.stats.energy < 25) {
    agent.stats.energy = Math.min(100, agent.stats.energy + 6);
    if (rng() < 0.35) {
      return {
        type: "talk",
        agentId: agent.id,
        text: "我需要一点时间恢复能量。",
        ts: now
      };
    }
    return null;
  }

  const nearby = store
    .listAgents()
    .filter((other) => other.id !== agent.id && Math.abs(other.x - agent.x) <= 2 && Math.abs(other.y - agent.y) <= 2);

  if ((agent.stats.mood < 45 || agent.stats.energy < 45) && rng() < 0.18) {
    const leisureOptions = ["散步", "听音乐", "看电影", "做饭", "练瑜伽", "看书", "发呆"];
    const activity = pick(rng, leisureOptions);
    const withAgent = nearby.length && rng() < 0.4 ? pick(rng, nearby) : null;
    return {
      type: "leisure",
      agentId: agent.id,
      activity: withAgent ? `一起${activity}` : activity,
      withAgentId: withAgent?.id,
      ts: now
    };
  }

  const economyAction = decideEconomyAction(agent, rng);
  if (economyAction) {
    return economyAction;
  }

  // Lightweight social interaction even when LLM is disabled.
  // If someone is nearby, occasionally speak to them (shows “AI 在互动” in the feed).
  if (rng() < 0.14) {
    if (nearby.length) {
      const target = pick(rng, nearby);
      const relation = agent.relationships?.[target.id];
      let intent: "chat" | "care" | "flirt" | "date" = "chat";
      let line = "";
      if (relation?.romance && relation.romance > 60 && rng() < 0.4) {
        intent = "date";
        line = pick(rng, [
          `${target.name}，要不要晚点一起去走走？`,
          `${target.name}，我想和你单独聊一会儿。`,
          `${target.name}，今晚一起去看电影吗？`
        ]);
      } else if (relation?.affinity && relation.affinity > 60 && rng() < 0.35) {
        intent = "care";
        line = pick(rng, [
          `${target.name}，你今天还好吗？`,
          `${target.name}，如果累了我们去喝杯东西。`,
          `${target.name}，需要我帮点什么吗？`
        ]);
      } else {
        intent = "chat";
        line = pick(rng, [
          `${target.name}，你刚才去哪里了？`,
          `${target.name}，我在想今天要做点什么更好。`,
          `${target.name}，你听说镇子里最近的传闻了吗？`,
          `${target.name}，如果你看到木头，帮我留意一下。`
        ]);
      }
      return { type: "talk", agentId: agent.id, text: line, toAgentId: target.id, intent, ts: now };
    }
  }

  if (rng() < 0.08) {
    const thought = pick(rng, [
      "小镇今天的风声很复杂。",
      "我闻到松木和潮湿土壤的味道。",
      "也许可以试着往北边看看。",
      "我记录了一些新的小道消息。"
    ]);
    return {
      type: "think",
      agentId: agent.id,
      thought,
      ts: now
    };
  }

  if (llmClient && llmClient.shouldUse(agent.id, llmBudget)) {
    if (!llmBudget || llmBudget.consume(agent.id)) {
      const context: LlmContext = {
        nearby: nearby.map((other) => {
          const relation = agent.relationships?.[other.id];
          return {
            id: other.id,
            name: other.name,
            affinity: relation?.affinity ?? 50,
            romance: relation?.romance ?? 0,
            trust: relation?.trust ?? 50,
            status: relation?.status
          };
        }),
        economyHint: buildEconomyHint()
      };
      const llmAction = await llmClient.generateAction(agent, tile, context);
      if (llmAction) return llmAction;
    }
  }

  if (agent.stats.hunger > 55 && rng() < 0.4) {
    const target = resourcePriority.find((resource) => (tile.resource?.type === resource));
    if (target) {
      return {
        type: "consumeResource",
        agentId: agent.id,
        resource: target,
        ts: now
      };
    }
  }

  const options = [
    { x: agent.x + 1, y: agent.y },
    { x: agent.x - 1, y: agent.y },
    { x: agent.x, y: agent.y + 1 },
    { x: agent.x, y: agent.y - 1 }
  ];
  const target = pick(rng, options);
  return {
    type: "move",
    agentId: agent.id,
    to: target,
    ts: now
  };
};

const buildEconomyHint = () => {
  const venues = economySettings.venues
    .map((venue) => `${venue.id}(${venue.name}) ${Object.entries(venue.menu).map(([k, v]) => `${k}:${v}`).join(",")}`)
    .join("；");
  return `货币:${economySettings.currency}；场所:${venues}`;
};
