/**
 * Mapping manager for Editor MCP
 *
 * mapping 的目标：把“语义 -> tileId”固化为可校验的数据结构。
 * 每个条目带 tile 级别的 sha256 指纹；tileset 文件变动会触发校验失败。
 */
import * as fs from 'fs';
import * as path from 'path';
import { TilesetManager } from './tileset.js';

export interface MappingTilesetMeta {
  path: string;         // 原始 tileset 路径（相对或绝对均可）
  resolvedPath: string; // 绝对路径（保存时写入，便于诊断）
  tileSize: number;
  columns: number;
  width: number;
  height: number;
  rows: number;
  tileCount: number;
  fileSha256: string;
}

export interface MappingEntry {
  semantic: string;     // e.g. ground_sand, road_asphalt, obelisk_base
  tileId: number;
  col: number;
  row: number;
  tileSha256: string;   // 该 tile 裁切后 PNG buffer 的 sha256
  note?: string;
  category?: string;
  walkable?: boolean;
}

export interface TilesetMapping {
  version: number;
  name: string;
  createdAt: string;
  tileset: MappingTilesetMeta;
  entries: Record<string, MappingEntry>;
}

export interface MappingValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  stats: {
    entryCount: number;
    duplicateTileIds: Array<{ tileId: number; semantics: string[] }>;
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function normSemantic(s: string): string {
  return s.trim().toLowerCase();
}

export class MappingManager {
  private tilesetMgr: TilesetManager;
  private mapping: TilesetMapping | null = null;

  constructor(tilesetMgr: TilesetManager) {
    this.tilesetMgr = tilesetMgr;
  }

  getActive(): TilesetMapping | null {
    return this.mapping;
  }

  requireActive(): TilesetMapping {
    if (!this.mapping) throw new Error('No active mapping. Call mapping_create or mapping_load first.');
    return this.mapping;
  }

  create(name: string, tilesetPath: string, tileSize: number, columns: number): TilesetMapping {
    if (!name || !name.trim()) throw new Error('mapping name required');
    // 加载 tileset 并生成 meta（确定性）
    const loaded = this.tilesetMgr.loadTileset(tilesetPath, tileSize, columns);

    this.mapping = {
      version: 1,
      name: name.trim(),
      createdAt: nowIso(),
      tileset: {
        path: tilesetPath,
        resolvedPath: loaded.sourcePath,
        tileSize: loaded.tileSize,
        columns: loaded.columns,
        width: loaded.width,
        height: loaded.height,
        rows: loaded.rows,
        tileCount: loaded.tileCount,
        fileSha256: loaded.fileSha256,
      },
      entries: {},
    };

    return this.mapping;
  }

  setActiveMapping(mapping: TilesetMapping): void {
    this.mapping = mapping;
  }

  addEntry(params: {
    semantic: string;
    tileId: number;
    note?: string;
    category?: string;
    walkable?: boolean;
  }): MappingEntry {
    const m = this.requireActive();
    const semantic = normSemantic(params.semantic);
    if (!semantic) throw new Error('semantic required');

    // 确保当前 tileset 与 mapping tileset 一致（至少文件 hash 一致）
    const loaded = this.tilesetMgr.getLoaded();
    if (!loaded) {
      // 若没加载，按 mapping meta 再加载一次
      this.tilesetMgr.loadTileset(m.tileset.resolvedPath, m.tileset.tileSize, m.tileset.columns);
    } else if (loaded.fileSha256 !== m.tileset.fileSha256) {
      throw new Error('Loaded tileset differs from mapping tileset (file sha256 mismatch). Reload correct tileset first.');
    }

    const sliced = this.tilesetMgr.sliceTile(params.tileId);
    const entry: MappingEntry = {
      semantic,
      tileId: params.tileId,
      col: sliced.col,
      row: sliced.row,
      tileSha256: sliced.sha256,
      note: params.note,
      category: params.category,
      walkable: params.walkable,
    };

    m.entries[semantic] = entry;
    return entry;
  }

