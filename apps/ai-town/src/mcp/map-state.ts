/**
 * Editor MCP - Map State Manager
 * 地图状态管理器：管理地图数据的读写和操作
 */

import * as fs from 'fs';
import * as path from 'path';
import { PNG } from 'pngjs';
import {
  MapConfig,
  MapData,
  LayerType,
  Point,
  Rect,
  BuildingTemplate,
  AnimatedSprite,
  AsciiPreviewConfig,
  DEFAULT_MAP_CONFIG,
  EMPTY_TILE,
} from './types.js';

export class MapState {
  private config: MapConfig;
  private data: MapData;
  private undoStack: MapData[] = [];
  private maxUndo = 20;

  constructor(config: Partial<MapConfig> = {}) {
    this.config = { ...DEFAULT_MAP_CONFIG, ...config };
    this.data = this.createEmptyMap();
  }

  // 创建空地图
  private createEmptyMap(): MapData {
    const { mapWidth, mapHeight } = this.config;
    
    const createLayer = (): number[][] => {
      // ai-town 约定：layer[x][y]（外层是列 x，内层是行 y）
      return Array.from({ length: mapWidth }, () =>
        Array.from({ length: mapHeight }, () => EMPTY_TILE)
      );
    };

    return {
      bgtiles: [createLayer(), createLayer()],
      objmap: [createLayer(), createLayer()],
      animatedSprites: [],
    };
  }

