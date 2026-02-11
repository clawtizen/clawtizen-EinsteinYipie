/**
 * Editor MCP - Type Definitions
 * 地图编辑器 MCP 服务器类型定义
 */

// 地图配置
export interface MapConfig {
  tilesetPath: string;
  tileDim: number;           // 通常 32px
  mapWidth: number;          // tiles 数量
  mapHeight: number;         // tiles 数量
  tilesetPxW: number;        // tileset 图片宽度 px
  tilesetPxH: number;        // tileset 图片高度 px
}

// 4 层地图数据结构
export interface MapData {
  // 注意：与 ai-town 现有地图文件保持一致：第二维是 x(列)，第三维是 y(行)
  // 即：tiles[layer][x][y]
  bgtiles: number[][][];     // 2 背景层 [layer][x][y]
  objmap: number[][][];      // 2 对象/碰撞层 [layer][x][y]
  animatedSprites: AnimatedSprite[];
}

// 动画精灵
export interface AnimatedSprite {
  x: number;
  y: number;
  w: number;
  h: number;
  layer: number;
  sheet: string;
  animation: string;
}

// 坐标
export interface Point {
  x: number;
  y: number;
}

// 矩形区域
export interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

// 图层类型
export type LayerType = 'bg0' | 'bg1' | 'obj0' | 'obj1';

// 建筑模板 - 多 tile 组成的预设结构
export interface BuildingTemplate {
  name: string;
  description: string;
  tiles: {
    dx: number;      // 相对于放置点的 x 偏移
    dy: number;      // 相对于放置点的 y 偏移
    layer: LayerType;
    tileId: number;
  }[];
  // 可选：碰撞区域
  collision?: Rect;
}

// Tileset 中的 tile 语义映射
export interface TileSemantic {
  id: number;
  name: string;
  category: string;  // ground, road, building, decoration, etc.
  walkable: boolean;
}

// MCP Tool 调用结果
export interface ToolResult {
  success: boolean;
  message: string;
  data?: unknown;
}

// 地图状态快照
export interface MapSnapshot {
  config: MapConfig;
  data: MapData;
  timestamp: number;
}

// ASCII 预览配置
export interface AsciiPreviewConfig {
  width?: number;   // 预览宽度（字符数）
  height?: number;  // 预览高度（字符数）
  layer?: LayerType;
}

// 默认配置
export const DEFAULT_MAP_CONFIG: MapConfig = {
  tilesetPath: '/ai-town/assets/gentle-obj.png',
  tileDim: 32,
  mapWidth: 64,
  mapHeight: 48,
  tilesetPxW: 1440,
  tilesetPxH: 1024,
};

// 空 tile ID
export const EMPTY_TILE = -1;

// 碰撞 tile IDs (从 gentle.js 分析得出)
export const COLLISION_TILES = {
  WATER: 458,
  BLOCKED: 367,
};
