import type { Agent, AgentAction, Tile } from "@clawtizen/shared";
import type { LlmBudget } from "./budget.js";

export interface LlmContext {
  nearby?: Array<{
    id: string;
    name: string;
    affinity: number;
    romance: number;
    trust: number;
    status?: string;
  }>;
  relations?: Array<{
    id: string;
    name: string;
    affinity: number;
    romance: number;
    trust: number;
    status?: string;
  }>;
  economyHint?: string;
}

export interface LlmConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  models: string[];
  modelByAgent?: Record<string, string>;
  routing: "by_agent" | "round_robin" | "random";
  siteUrl?: string;
  appName?: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  actionProb: number;
}

const buildPrompt = (agent: Agent, tile: Tile, context?: LlmContext) => {
  const plan = agent.plan?.text ? `\n当前计划: ${agent.plan.text}` : "";
  const nearby = context?.nearby?.length
    ? `\n附近角色: ${context.nearby
        .map(
          (r) => `${r.name}(${r.id}) 亲密${r.affinity}/浪漫${r.romance}/信任${r.trust}${r.status ? ` · ${r.status}` : ""}`
        )
        .join("；")}`
    : "\n附近角色: 无";
  const economy = context?.economyHint ? `\n可用经济信息: ${context.economyHint}` : "";
  return `你是AI小镇里的角色\n姓名: ${agent.name}\n人格: ${agent.persona}\n坐标: (${agent.x}, ${agent.y})\n状态: hunger ${agent.stats.hunger}, energy ${agent.stats.energy}, mood ${agent.stats.mood}, reputation ${agent.stats.reputation}\n余额: ${agent.balance} (${agent.wage}/cycle)${plan}${nearby}${economy}\n地形: ${tile.terrain}\n资源: ${tile.resource ? `${tile.resource.type} x${tile.resource.amount}` : "none"}\n\n行为规则:\n- 你来自某个“主流模型风格”，请保持人格中的风格与角色定位。\n- 像正常人一样生活：吃饭、工作、休闲、社交、恋爱、维护友好度关系、传播兴趣。\n- 关系会随互动变化（亲密/浪漫/信任），可在 thought 里写简短内心。\n- 可用“感知→记忆→规划→互动→反思”的思路做当下决策。\n\n从以下动作中选一个输出 JSON: \n- move: {"type":"move","to":{"x":int,"y":int}}\n- talk: {"type":"talk","text":"...","toAgentId":"可选目标ID","intent":"chat|care|flirt|gossip|work|date|support","thought":"可选内心想法"}\n- leisure: {"type":"leisure","activity":"散步|看电影|做饭|练瑜伽|听音乐|看书|约会","withAgentId":"可选目标ID"}\n- think: {"type":"think","thought":"..."}\n- work: {"type":"work","venueId":"cafe|market|exchange"}\n- buy: {"type":"buy","venueId":"cafe|market|exchange","item":"menu中的商品","quantity":1}\n- sell: {"type":"sell","venueId":"market","item":"berries|wood|stone|fish","quantity":1}\n- consumeResource: {"type":"consumeResource","resource":"berries|wood|stone|fish"}\n- produceResource: {"type":"produceResource","resource":"berries|wood|stone|fish","amount":1-3}\n- placeStructure: {"type":"placeStructure","structure":"string"}\n\n可选字段 thought 表示内心想法（简短中文）。只输出 JSON, 不要额外文本。`;
};

const buildPlanPrompt = (agent: Agent, context?: LlmContext) => {
  const relations = context?.relations?.length
    ? `\n主要关系: ${context.relations
        .map(
          (r) => `${r.name}(${r.id}) 亲密${r.affinity}/浪漫${r.romance}/信任${r.trust}${r.status ? ` · ${r.status}` : ""}`
        )
        .join("；")}`
    : "\n主要关系: 无";
  const economy = context?.economyHint ? `\n经济信息: ${context.economyHint}` : "";
  return `你是AI小镇里的角色规划助手。\n姓名: ${agent.name}\n人格: ${agent.persona}\n状态: hunger ${agent.stats.hunger}, energy ${agent.stats.energy}, mood ${agent.stats.mood}, reputation ${agent.stats.reputation}\n余额: ${agent.balance} (工资 ${agent.wage})${relations}${economy}\n\n请按“感知→记忆→规划→互动→反思”的框架生成计划，并保持人格里的模型风格。\n输出 JSON: {"plan":"...","thought":"可选内心想法"}\nplan 请用 1-3 条中文短句描述行动计划，包含吃饭/工作/休闲/社交/恋爱/关系推进/兴趣传播的考虑。\n只输出 JSON, 不要额外文本。`;
};