  // 保存当前状态用于撤销
  private saveUndo(): void {
    const snapshot = JSON.parse(JSON.stringify(this.data));
    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxUndo) {
      this.undoStack.shift();
    }
  }

  // 撤销
  undo(): boolean {
    const prev = this.undoStack.pop();
    if (prev) {
      this.data = prev;
      return true;
    }
    return false;
  }

  // 获取图层数据
  private getLayer(layerType: LayerType): number[][] {
    switch (layerType) {
      case 'bg0': return this.data.bgtiles[0];
      case 'bg1': return this.data.bgtiles[1];
      case 'obj0': return this.data.objmap[0];
      case 'obj1': return this.data.objmap[1];
    }
  }

  // 验证坐标
  private isValidCoord(x: number, y: number): boolean {
    return x >= 0 && x < this.config.mapWidth && 
           y >= 0 && y < this.config.mapHeight;
  }

  // 放置单个 tile
  placeTile(x: number, y: number, layer: LayerType, tileId: number): boolean {
    if (!this.isValidCoord(x, y)) {
      return false;
    }
    
    this.saveUndo();
    const layerData = this.getLayer(layer);
    layerData[x][y] = tileId;
    return true;
  }

  // 批量放置 tiles（仅保存一次 undo）
  placeTilesBatch(
    placements: Array<{ x: number; y: number; layer: LayerType; tileId: number }>
  ): { placed: number; skipped: number } {
    this.saveUndo();
    let placed = 0;
    let skipped = 0;

    for (const item of placements) {
      const { x, y, layer, tileId } = item;
      if (!this.isValidCoord(x, y)) {
        skipped++;
        continue;
      }
      const layerData = this.getLayer(layer);
      layerData[x][y] = tileId;
      placed++;
    }

    return { placed, skipped };
  }

  // 获取 tile
  getTile(x: number, y: number, layer: LayerType): number {
    if (!this.isValidCoord(x, y)) {
      return EMPTY_TILE;
    }
    return this.getLayer(layer)[x][y];
  }

  // 填充矩形区域
  fillRect(rect: Rect, layer: LayerType, tileId: number): number {
    this.saveUndo();
    const layerData = this.getLayer(layer);
    let count = 0;

    const x1 = Math.max(0, Math.min(rect.x1, rect.x2));
    const x2 = Math.min(this.config.mapWidth - 1, Math.max(rect.x1, rect.x2));
    const y1 = Math.max(0, Math.min(rect.y1, rect.y2));
    const y2 = Math.min(this.config.mapHeight - 1, Math.max(rect.y1, rect.y2));

    for (let x = x1; x <= x2; x++) {
      for (let y = y1; y <= y2; y++) {
        layerData[x][y] = tileId;
        count++;
      }
    }
    return count;
  }

  // 画直线 (Bresenham)
  drawLine(from: Point, to: Point, layer: LayerType, tileId: number, width: number = 1): number {
    this.saveUndo();
    const layerData = this.getLayer(layer);
    let count = 0;

    const dx = Math.abs(to.x - from.x);
    const dy = Math.abs(to.y - from.y);
    const sx = from.x < to.x ? 1 : -1;
    const sy = from.y < to.y ? 1 : -1;
    let err = dx - dy;

    let x = from.x;
    let y = from.y;

    while (true) {
      // 根据宽度填充
      const halfWidth = Math.floor(width / 2);
      for (let wx = -halfWidth; wx <= halfWidth; wx++) {
        for (let wy = -halfWidth; wy <= halfWidth; wy++) {
          const px = x + wx;
          const py = y + wy;
          if (this.isValidCoord(px, py)) {
            layerData[px][py] = tileId;
            count++;
          }
        }
      }

      if (x === to.x && y === to.y) break;
      
      const e2 = 2 * err;
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      }
      if (e2 < dx) {
        err += dx;
        y += sy;
      }
    }

    return count;
  }

  // 放置建筑模板
  placeBuilding(x: number, y: number, template: BuildingTemplate): boolean {
    this.saveUndo();
    
    for (const tile of template.tiles) {
      const px = x + tile.dx;
      const py = y + tile.dy;
      
      if (this.isValidCoord(px, py)) {
        const layerData = this.getLayer(tile.layer);
        layerData[px][py] = tile.tileId;
      }
    }
    
    return true;
  }

  // 添加动画精灵
  addAnimatedSprite(sprite: AnimatedSprite): void {
    this.saveUndo();
    this.data.animatedSprites.push(sprite);
  }

  // 清空地图
  clearMap(): void {
    this.saveUndo();
    this.data = this.createEmptyMap();
  }

  // 调整地图尺寸（保留左上角已有内容）
  resizeMap(newWidth: number, newHeight: number): { oldWidth: number; oldHeight: number; newWidth: number; newHeight: number } {
    const width = Math.max(1, Math.floor(newWidth));
    const height = Math.max(1, Math.floor(newHeight));
    const oldWidth = this.config.mapWidth;
    const oldHeight = this.config.mapHeight;

    if (width === oldWidth && height === oldHeight) {
      return { oldWidth, oldHeight, newWidth: width, newHeight: height };
    }

    this.saveUndo();

    const resizeLayer = (src: number[][]): number[][] => {
      const dst = Array.from({ length: width }, () =>
        Array.from({ length: height }, () => EMPTY_TILE)
      );

      const copyW = Math.min(oldWidth, width);
      const copyH = Math.min(oldHeight, height);
      for (let x = 0; x < copyW; x++) {
        for (let y = 0; y < copyH; y++) {
          dst[x][y] = src[x]?.[y] ?? EMPTY_TILE;
        }
      }
      return dst;
    };

    this.data = {
      bgtiles: [
        resizeLayer(this.data.bgtiles[0]),
        resizeLayer(this.data.bgtiles[1]),
      ],
      objmap: [
        resizeLayer(this.data.objmap[0]),
        resizeLayer(this.data.objmap[1]),
      ],
      animatedSprites: this.data.animatedSprites.filter((s) => s.x >= 0 && s.y >= 0 && s.x < width && s.y < height),
    };

    this.config.mapWidth = width;
    this.config.mapHeight = height;

    return { oldWidth, oldHeight, newWidth: width, newHeight: height };
  }

  // 清空指定图层
  clearLayer(layer: LayerType): void {
    this.saveUndo();
    const layerData = this.getLayer(layer);
    for (let x = 0; x < this.config.mapWidth; x++) {
      for (let y = 0; y < this.config.mapHeight; y++) {
        layerData[x][y] = EMPTY_TILE;
      }
    }
  }

  // 获取地图状态 JSON
  getState(): { config: MapConfig; data: MapData } {
    return {
      config: { ...this.config },
      data: JSON.parse(JSON.stringify(this.data)),
    };
  }

  // 设置地图状态
  setState(data: MapData): void {
    this.saveUndo();
    this.data = JSON.parse(JSON.stringify(data));
  }

  // 获取地图统计信息
  getStats(): Record<string, unknown> {
    const countTiles = (layers: number[][][]): number => {
      let count = 0;
      for (const layer of layers) {
        for (const col of layer) {
          for (const tile of col) {
            if (tile !== EMPTY_TILE) count++;
          }
        }
      }
      return count;
    };

    return {
      mapWidth: this.config.mapWidth,
      mapHeight: this.config.mapHeight,
      totalTiles: this.config.mapWidth * this.config.mapHeight,
      bgTileCount: countTiles(this.data.bgtiles),
      objTileCount: countTiles(this.data.objmap),
      animatedSpriteCount: this.data.animatedSprites.length,
      undoStackSize: this.undoStack.length,
    };
  }

  // 生成 ASCII 预览
  renderAsciiPreview(options: AsciiPreviewConfig = {}): string {
    const {
      width = 64,
      height = 32,
      layer = 'bg0',
    } = options;

    const layerData = this.getLayer(layer);
    const scaleX = Math.ceil(this.config.mapWidth / width);
    const scaleY = Math.ceil(this.config.mapHeight / height);

    // Tile ID 到字符的映射
    const tileToChar = (id: number): string => {
      if (id === EMPTY_TILE) return ' ';
      if (id === 458) return '~'; // 水
      if (id === 367) return '#'; // 碰撞/墙
      if (id >= 360 && id <= 500) return '.'; // 地面类
      if (id >= 700 && id <= 900) return '^'; // 建筑类
      return '·';
    };

    const lines: string[] = [];
    lines.push('┌' + '─'.repeat(width) + '┐');

    for (let y = 0; y < height && y * scaleY < this.config.mapHeight; y++) {
      let line = '│';
      for (let x = 0; x < width && x * scaleX < this.config.mapWidth; x++) {
        const srcY = Math.min(y * scaleY, this.config.mapHeight - 1);
        const srcX = Math.min(x * scaleX, this.config.mapWidth - 1);
        const tileId = layerData[srcX]?.[srcY] ?? EMPTY_TILE;
        line += tileToChar(tileId);
      }
      line += '│';
      lines.push(line);
    }

    lines.push('└' + '─'.repeat(width) + '┘');
    lines.push(`Layer: ${layer} | Size: ${this.config.mapWidth}x${this.config.mapHeight}`);

    return lines.join('\n');
  }

  // 导出为 JS 模块格式
  exportToJS(tilesetPath?: string): string {
    const { config, data } = this.getState();
    const ts = tilesetPath || config.tilesetPath;

    const formatLayer = (layer: number[][]): string => {
      // layer[x][y]：每个元素是一列（x 固定），列内是 y 方向的 tileId
      return layer.map(col =>
        '[ ' + col.join(' , ') + ' , ]'
      ).join(',\n');
    };

    const formatAnimatedSprites = (): string => {
      return data.animatedSprites.map(s => 
        `{ x: ${s.x}, y: ${s.y}, w: ${s.w}, h: ${s.h}, layer: ${s.layer}, sheet: "${s.sheet}", animation: "${s.animation}" }`
      ).join(',\n');
    };

    return `// Map generated by Editor MCP [${new Date().toISOString()}]

export const tilesetpath = "${ts}"
export const tiledim = ${config.tileDim}
export const screenxtiles = ${config.mapWidth}
export const screenytiles = ${config.mapHeight}
export const tilesetpxw = ${config.tilesetPxW}
export const tilesetpxh = ${config.tilesetPxH}

export const bgtiles = [
   [
${formatLayer(data.bgtiles[0])}
],
[
${formatLayer(data.bgtiles[1])}
],];

export const objmap = [
[
${formatLayer(data.objmap[0])}
],
[
${formatLayer(data.objmap[1])}
],];
export const animatedsprites = [
${formatAnimatedSprites()}
];

export const mapwidth = bgtiles[0].length;
export const mapheight = bgtiles[0][0].length;`;
  }

  // 从 JS 模块加载
  async loadFromFile(filePath: string): Promise<boolean> {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      
      // 解析 JS 模块内容
      const extractArray = (name: string): number[][][] | null => {
        const regex = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\];`, 'm');
        const match = content.match(regex);
        if (!match) return null;
        
        try {
          // 简化解析：使用 eval (仅用于信任的本地文件)
          const arrayStr = `[${match[1]}]`;
          return eval(arrayStr);
        } catch {
          return null;
        }
      };

      const extractNumber = (name: string): number | null => {
        const regex = new RegExp(`export const ${name} = (\\d+)`);
        const match = content.match(regex);
        return match ? parseInt(match[1]) : null;
      };

      const extractString = (name: string): string | null => {
        const regex = new RegExp(`export const ${name} = ["'](.+?)["']`);
        const match = content.match(regex);
        return match ? match[1] : null;
      };

      // 更新配置
      const tilesetpath = extractString('tilesetpath');
      const tiledim = extractNumber('tiledim');
      const screenxtiles = extractNumber('screenxtiles');
      const screenytiles = extractNumber('screenytiles');
      const tilesetpxw = extractNumber('tilesetpxw');
      const tilesetpxh = extractNumber('tilesetpxh');

      if (tilesetpath) this.config.tilesetPath = tilesetpath;
      if (tiledim) this.config.tileDim = tiledim;
      if (screenxtiles) this.config.mapWidth = screenxtiles;
      if (screenytiles) this.config.mapHeight = screenytiles;
      if (tilesetpxw) this.config.tilesetPxW = tilesetpxw;
      if (tilesetpxh) this.config.tilesetPxH = tilesetpxh;

      // 加载地图数据
      const bgtiles = extractArray('bgtiles');
      const objmap = extractArray('objmap');

      if (bgtiles && bgtiles.length >= 2) {
        this.data.bgtiles = bgtiles as number[][][];
      }
      if (objmap && objmap.length >= 2) {
        this.data.objmap = objmap as number[][][];
      }

      return true;
    } catch (error) {
      console.error('Failed to load map file:', error);
      return false;
    }
  }

  // 保存到文件
  saveToFile(filePath: string, tilesetPath?: string): boolean {
    try {
      const content = this.exportToJS(tilesetPath);
      fs.writeFileSync(filePath, content, 'utf-8');
      return true;
    } catch (error) {
      console.error('Failed to save map file:', error);
      return false;
    }
  }

  // 渲染当前地图为 PNG 预览（按 bg0/bg1/obj0/obj1 叠加）
  renderCompositePreview(
    tilesetFilePath: string,
    outputFilePath: string,
    options: { scale?: number } = {},
  ): { ok: boolean; outputFile: string; width: number; height: number; scale: number } {
    const scale = Math.max(1, Math.floor(options.scale ?? 1));
    const tileDim = this.config.tileDim;
    const width = this.config.mapWidth * tileDim;
    const height = this.config.mapHeight * tileDim;

    const atlas = PNG.sync.read(fs.readFileSync(tilesetFilePath));
    const atlasCols = Math.max(1, Math.floor(atlas.width / tileDim));

    const base = new PNG({ width, height });
    // Initialize transparent pixels.
    base.data.fill(0);

    const blendTile = (tileId: number, dstTileX: number, dstTileY: number) => {
      if (tileId === EMPTY_TILE || tileId < 0) return;
      const srcTileX = tileId % atlasCols;
      const srcTileY = Math.floor(tileId / atlasCols);
      const sx0 = srcTileX * tileDim;
      const sy0 = srcTileY * tileDim;
      if (sx0 < 0 || sy0 < 0 || sx0 + tileDim > atlas.width || sy0 + tileDim > atlas.height) return;

      const dx0 = dstTileX * tileDim;
      const dy0 = dstTileY * tileDim;
      for (let y = 0; y < tileDim; y++) {
        for (let x = 0; x < tileDim; x++) {
          const si = ((sy0 + y) * atlas.width + (sx0 + x)) * 4;
          const di = ((dy0 + y) * base.width + (dx0 + x)) * 4;

          const sr = atlas.data[si];
          const sg = atlas.data[si + 1];
          const sb = atlas.data[si + 2];
          const sa = atlas.data[si + 3] / 255;
          if (sa <= 0) continue;

          const dr = base.data[di];
          const dg = base.data[di + 1];
          const db = base.data[di + 2];
          const da = base.data[di + 3] / 255;

          const outA = sa + da * (1 - sa);
          if (outA <= 0) continue;
          const outR = (sr * sa + dr * da * (1 - sa)) / outA;
          const outG = (sg * sa + dg * da * (1 - sa)) / outA;
          const outB = (sb * sa + db * da * (1 - sa)) / outA;

          base.data[di] = Math.round(outR);
          base.data[di + 1] = Math.round(outG);
          base.data[di + 2] = Math.round(outB);
          base.data[di + 3] = Math.round(outA * 255);
        }
      }
    };

    const layers: LayerType[] = ['bg0', 'bg1', 'obj0', 'obj1'];
    for (const layer of layers) {
      const layerData = this.getLayer(layer);
      for (let x = 0; x < this.config.mapWidth; x++) {
        for (let y = 0; y < this.config.mapHeight; y++) {
          blendTile(layerData[x][y], x, y);
        }
      }
    }

    let outputPng = base;
    if (scale > 1) {
      const scaled = new PNG({ width: width * scale, height: height * scale });
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const si = (y * width + x) * 4;
          for (let yy = 0; yy < scale; yy++) {
            for (let xx = 0; xx < scale; xx++) {
              const dx = x * scale + xx;
              const dy = y * scale + yy;
              const di = (dy * scaled.width + dx) * 4;
              scaled.data[di] = base.data[si];
              scaled.data[di + 1] = base.data[si + 1];
              scaled.data[di + 2] = base.data[si + 2];
              scaled.data[di + 3] = base.data[si + 3];
            }
          }
        }
      }
      outputPng = scaled;
    }

    fs.mkdirSync(path.dirname(outputFilePath), { recursive: true });
    const pngBytes = Uint8Array.from(PNG.sync.write(outputPng));
    fs.writeFileSync(outputFilePath, pngBytes);
    return {
      ok: true,
      outputFile: outputFilePath,
      width: outputPng.width,
      height: outputPng.height,
      scale,
    };
  }
}
