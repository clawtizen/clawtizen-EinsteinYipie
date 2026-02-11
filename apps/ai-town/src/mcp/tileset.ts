/**
 * Tileset utilities for Editor MCP
 *
 * 目标：把「tileId / (col,row) / 像素裁切」变成确定性计算，由 MCP 执行；
 * 模型只负责语义命名与选择，避免“数格子”出错带来的系统性偏差。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { PNG } from 'pngjs';

export interface LoadedTileset {
  sourcePath: string; // 绝对路径
  tileSize: number;
  columns: number;
  width: number;
  height: number;
  rows: number;
  tileCount: number;
  fileSha256: string;
  // decoded pixels
  png: PNG;
}

export interface TileSliceResult {
  tileId: number;
  col: number;
  row: number;
  xPx: number;
  yPx: number;
  tileSize: number;
  sha256: string;      // tile PNG buffer sha256
  pngBase64: string;   // tile PNG buffer base64
}

export interface TilesetInspection {
  sourcePath: string;
  width: number;
  height: number;
  fileSha256: string;
}

function sha256(buf: Buffer): string {
  // TS 在新版本 Node typings 下会把 BinaryLike 约束得更严格，显式转 Uint8Array 规避 SharedArrayBuffer 差异
  return crypto.createHash('sha256').update(new Uint8Array(buf)).digest('hex');
}

function isAbs(pth: string): boolean {
  return path.isAbsolute(pth);
}

export class TilesetManager {
  private workspaceDir: string;
  private tileset: LoadedTileset | null = null;

  constructor(workspaceDir: string) {
    // workspaceDir 允许相对路径：统一转为绝对
    this.workspaceDir = isAbs(workspaceDir) ? workspaceDir : path.resolve(process.cwd(), workspaceDir);
  }

  getWorkspaceDir(): string {
    return this.workspaceDir;
  }

  getLoaded(): LoadedTileset | null {
    return this.tileset;
  }

  resolvePath(inputPath: string): string {
    if (isAbs(inputPath)) return inputPath;
    return path.resolve(this.workspaceDir, inputPath);
  }

  loadTileset(inputPath: string, tileSize: number, columns: number): LoadedTileset {
    if (!Number.isInteger(tileSize) || tileSize <= 0) throw new Error('tileSize must be a positive integer');
    if (!Number.isInteger(columns) || columns <= 0) throw new Error('columns must be a positive integer');

    const abs = this.resolvePath(inputPath);
    const fileBuf = fs.readFileSync(abs);
    const fileSha = sha256(fileBuf);
    const png = PNG.sync.read(fileBuf);

    const width = png.width;
    const height = png.height;

    if (width % tileSize !== 0 || height % tileSize !== 0) {
      throw new Error(`Tileset dimensions not divisible by tileSize: ${width}x${height} vs tileSize ${tileSize}`);
    }

    const expectedColumns = width / tileSize;
    if (expectedColumns !== columns) {
      // 这不是致命错误，有人可能填了“逻辑列数”，但为了避免错位，默认强制一致
      throw new Error(`columns mismatch: provided=${columns}, inferred=${expectedColumns} (width=${width}, tileSize=${tileSize})`);
    }

    const rows = height / tileSize;
    const tileCount = columns * rows;

    this.tileset = {
      sourcePath: abs,
      tileSize,
      columns,
      width,
      height,
      rows,
      tileCount,
      fileSha256: fileSha,
      png,
    };

    return this.tileset;
  }

  inspect(inputPath: string): TilesetInspection {
    const abs = this.resolvePath(inputPath);
    const fileBuf = fs.readFileSync(abs);
    const fileSha = sha256(fileBuf);
    const png = PNG.sync.read(fileBuf);
    return {
      sourcePath: abs,
      width: png.width,
      height: png.height,
      fileSha256: fileSha,
    };
  }

  tileIdFromColRow(col: number, row: number): number {
    const t = this.tileset;
    if (!t) throw new Error('No tileset loaded');
    if (!Number.isInteger(col) || !Number.isInteger(row)) throw new Error('col/row must be integers');
    if (col < 0 || col >= t.columns || row < 0 || row >= t.rows) throw new Error('col/row out of bounds');
    return col + row * t.columns;
  }

  colRowFromTileId(tileId: number): { col: number; row: number } {
    const t = this.tileset;
    if (!t) throw new Error('No tileset loaded');
    if (!Number.isInteger(tileId)) throw new Error('tileId must be an integer');
    if (tileId < 0 || tileId >= t.tileCount) throw new Error(`tileId out of bounds (0..${t.tileCount - 1})`);
    const col = tileId % t.columns;
    const row = Math.floor(tileId / t.columns);
    return { col, row };
  }

  sliceTile(tileId: number): TileSliceResult {
    const t = this.tileset;
    if (!t) throw new Error('No tileset loaded');

    const { col, row } = this.colRowFromTileId(tileId);
    const xPx = col * t.tileSize;
    const yPx = row * t.tileSize;

    const out = new PNG({ width: t.tileSize, height: t.tileSize });

    for (let y = 0; y < t.tileSize; y++) {
      for (let x = 0; x < t.tileSize; x++) {
        const srcX = xPx + x;
        const srcY = yPx + y;
        const srcIdx = (t.png.width * srcY + srcX) << 2;
        const dstIdx = (out.width * y + x) << 2;
        out.data[dstIdx] = t.png.data[srcIdx];
        out.data[dstIdx + 1] = t.png.data[srcIdx + 1];
        out.data[dstIdx + 2] = t.png.data[srcIdx + 2];
        out.data[dstIdx + 3] = t.png.data[srcIdx + 3];
      }
    }

    const tileBuf = PNG.sync.write(out);
    const tileSha = sha256(tileBuf);
    const pngBase64 = tileBuf.toString('base64');

    return {
      tileId,
      col,
      row,
      xPx,
      yPx,
      tileSize: t.tileSize,
      sha256: tileSha,
      pngBase64,
    };
  }
}

