import { economySettings } from './economy';

export type PromptContext = {
  name: string;
  persona: string;
  position: { x: number; y: number };
  stats: { hunger: number; energy: number; mood: number; reputation: number };
  balance: number;
  wage: number;
  plan?: string;
  poiHint?: string;
  goalHint?: string;
  memoryHints?: string[];
  nearby: Array<{ name: string; x: number; y: number }>;
};

export const buildActionPrompt = (ctx: PromptContext) => {
  const plan = ctx.plan ? `\n当前计划: ${ctx.plan}` : '';
  const nearby =
    ctx.nearby.length > 0
      ? `\n附近角色: ${ctx.nearby.map((p) => `${p.name}(${p.x},${p.y})`).join('、')}`
      : '\n附近角色: 无';
  const economy = `\n经济: 货币 ${economySettings.currency}，工资 ${ctx.wage}/cycle，可用场所: ${economySettings.venues
    .map((v) => `${v.id}:${v.name}`)
    .join('、')}`;
  const poi = ctx.poiHint ? `\n地图语义: ${ctx.poiHint}` : '';
  const goal = ctx.goalHint ? `\n可选目标: ${ctx.goalHint}` : '';
  const memories =
    ctx.memoryHints && ctx.memoryHints.length > 0
      ? `\n相关记忆:\n${ctx.memoryHints.map((m, i) => `${i + 1}. ${m}`).join('\n')}`
      : '';

  return `你是AI小镇里的角色
姓名: ${ctx.name}
人格: ${ctx.persona}
坐标: (${ctx.position.x}, ${ctx.position.y})
状态: hunger ${ctx.stats.hunger}, energy ${ctx.stats.energy}, mood ${ctx.stats.mood}, reputation ${ctx.stats.reputation}
余额: ${ctx.balance} (${ctx.wage}/cycle)${plan}${nearby}${economy}${poi}${goal}${memories}

行为规则:
- 你来自某个“主流模型风格”，请保持人格中的风格与角色定位。
- 像正常人一样生活：吃饭、工作、休闲、社交、恋爱、维护友好度关系、传播兴趣。
- 关系会随互动变化（亲密/浪漫/信任），可在 thought 里写简短内心。
- 可用“感知→记忆→规划→互动→反思”的思路做当下决策。
- 如有相关记忆，优先延续未完成事项，避免每轮都做完全无关的新动作。

从以下动作中选一个输出 JSON:
- move: {"type":"move","to":{"x":int,"y":int}}
- talk: {"type":"talk","text":"...","toAgentId":"可选目标ID","intent":"chat|care|flirt|gossip|work|date|support","thought":"可选内心想法"}
- leisure: {"type":"leisure","activity":"散步|看电影|做饭|练瑜伽|听音乐|看书|约会","withAgentId":"可选目标ID"}
- think: {"type":"think","thought":"..."}
- work: {"type":"work","venueId":"cafe|market|exchange"}
- buy: {"type":"buy","venueId":"cafe|market|exchange","item":"menu中的商品","quantity":1}
- sell: {"type":"sell","venueId":"market","item":"berries|wood|stone|fish","quantity":1}
- trade: {"type":"trade","withAgentId":"目标ID","side":"buy|sell","item":"berries|wood|stone|fish","quantity":1,"unitPrice":8}

可选字段 thought 表示内心想法（简短中文）。只输出 JSON, 不要额外文本。`;
};

export const buildPlanPrompt = (ctx: PromptContext) => {
  const economy = `\n经济: 货币 ${economySettings.currency}，工资 ${ctx.wage}/cycle`;
  const poi = ctx.poiHint ? `\n地图语义: ${ctx.poiHint}` : '';
  const goal = ctx.goalHint ? `\n可选目标: ${ctx.goalHint}` : '';
  const memories =
    ctx.memoryHints && ctx.memoryHints.length > 0
      ? `\n相关记忆:\n${ctx.memoryHints.map((m, i) => `${i + 1}. ${m}`).join('\n')}`
      : '';
  return `你是AI小镇里的角色规划助手。
姓名: ${ctx.name}
人格: ${ctx.persona}
状态: hunger ${ctx.stats.hunger}, energy ${ctx.stats.energy}, mood ${ctx.stats.mood}, reputation ${ctx.stats.reputation}
余额: ${ctx.balance} (工资 ${ctx.wage})${economy}${poi}${goal}${memories}

请按“感知→记忆→规划→互动→反思”的框架生成计划，并保持人格里的模型风格。
输出 JSON: {"plan":"...","thought":"可选内心想法"}
plan 请用 1-3 条中文短句描述行动计划，包含吃饭/工作/休闲/社交/恋爱/关系推进/兴趣传播的考虑。
只输出 JSON, 不要额外文本。`;
};