  getEntry(semantic: string): MappingEntry | null {
    const m = this.requireActive();
    const key = normSemantic(semantic);
    return m.entries[key] ?? null;
  }

  listEntries(): MappingEntry[] {
    const m = this.requireActive();
    return Object.values(m.entries);
  }

  /**
   * 从 assets_map.json 的 mapping_hint 导入基础条目。
   * hint 形式：{ semantic_key: [col,row] }
   */
  importFromAssetsMapJson(params: {
    assetsMapPath: string;
    tilesetKey: string; // exterior | interior | modern_main
  }): { imported: MappingEntry[]; skipped: Array<{ semantic: string; reason: string }> } {
    const m = this.requireActive();

    const abs = this.tilesetMgr.resolvePath(params.assetsMapPath);
    const raw = fs.readFileSync(abs, 'utf-8');
    const json = JSON.parse(raw) as any;

    const ts = json?.tilesets?.[params.tilesetKey];
    if (!ts) throw new Error(`tilesetKey not found in assets_map.json: ${params.tilesetKey}`);

    // assets_map.json 的 tile_size/columns 视作“提示”，不作为硬约束。
    // 硬约束来自 mapping.create 时绑定的 tileset meta（通过真实 PNG 尺寸推导/校验）。
    const tileSizeHint = ts.tile_size ?? ts.tileSize;
    const columnsHint = ts.columns;
    const tileSize = m.tileset.tileSize;
    const columns = m.tileset.columns;
    const tilesetPathRaw = ts.path;
    if (!tilesetPathRaw) throw new Error(`tilesets.${params.tilesetKey}.path missing in assets_map.json`);

    // assets_map.json 通常放在 web/public 下，里面引用的 path 常以 "assets/..." 为前缀（相对 public root）
    // 这里做确定性解析：优先按 workspace 解析；找不到时按 publicRoot + tilesetPathRaw 解析
    const resolveTilesetPathFromAssetsMap = (): string => {
      const try1 = this.tilesetMgr.resolvePath(tilesetPathRaw);
      if (fs.existsSync(try1)) return tilesetPathRaw;

      // 推断 publicRoot：从 assets_map.json 的绝对路径里找到 ".../public"
      const parts = abs.split(path.sep);
      const idx = parts.lastIndexOf('public');
      if (idx >= 0) {
        const publicRootAbs = parts.slice(0, idx + 1).join(path.sep);
        const candidateAbs = path.join(publicRootAbs, tilesetPathRaw);
        if (fs.existsSync(candidateAbs)) {
          // 返回相对 workspace 的路径（避免把绝对路径写进 mapping.path，保留可移植性）
          const ws = this.tilesetMgr.getWorkspaceDir();
          const rel = path.relative(ws, candidateAbs);
          return rel.startsWith('..') ? candidateAbs : rel;
        }
      }

      // 最后兜底：直接返回原值，让后续 loadTileset 报错并暴露路径
      return tilesetPathRaw;
    };

    const tilesetPath = resolveTilesetPathFromAssetsMap();

    // 若 hint 与 mapping meta 不一致，仍允许导入，但建议后续用 mapping_validate + tile 预览抽检
    // （常见情况：assets_map.json 的 tile_size/columns 写错；mapping 以真实 PNG 尺寸为准）
    // 这里不 throw，避免把“提示错误”当成“系统错误”。

    // 加载 tileset（确定性）
    this.tilesetMgr.loadTileset(tilesetPath, tileSize, columns);
    // 记录 resolvedPath & sha（如果之前是相对路径）
    const loaded = this.tilesetMgr.getLoaded()!;
    if (loaded.fileSha256 !== m.tileset.fileSha256) {
      // 允许第一次 create 时写了别的 path：此处直接报错，避免 silent mismatch
      throw new Error('assets_map.json tileset file differs from mapping tileset (file sha256 mismatch).');
    }

    const hint = ts.mapping_hint ?? ts.mappingHint ?? {};
    const imported: MappingEntry[] = [];
    const skipped: Array<{ semantic: string; reason: string }> = [];

    if ((Number.isInteger(tileSizeHint) && tileSizeHint !== tileSize) || (Number.isInteger(columnsHint) && columnsHint !== columns)) {
      skipped.push({
        semantic: '__meta__',
        reason: `assets_map.json meta differs from mapping meta. hint(tileSize=${tileSizeHint}, columns=${columnsHint}) vs mapping(tileSize=${tileSize}, columns=${columns}). Import continues using mapping meta.`,
      });
    }

    for (const [k, v] of Object.entries(hint)) {
      const semantic = normSemantic(k);
      if (!Array.isArray(v) || v.length !== 2) {
        skipped.push({ semantic, reason: 'mapping_hint value must be [col,row]' });
        continue;
      }
      const [col, row] = v as any[];
      if (!Number.isInteger(col) || !Number.isInteger(row)) {
        skipped.push({ semantic, reason: 'col/row must be integers' });
        continue;
      }
      const tileId = this.tilesetMgr.tileIdFromColRow(col, row);
      const entry = this.addEntry({ semantic, tileId, note: `imported from ${path.basename(params.assetsMapPath)}:${params.tilesetKey}` });
      imported.push(entry);
    }

    return { imported, skipped };
  }