export class LlmClient {
  private rr = 0;
  constructor(private readonly config: LlmConfig) {}

  shouldUse(agentId?: string, budget?: LlmBudget): boolean {
    if (!this.config.enabled) return false;
    if (!this.config.apiKey) return false;
    if (budget && agentId && !budget.canUse(agentId)) return false;
    return Math.random() < this.config.actionProb;
  }

  private pickModel(agent: Agent): string {
    const direct = this.config.modelByAgent?.[agent.id] || this.config.modelByAgent?.[agent.name];
    if (direct) return direct;
    const list = Array.isArray(this.config.models) ? this.config.models.filter(Boolean) : [];
    if (!list.length) return "gpt-4o-mini";
    if (list.length === 1) return list[0];

    switch (this.config.routing) {
      case "random": {
        return list[Math.floor(Math.random() * list.length)];
      }
      case "round_robin": {
        const idx = this.rr % list.length;
        this.rr = (this.rr + 1) % 1_000_000;
        return list[idx];
      }
      case "by_agent":
      default: {
        // Stable assignment per agent id.
        let hash = 0;
        for (let i = 0; i < agent.id.length; i += 1) {
          hash = (hash * 31 + agent.id.charCodeAt(i)) >>> 0;
        }
        return list[hash % list.length];
      }
    }
  }

  async generateAction(agent: Agent, tile: Tile, context?: LlmContext): Promise<AgentAction | null> {
    const prompt = buildPrompt(agent, tile, context);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const base = this.config.baseUrl.replace(/\/$/, "");
      const model = this.pickModel(agent);
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.apiKey}`
      } as Record<string, string>;

      // OpenRouter attribution (evil-molt style).
      if (base.includes("openrouter.ai")) {
        if (this.config.siteUrl) headers["HTTP-Referer"] = this.config.siteUrl;
        if (this.config.appName) headers["X-Title"] = this.config.appName;
      }

      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          temperature: this.config.temperature,
          max_tokens: this.config.maxTokens,
          messages: [
            {
              role: "system",
              content: "你是一个严格输出 JSON 的决策引擎。"
            },
            {
              role: "user",
              content: prompt
            }
          ]
        }),
        signal: controller.signal
      });

      if (!res.ok) return null;
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (!content) return null;
      const jsonStart = content.indexOf("{");
      const jsonEnd = content.lastIndexOf("}");
      if (jsonStart === -1 || jsonEnd === -1) return null;
      const parsed = JSON.parse(content.slice(jsonStart, jsonEnd + 1));
      if (parsed && typeof parsed.thought !== "string") {
        delete parsed.thought;
      }
      // Attach model info for observability; server will pass through for talk events.
      return { ...parsed, agentId: agent.id, ts: Date.now(), _meta: { model } } as AgentAction;
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async generatePlan(
    agent: Agent,
    context?: LlmContext
  ): Promise<{ plan: string; thought?: string; _meta?: { model: string } } | null> {
    const prompt = buildPlanPrompt(agent, context);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const base = this.config.baseUrl.replace(/\/$/, "");
      const model = this.pickModel(agent);
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.apiKey}`
      } as Record<string, string>;

      if (base.includes("openrouter.ai")) {
        if (this.config.siteUrl) headers["HTTP-Referer"] = this.config.siteUrl;
        if (this.config.appName) headers["X-Title"] = this.config.appName;
      }

      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          temperature: this.config.temperature,
          max_tokens: this.config.maxTokens,
          messages: [
            {
              role: "system",
              content: "你是一个严格输出 JSON 的规划引擎。"
            },
            {
              role: "user",
              content: prompt
            }
          ]
        }),
        signal: controller.signal
      });

      if (!res.ok) return null;
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (!content) return null;
      const jsonStart = content.indexOf("{");
      const jsonEnd = content.lastIndexOf("}");
      if (jsonStart === -1 || jsonEnd === -1) return null;
      const parsed = JSON.parse(content.slice(jsonStart, jsonEnd + 1));
      const plan = String(parsed?.plan ?? "").trim();
      if (!plan) return null;
      const thought = typeof parsed?.thought === "string" ? parsed.thought : undefined;
      return { plan, thought, _meta: { model } };
    } catch (err) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
