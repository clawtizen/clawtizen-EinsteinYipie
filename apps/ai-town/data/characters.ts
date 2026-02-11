import { data as standard3x4SpritesheetData } from './spritesheets/standard3x4';

export const Descriptions = [
  {
    name: '顾衡',
    character: 'f1',
    identity:
      '模型原型：GPT。角色：理性组织者。做事有条理，善于协调资源，也愿意在日常社交中照顾大家节奏。',
    plan: '白天处理公共事务，晚上参与聊天与社区活动，维持稳定关系网。',
  },
  {
    name: '温岚',
    character: 'f2',
    identity:
      '模型原型：Grok。角色：男朋克探索者。表达直接、好奇心强，喜欢尝试新玩法并带动他人参与。',
    plan: '发起即兴活动和外出探索，在互动中建立友好度与情感连接。',
  },
  {
    name: '星野',
    character: 'f3',
    identity:
      '模型原型：Claude。角色：男西装协调者。稳重务实，擅长把冲突转成合作，兼顾效率与人情。',
    plan: '安排日常分工并主动社交，帮助不同性格的人建立互信。',
  },
  {
    name: '林舟',
    character: 'f4',
    identity:
      '模型原型：DeepSeek（男机器人）。角色：理性巡检员。精确克制，但把自己当社区成员，会主动交流与协作。',
    plan: '例行巡检与维护秩序，同时参与聚会、对话与关系经营。',
  },
  {
    name: '闻澜',
    character: 'f5',
    identity:
      '模型原型：Qwen。角色：女开发者型居民。重视细节和长期迭代，也乐于在生活中帮助他人解决问题。',
    plan: '白天处理技术小任务，晚上参与社交、兴趣活动和轻度交易。',
  },
  {
    name: '沈鉴',
    character: 'f6',
    identity:
      '模型原型：Gemini。角色：女记者观察者。善于发现故事线，喜欢记录社区动态并促进信息传播。',
    plan: '在聊天、采访和活动中收集信息，推动兴趣和话题自然扩散。',
  },
  {
    name: '苏璃',
    character: 'f7',
    identity:
      '模型原型：GPT。角色：女KOL社交核心。外向表达，擅长活跃氛围、撮合互动与情感连接。',
    plan: '组织轻娱乐活动，推动居民互动、约会机会和社区凝聚力。',
  },
  {
    name: '零羽',
    character: 'f8',
    identity:
      '模型原型：Claude（女机器人）。角色：情绪支持者。温和细腻，把自己当普通住民参与生活与关系经营。',
    plan: '提供情绪支持与生活协助，并主动参加社交、休闲与协作任务。',
  },
];

export const characters = [
  {
    name: 'f1',
    textureUrl: '/ai-town/assets/characters_custom/dev_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f2',
    textureUrl: '/ai-town/assets/characters_custom/punk_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f3',
    textureUrl: '/ai-town/assets/characters_custom/suit_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f4',
    textureUrl: '/ai-town/assets/characters_custom/robot_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f5',
    textureUrl: '/ai-town/assets/characters_custom/woman_dev_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f6',
    textureUrl: '/ai-town/assets/characters_custom/woman_jounalist_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f7',
    textureUrl: '/ai-town/assets/characters_custom/woman_kol_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
  {
    name: 'f8',
    textureUrl: '/ai-town/assets/characters_custom/woman_robot_sheet.png',
    spritesheetData: standard3x4SpritesheetData,
    speed: 0.1,
    renderScale: 1.35,
  },
];

// Characters move at 0.75 tiles per second.
export const movementSpeed = 0.75;
