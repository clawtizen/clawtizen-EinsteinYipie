/**
 * Editor MCP - Building Templates
 * 预设建筑模板：语义化的多 tile 结构
 */

import { BuildingTemplate } from './types.js';

// 建筑模板库
// 注意：tileId 需要根据实际使用的 tileset 调整
export const BUILDING_TEMPLATES: Record<string, BuildingTemplate> = {
  // 方尖碑 (2x4 tiles)
  obelisk: {
    name: 'Obelisk',
    description: '中央广场方尖碑纪念碑',
    tiles: [
      // 从下到上，从左到右
      { dx: 0, dy: 3, layer: 'obj0', tileId: 763 },
      { dx: 1, dy: 3, layer: 'obj0', tileId: 808 },
      { dx: 0, dy: 2, layer: 'obj0', tileId: 764 },
      { dx: 1, dy: 2, layer: 'obj0', tileId: 809 },
      { dx: 0, dy: 1, layer: 'bg1', tileId: 231 },
      { dx: 1, dy: 1, layer: 'bg1', tileId: 276 },
      { dx: 0, dy: 0, layer: 'bg1', tileId: 232 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 277 },
    ],
  },

  // 小树
  tree_small: {
    name: 'Small Tree',
    description: '装饰用小树',
    tiles: [
      { dx: 0, dy: 1, layer: 'bg1', tileId: 893 },
      { dx: 0, dy: 0, layer: 'bg1', tileId: 844 },
    ],
  },

  // 大树
  tree_large: {
    name: 'Large Tree',
    description: '大树（2x3）',
    tiles: [
      { dx: 0, dy: 2, layer: 'obj0', tileId: 751 },
      { dx: 1, dy: 2, layer: 'obj0', tileId: 796 },
      { dx: 0, dy: 1, layer: 'obj0', tileId: 752 },
      { dx: 1, dy: 1, layer: 'obj0', tileId: 797 },
      { dx: 0, dy: 0, layer: 'bg1', tileId: 753 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 798 },
    ],
  },

  // 路灯
  lamp: {
    name: 'Street Lamp',
    description: '街道路灯',
    tiles: [
      { dx: 0, dy: 1, layer: 'bg1', tileId: 370 },
      { dx: 0, dy: 0, layer: 'bg1', tileId: 371 },
    ],
  },

  // 喷泉（3x2）
  fountain: {
    name: 'Fountain',
    description: '装饰喷泉',
    tiles: [
      { dx: 0, dy: 1, layer: 'bg1', tileId: 141 },
      { dx: 1, dy: 1, layer: 'bg1', tileId: 186 },
      { dx: 0, dy: 0, layer: 'bg1', tileId: 142 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 187 },
    ],
  },

  // 房屋 (4x3)
  house: {
    name: 'House',
    description: '普通房屋建筑',
    tiles: [
      // 第一行（顶部）
      { dx: 0, dy: 0, layer: 'bg1', tileId: 380 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 425 },
      { dx: 2, dy: 0, layer: 'bg1', tileId: 470 },
      // 第二行
      { dx: 0, dy: 1, layer: 'bg1', tileId: 381 },
      { dx: 1, dy: 1, layer: 'bg1', tileId: 426 },
      { dx: 2, dy: 1, layer: 'bg1', tileId: 471 },
      // 第三行
      { dx: 0, dy: 2, layer: 'obj0', tileId: 382 },
      { dx: 1, dy: 2, layer: 'obj0', tileId: 427 },
      { dx: 2, dy: 2, layer: 'obj0', tileId: 472 },
      // 第四行（底部）
      { dx: 0, dy: 3, layer: 'obj0', tileId: 383 },
      { dx: 1, dy: 3, layer: 'obj0', tileId: 428 },
      { dx: 2, dy: 3, layer: 'obj0', tileId: 473 },
    ],
  },

  // 高楼 (3x6)
  tower: {
    name: 'Tower',
    description: '高层建筑',
    tiles: [
      // 简化版本 - 实际使用时可以扩展
      { dx: 0, dy: 0, layer: 'bg1', tileId: 11 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 56 },
      { dx: 2, dy: 0, layer: 'bg1', tileId: 101 },
      { dx: 3, dy: 0, layer: 'bg1', tileId: 146 },
      { dx: 4, dy: 0, layer: 'bg1', tileId: 191 },
      { dx: 5, dy: 0, layer: 'bg1', tileId: 236 },
      // 更多行...
    ],
  },

  // 花坛
  flowerbed: {
    name: 'Flowerbed',
    description: '装饰花坛',
    tiles: [
      { dx: 0, dy: 0, layer: 'bg1', tileId: 934 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 935 },
    ],
  },

  // 长椅
  bench: {
    name: 'Bench',
    description: '公园长椅',
    tiles: [
      { dx: 0, dy: 0, layer: 'bg1', tileId: 936 },
      { dx: 1, dy: 0, layer: 'bg1', tileId: 937 },
    ],
  },
};

// 根据名称获取模板
export function getTemplate(name: string): BuildingTemplate | undefined {
  return BUILDING_TEMPLATES[name.toLowerCase()];
}

// 列出所有可用模板
export function listTemplates(): { name: string; description: string }[] {
  return Object.entries(BUILDING_TEMPLATES).map(([key, template]) => ({
    name: key,
    description: template.description,
  }));
}

// 地面类型 Tile IDs (根据 gentle tileset)
export const GROUND_TILES = {
  grass: 271,      // 草地
  sand: 962,       // 沙地
  stone: 1007,     // 石板
  water: 458,      // 水
  dirt: 272,       // 泥土
};

// 道路类型 Tile IDs
export const ROAD_TILES = {
  horizontal: 405,    // 横向道路
  vertical: 360,      // 纵向道路
  cross: 409,         // 十字路口
  corner_tl: 360,     // 左上角
  corner_tr: 450,     // 右上角
  corner_bl: 320,     // 左下角
  corner_br: 275,     // 右下角
};