  validate(): MappingValidationResult {
    const m = this.requireActive();
    const errors: string[] = [];
    const warnings: string[] = [];

    // 重新加载 tileset 并校验 hash
    const loaded = this.tilesetMgr.loadTileset(m.tileset.resolvedPath, m.tileset.tileSize, m.tileset.columns);
    if (loaded.fileSha256 !== m.tileset.fileSha256) {
      errors.push('Tileset file sha256 mismatch: mapping tileset differs from current tileset file.');
    }

    const byTileId = new Map<number, string[]>();
    const entries = Object.values(m.entries);

    for (const e of entries) {
      if (e.tileId < 0 || e.tileId >= m.tileset.tileCount) {
        errors.push(`Out of bounds tileId for ${e.semantic}: ${e.tileId}`);
        continue;
      }

      const sliced = this.tilesetMgr.sliceTile(e.tileId);
      if (sliced.sha256 !== e.tileSha256) {
        errors.push(`Tile sha256 mismatch for ${e.semantic} (tileId=${e.tileId}): expected=${e.tileSha256}, actual=${sliced.sha256}`);
      }

      const list = byTileId.get(e.tileId) ?? [];
      list.push(e.semantic);
      byTileId.set(e.tileId, list);
    }

    const duplicateTileIds = Array.from(byTileId.entries())
      .filter(([, semantics]) => semantics.length > 1)
      .map(([tileId, semantics]) => ({ tileId, semantics }));

    if (duplicateTileIds.length > 0) {
      warnings.push(`Duplicate tileIds detected (${duplicateTileIds.length}). This can be intentional, but usually signals ambiguity.`);
    }

    return {
      ok: errors.length === 0,
      errors,
      warnings,
      stats: {
        entryCount: entries.length,
        duplicateTileIds,
      },
    };
  }

  saveToFile(relOrAbsPath: string): string {
    const m = this.requireActive();
    const outAbs = this.tilesetMgr.resolvePath(relOrAbsPath);
    const dir = path.dirname(outAbs);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(outAbs, JSON.stringify(m, null, 2), 'utf-8');
    return outAbs;
  }

  loadFromFile(relOrAbsPath: string): TilesetMapping {
    const abs = this.tilesetMgr.resolvePath(relOrAbsPath);
    const raw = fs.readFileSync(abs, 'utf-8');
    const mapping = JSON.parse(raw) as TilesetMapping;
    if (!mapping?.tileset?.resolvedPath) {
      // 兼容旧文件：补 resolvedPath
      mapping.tileset.resolvedPath = this.tilesetMgr.resolvePath(mapping.tileset.path);
    }
    this.mapping = mapping;
    return mapping;
  }
}

