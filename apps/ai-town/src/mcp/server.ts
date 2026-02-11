#!/usr/bin/env node
/**
 * Editor MCP Server
 * 地图编辑器 MCP 服务器 - 支持 Claude Desktop, Cursor, Codex
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import * as path from 'path';
import * as fs from 'fs';
import { spawnSync } from 'child_process';
import { PNG } from 'pngjs';

import { MapState } from './map-state.js';
import { LayerType, EMPTY_TILE } from './types.js';
import { BUILDING_TEMPLATES, getTemplate, listTemplates, GROUND_TILES, ROAD_TILES } from './building-templates.js';
import { TilesetManager } from './tileset.js';
import { MappingManager } from './mapping.js';

// 工作目录 - 用于保存地图文件
const WORKSPACE_DIR = process.env.EDITOR_MCP_WORKSPACE || process.cwd();
const MAPS_DIR = path.join(WORKSPACE_DIR, 'data');
const MCP_DATA_DIR = path.join(WORKSPACE_DIR, 'src', 'mcp-data');

// 全局地图状态
const mapState = new MapState();
const tilesetMgr = new TilesetManager(WORKSPACE_DIR);
const mappingMgr = new MappingManager(tilesetMgr);

type EntityBankIndexEntry = {
  entityId: number;
  startTileId: number;
  tilesW: number;
  tilesH: number;
};

type EntityBankIndex = {
  atlasPath: string;
  atlasPxW: number;
  atlasPxH: number;
  tileSize: number;
  columns: number;
  entries: EntityBankIndexEntry[];
};

type EntitySemanticRecord = {
  id?: string;
  label_zh?: string;
  category?: string;
  tags?: string[];
  interactive?: boolean;
  collider?: boolean;
  notes?: string;
};

const DEFAULT_ENTITY_INDEX_PATH = 'public/assets/binance_town/atlas_all_clean_entitybank_index.json';
const DEFAULT_ENTITY_SEMANTIC_PATH = 'public/assets/binance_town/atlas_all_entities_final_semantic.json';

const entityIndexCache = new Map<string, EntityBankIndex>();
const entitySemanticCache = new Map<string, Map<number, EntitySemanticRecord>>();
const atlasPngCache = new Map<string, PNG>();

// 创建 MCP 服务器
const server = new Server(
  {
    name: 'editor-mcp',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

// ============== Tool Definitions ==============

// 工具参数 Schema
const PlaceTileSchema = z.object({
  x: z.number().int().describe('X coordinate (tile position)'),
  y: z.number().int().describe('Y coordinate (tile position)'),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).describe('Layer to place tile on'),
  tileId: z.number().int().describe('Tile ID from tileset'),
});

const FillRectSchema = z.object({
  x1: z.number().int().describe('Start X coordinate'),
  y1: z.number().int().describe('Start Y coordinate'),
  x2: z.number().int().describe('End X coordinate'),
  y2: z.number().int().describe('End Y coordinate'),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).describe('Layer to fill'),
  tileId: z.number().int().describe('Tile ID to fill with'),
});

const DrawLineSchema = z.object({
  fromX: z.number().int().describe('Start X coordinate'),
  fromY: z.number().int().describe('Start Y coordinate'),
  toX: z.number().int().describe('End X coordinate'),
  toY: z.number().int().describe('End Y coordinate'),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).describe('Layer to draw on'),
  tileId: z.number().int().describe('Tile ID for the line'),
  width: z.number().int().min(1).max(10).default(1).describe('Line width in tiles'),
});

const PlaceBuildingSchema = z.object({
  x: z.number().int().describe('X coordinate for building placement'),
  y: z.number().int().describe('Y coordinate for building placement'),
  templateName: z.string().describe('Name of building template (e.g., "obelisk", "tree_small", "house")'),
});

const RenderPreviewSchema = z.object({
  width: z.number().int().min(20).max(120).default(64).describe('Preview width in characters'),
  height: z.number().int().min(10).max(60).default(32).describe('Preview height in characters'),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).default('bg0').describe('Layer to preview'),
});

const RenderPngPreviewSchema = z.object({
  output: z.string().describe('Output PNG path (absolute or relative to workspace)'),
  scale: z.number().int().min(1).max(8).default(1).describe('Nearest-neighbor upscale factor'),
  tilesetPath: z.string().optional().describe('Optional local tileset file path override'),
});

const SaveMapSchema = z.object({
  filename: z.string().describe('Filename for the map (e.g., "binance_town.js")'),
  tilesetPath: z.string().optional().describe('Custom tileset path to embed in the map file'),
});

const LoadMapSchema = z.object({
  filename: z.string().describe('Filename of the map to load'),
});

const ResizeMapSchema = z.object({
  width: z.number().int().min(8).max(512).describe('New map width in tiles'),
  height: z.number().int().min(8).max(512).describe('New map height in tiles'),
});

const FillGroundSchema = z.object({
  groundType: z.enum(['grass', 'sand', 'stone', 'water', 'dirt']).describe('Type of ground to fill'),
});

const DrawRoadSchema = z.object({
  fromX: z.number().int().describe('Start X coordinate'),
  fromY: z.number().int().describe('Start Y coordinate'),
  toX: z.number().int().describe('End X coordinate'),
  toY: z.number().int().describe('End Y coordinate'),
  width: z.number().int().min(1).max(5).default(2).describe('Road width in tiles'),
});

// ===== Tileset / Mapping Schemas =====
const TilesetLoadSchema = z.object({
  path: z.string().describe('Tileset image path (absolute or relative to workspace)'),
  tileSize: z.number().int().min(1).default(32).describe('Tile size in pixels'),
  columns: z.number().int().min(1).describe('Tileset columns (must match width/tileSize)'),
});

const TilesetGetTileSchema = z.object({
  tileId: z.number().int().min(0).describe('Tile ID'),
});

const TilesetPackSchema = z.object({
  inputs: z.array(z.string()).min(1).describe('Tileset PNG paths (absolute or relative to workspace)'),
  output: z.string().describe('Output atlas PNG path (absolute or relative to workspace)'),
  tileSize: z.number().int().min(1).default(32).describe('Tile size in pixels'),
  columns: z.number().int().min(1).optional().describe('Atlas columns (optional)'),
  mapOutput: z.string().optional().describe('Optional JSON mapping output path'),
});

const TilesetInspectSchema = z.object({
  path: z.string().describe('Tileset image path'),
});

const MappingCreateSchema = z.object({
  name: z.string().describe('Mapping name'),
  tilesetPath: z.string().describe('Tileset image path'),
  tileSize: z.number().int().min(1).default(32),
  columns: z.number().int().min(1),
});

const MappingAddSchema = z.object({
  semantic: z.string().describe('Semantic key, e.g. ground_sand'),
  tileId: z.number().int().min(0).describe('Tile ID'),
  note: z.string().optional(),
  category: z.string().optional(),
  walkable: z.boolean().optional(),
});

const MappingImportAssetsMapSchema = z.object({
  assetsMapPath: z.string().default('apps/ai-town/public/assets/binance_town/assets_map.json'),
  tilesetKey: z.enum(['exterior', 'interior', 'modern_main']),
});

const MappingCreateFromAssetsMapSchema = z.object({
  name: z.string().describe('Mapping name'),
  assetsMapPath: z.string().default('apps/ai-town/public/assets/binance_town/assets_map.json'),
  tilesetKey: z.enum(['exterior', 'interior', 'modern_main']),
});

const MappingSaveSchema = z.object({
  filename: z.string().describe('Output mapping filename, e.g. binance_town_modern.json'),
});

const MappingLoadSchema = z.object({
  filename: z.string().describe('Mapping filename to load'),
});

const PlaceSemanticSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).default('bg0'),
  semantic: z.string().describe('Semantic key present in active mapping'),
});

const FillRectSemanticSchema = z.object({
  x1: z.number().int(),
  y1: z.number().int(),
  x2: z.number().int(),
  y2: z.number().int(),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).default('bg0'),
  semantic: z.string(),
});

const ListEntitiesSchema = z.object({
  indexPath: z.string().default(DEFAULT_ENTITY_INDEX_PATH),
  semanticPath: z.string().default(DEFAULT_ENTITY_SEMANTIC_PATH),
  query: z.string().optional().describe('Optional keyword filter on label/category/tags'),
  limit: z.number().int().min(1).max(1000).default(200),
});

const PlaceEntitySchema = z.object({
  entityId: z.number().int().min(1).describe('Entity ID from entitybank index'),
  x: z.number().int().describe('Anchor X (tile coordinate)'),
  y: z.number().int().describe('Anchor Y (tile coordinate)'),
  layer: z.enum(['bg0', 'bg1', 'obj0', 'obj1']).default('obj1'),
  anchor: z.enum(['top_left', 'bottom_left', 'bottom_center', 'center']).default('bottom_center'),
  indexPath: z.string().default(DEFAULT_ENTITY_INDEX_PATH),
  clearFootprint: z.boolean().default(false).describe('Clear target layer footprint before placement'),
  alphaThreshold: z.number().int().min(0).max(255).default(1).describe('Only place tiles whose alpha max > threshold'),
});

function resolveTilesetFile(pathOrUrl: string): string {
  const input = String(pathOrUrl || '').trim();
  if (!input) {
    throw new Error('Empty tileset path');
  }
  // Runtime URL style from map files, e.g. /ai-town/assets/binance_town/atlas_all_clean.png
  if (input.startsWith('/ai-town/assets/')) {
    return path.join(WORKSPACE_DIR, 'public', input.replace('/ai-town/', ''));
  }
  if (input.startsWith('/assets/')) {
    return path.join(WORKSPACE_DIR, 'public', input.slice(1));
  }
  return tilesetMgr.resolvePath(input);
}

function resolveWorkspacePath(inputPath: string): string {
  const p = String(inputPath || '').trim();
  if (!p) throw new Error('Empty path');
  if (path.isAbsolute(p)) return p;
  return path.join(WORKSPACE_DIR, p);
}

function parseEntityNumber(id: string | undefined): number | null {
  if (!id) return null;
  const m = id.match(/entity_(\d+)\.png$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function loadEntityIndex(indexPathInput: string): { absPath: string; data: EntityBankIndex } {
  const absPath = resolveWorkspacePath(indexPathInput);
  const cached = entityIndexCache.get(absPath);
  if (cached) return { absPath, data: cached };
  const raw = fs.readFileSync(absPath, 'utf-8');
  const data = JSON.parse(raw) as EntityBankIndex;
  if (!Array.isArray(data.entries)) {
    throw new Error(`Invalid entity index format: ${absPath}`);
  }
  entityIndexCache.set(absPath, data);
  return { absPath, data };
}

function loadSemanticMap(semanticPathInput: string): Map<number, EntitySemanticRecord> {
  const absPath = resolveWorkspacePath(semanticPathInput);
  const cached = entitySemanticCache.get(absPath);
  if (cached) return cached;
  const raw = fs.readFileSync(absPath, 'utf-8');
  const arr = JSON.parse(raw) as EntitySemanticRecord[];
  if (!Array.isArray(arr)) {
    throw new Error(`Invalid semantic file format: ${absPath}`);
  }
  const m = new Map<number, EntitySemanticRecord>();
  for (const item of arr) {
    const num = parseEntityNumber(item.id);
    if (num !== null) m.set(num, item);
  }
  entitySemanticCache.set(absPath, m);
  return m;
}

function loadAtlasPng(absPath: string): PNG {
  const cached = atlasPngCache.get(absPath);
  if (cached) return cached;
  const png = PNG.sync.read(fs.readFileSync(absPath));
  atlasPngCache.set(absPath, png);
  return png;
}

function atlasPathFromIndex(index: EntityBankIndex): string {
  const p = String(index.atlasPath || '').trim();
  if (!p) throw new Error('entity index missing atlasPath');
  if (path.isAbsolute(p)) return p;
  return path.join(WORKSPACE_DIR, p);
}

// 注册工具列表
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'place_tile',
      description: 'Place a single tile at the specified position',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate (tile position)' },
          y: { type: 'number', description: 'Y coordinate (tile position)' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], description: 'Layer to place tile on' },
          tileId: { type: 'number', description: 'Tile ID from tileset' },
        },
        required: ['x', 'y', 'layer', 'tileId'],
      },
    },
    {
      name: 'fill_rect',
      description: 'Fill a rectangular area with a tile',
      inputSchema: {
        type: 'object',
        properties: {
          x1: { type: 'number', description: 'Start X coordinate' },
          y1: { type: 'number', description: 'Start Y coordinate' },
          x2: { type: 'number', description: 'End X coordinate' },
          y2: { type: 'number', description: 'End Y coordinate' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], description: 'Layer to fill' },
          tileId: { type: 'number', description: 'Tile ID to fill with' },
        },
        required: ['x1', 'y1', 'x2', 'y2', 'layer', 'tileId'],
      },
    },
    {
      name: 'draw_line',
      description: 'Draw a line between two points',
      inputSchema: {
        type: 'object',
        properties: {
          fromX: { type: 'number', description: 'Start X coordinate' },
          fromY: { type: 'number', description: 'Start Y coordinate' },
          toX: { type: 'number', description: 'End X coordinate' },
          toY: { type: 'number', description: 'End Y coordinate' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], description: 'Layer to draw on' },
          tileId: { type: 'number', description: 'Tile ID for the line' },
          width: { type: 'number', description: 'Line width in tiles', default: 1 },
        },
        required: ['fromX', 'fromY', 'toX', 'toY', 'layer', 'tileId'],
      },
    },
    {
      name: 'place_building',
      description: 'Place a predefined building template. Available templates: obelisk, tree_small, tree_large, lamp, fountain, house, tower, flowerbed, bench',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate for building placement' },
          y: { type: 'number', description: 'Y coordinate for building placement' },
          templateName: { type: 'string', description: 'Name of building template' },
        },
        required: ['x', 'y', 'templateName'],
      },
    },
    {
      name: 'fill_ground',
      description: 'Fill the entire map background with a ground type (grass, sand, stone, water, dirt)',
      inputSchema: {
        type: 'object',
        properties: {
          groundType: { type: 'string', enum: ['grass', 'sand', 'stone', 'water', 'dirt'], description: 'Type of ground to fill' },
        },
        required: ['groundType'],
      },
    },
    {
      name: 'draw_road',
      description: 'Draw a road between two points with proper road tiles',
      inputSchema: {
        type: 'object',
        properties: {
          fromX: { type: 'number', description: 'Start X coordinate' },
          fromY: { type: 'number', description: 'Start Y coordinate' },
          toX: { type: 'number', description: 'End X coordinate' },
          toY: { type: 'number', description: 'End Y coordinate' },
          width: { type: 'number', description: 'Road width in tiles', default: 2 },
        },
        required: ['fromX', 'fromY', 'toX', 'toY'],
      },
    },
    {
      name: 'render_preview',
      description: 'Render an ASCII preview of the current map state',
      inputSchema: {
        type: 'object',
        properties: {
          width: { type: 'number', description: 'Preview width in characters', default: 64 },
          height: { type: 'number', description: 'Preview height in characters', default: 32 },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], description: 'Layer to preview', default: 'bg0' },
        },
      },
    },
    {
      name: 'render_png_preview',
      description: 'Render current map as a composited PNG preview (bg0/bg1/obj0/obj1)',
      inputSchema: {
        type: 'object',
        properties: {
          output: { type: 'string', description: 'Output PNG path (absolute or relative to workspace)' },
          scale: { type: 'number', description: 'Nearest-neighbor upscale factor', default: 1 },
          tilesetPath: { type: 'string', description: 'Optional local tileset file path override' },
        },
        required: ['output'],
      },
    },
    {
      name: 'get_map_state',
      description: 'Get the current map statistics and configuration',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'save_map',
      description: 'Save the current map to a JavaScript file',
      inputSchema: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'Filename for the map (e.g., "binance_town.js")' },
          tilesetPath: { type: 'string', description: 'Custom tileset path to embed in the map file' },
        },
        required: ['filename'],
      },
    },
    {
      name: 'load_map',
      description: 'Load a map from a JavaScript file',
      inputSchema: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'Filename of the map to load' },
        },
        required: ['filename'],
      },
    },
    {
      name: 'resize_map',
      description: 'Resize map dimensions while preserving existing top-left content',
      inputSchema: {
        type: 'object',
        properties: {
          width: { type: 'number', description: 'New map width in tiles (8..512)' },
          height: { type: 'number', description: 'New map height in tiles (8..512)' },
        },
        required: ['width', 'height'],
      },
    },
    {
      name: 'clear_map',
      description: 'Clear all tiles from the map',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'clear_layer',
      description: 'Clear all tiles from a specific layer',
      inputSchema: {
        type: 'object',
        properties: {
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], description: 'Layer to clear' },
        },
        required: ['layer'],
      },
    },
    {
      name: 'undo',
      description: 'Undo the last map operation',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'list_templates',
      description: 'List all available building templates',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'get_tile',
      description: 'Get the tile ID at a specific position',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate' },
          y: { type: 'number', description: 'Y coordinate' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], description: 'Layer to read from' },
        },
        required: ['x', 'y', 'layer'],
      },
    },
    {
      name: 'tileset_load',
      description: 'Load a tileset PNG and validate grid parameters',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Tileset image path (absolute or relative to workspace)' },
          tileSize: { type: 'number', description: 'Tile size in pixels (default 32)', default: 32 },
          columns: { type: 'number', description: 'Tileset columns' },
        },
        required: ['path', 'columns'],
      },
    },
    {
      name: 'tileset_get_tile',
      description: 'Slice a tile by tileId; returns tile sha256 + base64 PNG preview',
      inputSchema: {
        type: 'object',
        properties: {
          tileId: { type: 'number', description: 'Tile ID' },
        },
        required: ['tileId'],
      },
    },
    {
      name: 'tileset_inspect',
      description: 'Inspect a tileset PNG: width/height/file sha256 (no grid assumptions)',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Tileset image path' },
        },
        required: ['path'],
      },
    },
    {
      name: 'tileset_pack',
      description: 'Pack multiple tileset PNGs into a single atlas + optional mapping JSON',
      inputSchema: {
        type: 'object',
        properties: {
          inputs: { type: 'array', items: { type: 'string' }, description: 'Tileset PNG paths' },
          output: { type: 'string', description: 'Output atlas PNG path' },
          tileSize: { type: 'number', description: 'Tile size in pixels (default 32)', default: 32 },
          columns: { type: 'number', description: 'Atlas columns (optional)' },
          mapOutput: { type: 'string', description: 'Optional mapping JSON output path' },
        },
        required: ['inputs', 'output'],
      },
    },
    {
      name: 'mapping_create',
      description: 'Create a new semantic->tileId mapping bound to a tileset (with sha256 anchors)',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Mapping name' },
          tilesetPath: { type: 'string', description: 'Tileset image path' },
          tileSize: { type: 'number', description: 'Tile size in px (default 32)', default: 32 },
          columns: { type: 'number', description: 'Tileset columns' },
        },
        required: ['name', 'tilesetPath', 'columns'],
      },
    },
    {
      name: 'mapping_create_from_assets_map',
      description: 'Create mapping by reading assets_map.json and auto-deriving tileSize/columns from real PNG dimensions (then import mapping_hint if present).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Mapping name' },
          assetsMapPath: { type: 'string', description: 'assets_map.json path' },
          tilesetKey: { type: 'string', enum: ['exterior', 'interior', 'modern_main'], description: 'Tileset key' },
        },
        required: ['name', 'tilesetKey'],
      },
    },
    {
      name: 'mapping_add',
      description: 'Add/overwrite one mapping entry. Tile sha256 is computed by MCP (deterministic).',
      inputSchema: {
        type: 'object',
        properties: {
          semantic: { type: 'string', description: 'Semantic key' },
          tileId: { type: 'number', description: 'Tile ID' },
          note: { type: 'string' },
          category: { type: 'string' },
          walkable: { type: 'boolean' },
        },
        required: ['semantic', 'tileId'],
      },
    },
    {
      name: 'mapping_import_assets_map_hints',
      description: 'Import mapping_hint entries from assets_map.json (deterministic col/row->tileId)',
      inputSchema: {
        type: 'object',
        properties: {
          assetsMapPath: { type: 'string', description: 'assets_map.json path' },
          tilesetKey: { type: 'string', enum: ['exterior', 'interior', 'modern_main'], description: 'Tileset key' },
        },
        required: ['tilesetKey'],
      },
    },
    {
      name: 'mapping_validate',
      description: 'Validate active mapping against tileset: bounds + sha256 match + duplicate tileId warnings',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'mapping_save',
      description: 'Save active mapping under src/mcp-data/mappings/',
      inputSchema: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'Output filename, e.g. binance_town_modern.json' },
        },
        required: ['filename'],
      },
    },
    {
      name: 'mapping_load',
      description: 'Load mapping from src/mcp-data/mappings/',
      inputSchema: {
        type: 'object',
        properties: {
          filename: { type: 'string', description: 'Mapping filename' },
        },
        required: ['filename'],
      },
    },
    {
      name: 'list_entities',
      description: 'List curated entities from entitybank index (+semantic labels), for manual curation by entityId',
      inputSchema: {
        type: 'object',
        properties: {
          indexPath: { type: 'string', description: 'Entitybank index JSON path' },
          semanticPath: { type: 'string', description: 'Entity semantic JSON path' },
          query: { type: 'string', description: 'Keyword filter (label/category/tags)' },
          limit: { type: 'number', description: 'Max rows (1..1000)', default: 200 },
        },
      },
    },
    {
      name: 'place_entity',
      description: 'Place one full entity (multi-tile) from entitybank index onto a map layer',
      inputSchema: {
        type: 'object',
        properties: {
          entityId: { type: 'number', description: 'Entity ID from index' },
          x: { type: 'number', description: 'Anchor X in tiles' },
          y: { type: 'number', description: 'Anchor Y in tiles' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], default: 'obj1' },
          anchor: { type: 'string', enum: ['top_left', 'bottom_left', 'bottom_center', 'center'], default: 'bottom_center' },
          indexPath: { type: 'string', description: 'Entitybank index JSON path' },
          clearFootprint: { type: 'boolean', description: 'Clear footprint first', default: false },
          alphaThreshold: { type: 'number', description: 'Alpha threshold 0..255', default: 1 },
        },
        required: ['entityId', 'x', 'y'],
      },
    },
    {
      name: 'place_semantic',
      description: 'Place a tile using semantic key from active mapping (AI avoids raw tileId).',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number' },
          y: { type: 'number' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], default: 'bg0' },
          semantic: { type: 'string' },
        },
        required: ['x', 'y', 'semantic'],
      },
    },
    {
      name: 'fill_rect_semantic',
      description: 'Fill rect using semantic key from active mapping.',
      inputSchema: {
        type: 'object',
        properties: {
          x1: { type: 'number' },
          y1: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' },
          layer: { type: 'string', enum: ['bg0', 'bg1', 'obj0', 'obj1'], default: 'bg0' },
          semantic: { type: 'string' },
        },
        required: ['x1', 'y1', 'x2', 'y2', 'semantic'],
      },
    },
  ],
}));

// 处理工具调用
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'place_tile': {
        const { x, y, layer, tileId } = PlaceTileSchema.parse(args);
        const success = mapState.placeTile(x, y, layer as LayerType, tileId);
        return {
          content: [{ type: 'text', text: success 
            ? `Placed tile ${tileId} at (${x}, ${y}) on layer ${layer}` 
            : `Failed to place tile: coordinates out of bounds` }],
        };
      }

      case 'fill_rect': {
        const { x1, y1, x2, y2, layer, tileId } = FillRectSchema.parse(args);
        const count = mapState.fillRect({ x1, y1, x2, y2 }, layer as LayerType, tileId);
        return {
          content: [{ type: 'text', text: `Filled ${count} tiles with tileId ${tileId} on layer ${layer}` }],
        };
      }

      case 'draw_line': {
        const { fromX, fromY, toX, toY, layer, tileId, width } = DrawLineSchema.parse(args);
        const count = mapState.drawLine({ x: fromX, y: fromY }, { x: toX, y: toY }, layer as LayerType, tileId, width);
        return {
          content: [{ type: 'text', text: `Drew line with ${count} tiles from (${fromX}, ${fromY}) to (${toX}, ${toY})` }],
        };
      }

      case 'place_building': {
        const { x, y, templateName } = PlaceBuildingSchema.parse(args);
        const template = getTemplate(templateName);
        if (!template) {
          return {
            content: [{ type: 'text', text: `Template "${templateName}" not found. Available: ${Object.keys(BUILDING_TEMPLATES).join(', ')}` }],
          };
        }
        mapState.placeBuilding(x, y, template);
        return {
          content: [{ type: 'text', text: `Placed ${template.name} at (${x}, ${y})` }],
        };
      }

      case 'fill_ground': {
        const { groundType } = FillGroundSchema.parse(args);
        const tileId = GROUND_TILES[groundType as keyof typeof GROUND_TILES];
        const state = mapState.getState();
        const count = mapState.fillRect(
          { x1: 0, y1: 0, x2: state.config.mapWidth - 1, y2: state.config.mapHeight - 1 },
          'bg0',
          tileId
        );
        return {
          content: [{ type: 'text', text: `Filled entire map (${count} tiles) with ${groundType} (tileId: ${tileId})` }],
        };
      }

      case 'draw_road': {
        const { fromX, fromY, toX, toY, width } = DrawRoadSchema.parse(args);
        // 判断道路方向
        const isHorizontal = Math.abs(toX - fromX) > Math.abs(toY - fromY);
        const tileId = isHorizontal ? ROAD_TILES.horizontal : ROAD_TILES.vertical;
        const count = mapState.drawLine({ x: fromX, y: fromY }, { x: toX, y: toY }, 'bg0', tileId, width);
        return {
          content: [{ type: 'text', text: `Drew road (${isHorizontal ? 'horizontal' : 'vertical'}) with ${count} tiles` }],
        };
      }

      case 'render_preview': {
        const { width, height, layer } = RenderPreviewSchema.parse(args || {});
        const preview = mapState.renderAsciiPreview({ width, height, layer: layer as LayerType });
        return {
          content: [{ type: 'text', text: preview }],
        };
      }

      case 'render_png_preview': {
        const { output, scale, tilesetPath } = RenderPngPreviewSchema.parse(args || {});
        const state = mapState.getState();
        const configuredTileset = tilesetPath || state.config.tilesetPath;
        const resolvedTileset = resolveTilesetFile(configuredTileset);
        const resolvedOutput = path.isAbsolute(output) ? output : path.join(WORKSPACE_DIR, output);
        if (!fs.existsSync(resolvedTileset)) {
          return {
            content: [{ type: 'text', text: `Tileset not found: ${resolvedTileset}` }],
            isError: true,
          };
        }
        const rendered = mapState.renderCompositePreview(resolvedTileset, resolvedOutput, { scale });
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ...rendered,
              tileset: resolvedTileset,
            }, null, 2),
          }],
        };
      }

      case 'get_map_state': {
        const stats = mapState.getStats();
        const state = mapState.getState();
        return {
          content: [{ type: 'text', text: JSON.stringify({ stats, config: state.config }, null, 2) }],
        };
      }

      case 'save_map': {
        const { filename, tilesetPath } = SaveMapSchema.parse(args);
        const filePath = path.join(MAPS_DIR, filename);
        
        // 确保目录存在
        if (!fs.existsSync(MAPS_DIR)) {
          fs.mkdirSync(MAPS_DIR, { recursive: true });
        }
        
        const success = mapState.saveToFile(filePath, tilesetPath);
        return {
          content: [{ type: 'text', text: success 
            ? `Map saved to ${filePath}` 
            : `Failed to save map` }],
        };
      }

      case 'load_map': {
        const { filename } = LoadMapSchema.parse(args);
        const filePath = path.join(MAPS_DIR, filename);
        
        if (!fs.existsSync(filePath)) {
          return {
            content: [{ type: 'text', text: `File not found: ${filePath}` }],
          };
        }
        
        const success = await mapState.loadFromFile(filePath);
        return {
          content: [{ type: 'text', text: success 
            ? `Map loaded from ${filePath}` 
            : `Failed to load map` }],
        };
      }

      case 'resize_map': {
        const { width, height } = ResizeMapSchema.parse(args ?? {});
        const result = mapState.resizeMap(width, height);
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, ...result }, null, 2) }],
        };
      }

      case 'clear_map': {
        mapState.clearMap();
        return {
          content: [{ type: 'text', text: 'Map cleared' }],
        };
      }

      case 'clear_layer': {
        const layer = (args as { layer: LayerType }).layer;
        mapState.clearLayer(layer);
        return {
          content: [{ type: 'text', text: `Layer ${layer} cleared` }],
        };
      }

      case 'undo': {
        const success = mapState.undo();
        return {
          content: [{ type: 'text', text: success ? 'Undo successful' : 'Nothing to undo' }],
        };
      }

      case 'list_templates': {
        const templates = listTemplates();
        return {
          content: [{ type: 'text', text: JSON.stringify(templates, null, 2) }],
        };
      }

      case 'get_tile': {
        const { x, y, layer } = args as { x: number; y: number; layer: LayerType };
        const tileId = mapState.getTile(x, y, layer);
        return {
          content: [{ type: 'text', text: `Tile at (${x}, ${y}) on layer ${layer}: ${tileId === EMPTY_TILE ? 'empty' : tileId}` }],
        };
      }

      case 'tileset_load': {
        const { path: tsPath, tileSize, columns } = TilesetLoadSchema.parse(args);
        const loaded = tilesetMgr.loadTileset(tsPath, tileSize, columns);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              tileset: {
                sourcePath: loaded.sourcePath,
                tileSize: loaded.tileSize,
                columns: loaded.columns,
                rows: loaded.rows,
                width: loaded.width,
                height: loaded.height,
                tileCount: loaded.tileCount,
                fileSha256: loaded.fileSha256,
              },
            }, null, 2),
          }],
        };
      }

      case 'tileset_get_tile': {
        const { tileId } = TilesetGetTileSchema.parse(args);
        const sliced = tilesetMgr.sliceTile(tileId);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              tile: sliced,
              // 使用方式：data:image/png;base64,<pngBase64>
              dataUrl: `data:image/png;base64,${sliced.pngBase64}`,
            }, null, 2),
          }],
        };
      }

      case 'tileset_inspect': {
        const { path: tsPath } = TilesetInspectSchema.parse(args);
        const info = tilesetMgr.inspect(tsPath);
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, ...info }, null, 2) }],
        };
      }

      case 'tileset_pack': {
        const { inputs, output, tileSize, columns, mapOutput } = TilesetPackSchema.parse(args);
        const scriptPath = path.join(WORKSPACE_DIR, 'scripts', 'tileset_pack.py');
        if (!fs.existsSync(scriptPath)) {
          return {
            content: [{ type: 'text', text: `tileset_pack.py not found at ${scriptPath}` }],
            isError: true,
          };
        }
        const resolvedInputs = inputs.map((p) => tilesetMgr.resolvePath(p));
        const resolvedOutput = tilesetMgr.resolvePath(output);
        const resolvedMap = mapOutput ? tilesetMgr.resolvePath(mapOutput) : null;

        const pythonBin = process.env.PYTHON || 'python';
        const argsList = [
          scriptPath,
          ...resolvedInputs,
          '--tile-size',
          String(tileSize),
          '--output',
          resolvedOutput,
        ];
        if (columns) {
          argsList.push('--columns', String(columns));
        }
        if (resolvedMap) {
          argsList.push('--map-output', resolvedMap);
        }

        const result = spawnSync(pythonBin, argsList, { encoding: 'utf-8' });
        if (result.status !== 0) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    ok: false,
                    error: 'tileset_pack failed',
                    stdout: result.stdout,
                    stderr: result.stderr,
                  },
                  null,
                  2,
                ),
              },
            ],
            isError: true,
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: true,
                  output: resolvedOutput,
                  mapOutput: resolvedMap,
                },
                null,
                2,
              ),
            },
          ],
        };
      }

      case 'mapping_create': {
        const { name: mappingName, tilesetPath, tileSize, columns } = MappingCreateSchema.parse(args);
        const mapping = mappingMgr.create(mappingName, tilesetPath, tileSize, columns);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({ ok: true, mapping: { name: mapping.name, createdAt: mapping.createdAt, tileset: mapping.tileset } }, null, 2),
          }],
        };
      }

      case 'mapping_create_from_assets_map': {
        const { name: mappingName, assetsMapPath, tilesetKey } = MappingCreateFromAssetsMapSchema.parse(args ?? {});
        // 读取 assets_map.json 并解析 tileset meta
        const abs = tilesetMgr.resolvePath(assetsMapPath);
        const raw = fs.readFileSync(abs, 'utf-8');
        const json = JSON.parse(raw) as any;
        const ts = json?.tilesets?.[tilesetKey];
        if (!ts?.path) {
          return { content: [{ type: 'text', text: `tilesets.${tilesetKey}.path missing in assets_map.json` }], isError: true };
        }

        // 解析 tilesetPath（支持 public root 下的 assets/ 前缀）
        const tilesetPathRaw: string = ts.path;
        const parts = abs.split(path.sep);
        const idx = parts.lastIndexOf('public');
        let tilesetPathResolvedForWs = tilesetPathRaw;
        const try1 = tilesetMgr.resolvePath(tilesetPathRaw);
        if (!fs.existsSync(try1) && idx >= 0) {
          const publicRootAbs = parts.slice(0, idx + 1).join(path.sep);
          const candidateAbs = path.join(publicRootAbs, tilesetPathRaw);
          if (fs.existsSync(candidateAbs)) {
            const ws = tilesetMgr.getWorkspaceDir();
            const rel = path.relative(ws, candidateAbs);
            tilesetPathResolvedForWs = rel.startsWith('..') ? candidateAbs : rel;
          }
        }

        // 读 PNG 尺寸（无 grid 假设）
        const info = tilesetMgr.inspect(tilesetPathResolvedForWs);

        // assets_map 里的提示
        const tileSizeHint: number | undefined = ts.tile_size ?? ts.tileSize;
        const columnsHint: number | undefined = ts.columns;

        // 以“真实 PNG 尺寸”推导 grid
        // 优先：用 columnsHint 推导 tileSize=width/columnsHint（若为整数且 height 可整除）
        let tileSize: number | null = null;
        let columns: number | null = null;
        if (Number.isInteger(columnsHint) && columnsHint! > 0 && info.width % columnsHint! === 0) {
          const derivedTileSize = info.width / columnsHint!;
          if (Number.isInteger(derivedTileSize) && derivedTileSize > 0 && info.height % derivedTileSize === 0) {
            tileSize = derivedTileSize;
            columns = columnsHint!;
          }
        }
        // 备选：用 tileSizeHint 推导 columns=width/tileSizeHint
        if ((tileSize === null || columns === null) && Number.isInteger(tileSizeHint) && tileSizeHint! > 0) {
          if (info.width % tileSizeHint! === 0 && info.height % tileSizeHint! === 0) {
            tileSize = tileSizeHint!;
            columns = info.width / tileSizeHint!;
          }
        }

        if (tileSize === null || columns === null) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, message: 'Failed to derive tileSize/columns from PNG dimensions', tileset: info, tileSizeHint, columnsHint }, null, 2) }],
            isError: true,
          };
        }

        const mapping = mappingMgr.create(mappingName, tilesetPathResolvedForWs, tileSize, columns);
        // 如果有 hint，导入；没有也没关系（modern_main 目前就没有）
        try {
          mappingMgr.importFromAssetsMapJson({ assetsMapPath, tilesetKey });
        } catch (e) {
          // hint 导入失败不阻断 create，但会在 validate 阶段暴露
          console.error('mapping_import_assets_map_hints failed:', e);
        }
        const validation = mappingMgr.validate();
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: validation.ok, mapping: { name: mapping.name, tileset: mapping.tileset, entryCount: Object.keys(mapping.entries).length }, validation }, null, 2) }],
          isError: !validation.ok,
        };
      }

      case 'mapping_add': {
        const { semantic, tileId, note, category, walkable } = MappingAddSchema.parse(args);
        const entry = mappingMgr.addEntry({ semantic, tileId, note, category, walkable });
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, entry }, null, 2) }],
        };
      }

      case 'mapping_import_assets_map_hints': {
        const { assetsMapPath, tilesetKey } = MappingImportAssetsMapSchema.parse(args ?? {});
        const res = mappingMgr.importFromAssetsMapJson({ assetsMapPath, tilesetKey });
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, ...res }, null, 2) }],
        };
      }

      case 'mapping_validate': {
        const result = mappingMgr.validate();
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: !result.ok,
        };
      }

      case 'mapping_save': {
        const { filename } = MappingSaveSchema.parse(args);
        const outPath = path.join(MCP_DATA_DIR, 'mappings', filename);
        const abs = mappingMgr.saveToFile(outPath);
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, savedTo: abs }, null, 2) }],
        };
      }

      case 'mapping_load': {
        const { filename } = MappingLoadSchema.parse(args);
        const inPath = path.join(MCP_DATA_DIR, 'mappings', filename);
        const mapping = mappingMgr.loadFromFile(inPath);
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, mapping: { name: mapping.name, createdAt: mapping.createdAt, tileset: mapping.tileset, entryCount: Object.keys(mapping.entries).length } }, null, 2) }],
        };
      }

      case 'list_entities': {
        const { indexPath, semanticPath, query, limit } = ListEntitiesSchema.parse(args ?? {});
        const { absPath, data: indexData } = loadEntityIndex(indexPath);
        const sem = loadSemanticMap(semanticPath);
        const q = (query || '').trim().toLowerCase();

        const rows = indexData.entries.map((entry) => {
          const s = sem.get(entry.entityId);
          return {
            entityId: entry.entityId,
            label_zh: s?.label_zh ?? '',
            category: s?.category ?? '',
            tags: s?.tags ?? [],
            interactive: s?.interactive ?? false,
            collider: s?.collider ?? false,
            tilesW: entry.tilesW,
            tilesH: entry.tilesH,
            startTileId: entry.startTileId,
          };
        });

        const filtered = q
          ? rows.filter((r) => {
              const tags = Array.isArray(r.tags) ? r.tags.join(' ') : '';
              const hay = `${r.label_zh} ${r.category} ${tags}`.toLowerCase();
              return hay.includes(q);
            })
          : rows;

        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              indexPath: absPath,
              count: filtered.length,
              rows: filtered.slice(0, limit),
            }, null, 2),
          }],
        };
      }

      case 'place_entity': {
        const {
          entityId,
          x,
          y,
          layer,
          anchor,
          indexPath,
          clearFootprint,
          alphaThreshold,
        } = PlaceEntitySchema.parse(args ?? {});

        const { data: indexData } = loadEntityIndex(indexPath);
        const entry = indexData.entries.find((e) => e.entityId === entityId);
        if (!entry) {
          return {
            content: [{ type: 'text', text: `Entity ${entityId} not found in index` }],
            isError: true,
          };
        }

        const atlasAbs = atlasPathFromIndex(indexData);
        if (!fs.existsSync(atlasAbs)) {
          return {
            content: [{ type: 'text', text: `Atlas file not found: ${atlasAbs}` }],
            isError: true,
          };
        }

        // Ensure map tileset is compatible with the chosen entitybank atlas.
        const currentTileset = path.resolve(resolveTilesetFile(mapState.getState().config.tilesetPath));
        if (currentTileset !== path.resolve(atlasAbs)) {
          return {
            content: [{
              type: 'text',
              text: `Map tileset mismatch. Current=${currentTileset}, entity atlas=${atlasAbs}. Please load/use map with this tileset first.`,
            }],
            isError: true,
          };
        }

        const atlas = loadAtlasPng(atlasAbs);
        const tileSize = indexData.tileSize;
        const cols = indexData.columns;

        if (cols <= 0 || tileSize <= 0) {
          return {
            content: [{ type: 'text', text: 'Invalid index: columns/tileSize must be > 0' }],
            isError: true,
          };
        }

        let baseX = x;
        let baseY = y;
        if (anchor === 'bottom_left') {
          baseY = y - (entry.tilesH - 1);
        } else if (anchor === 'bottom_center') {
          baseX = x - Math.floor(entry.tilesW / 2);
          baseY = y - (entry.tilesH - 1);
        } else if (anchor === 'center') {
          baseX = x - Math.floor(entry.tilesW / 2);
          baseY = y - Math.floor(entry.tilesH / 2);
        }

        const placements: Array<{ x: number; y: number; layer: LayerType; tileId: number }> = [];
        if (clearFootprint) {
          for (let ty = 0; ty < entry.tilesH; ty++) {
            for (let tx = 0; tx < entry.tilesW; tx++) {
              placements.push({
                x: baseX + tx,
                y: baseY + ty,
                layer: layer as LayerType,
                tileId: EMPTY_TILE,
              });
            }
          }
        }

        let candidateTiles = 0;
        let alphaRejected = 0;
        for (let ty = 0; ty < entry.tilesH; ty++) {
          for (let tx = 0; tx < entry.tilesW; tx++) {
            const tileId = entry.startTileId + tx + ty * cols;
            candidateTiles++;

            const srcTileX = tileId % cols;
            const srcTileY = Math.floor(tileId / cols);
            const sx0 = srcTileX * tileSize;
            const sy0 = srcTileY * tileSize;
            if (sx0 < 0 || sy0 < 0 || sx0 + tileSize > atlas.width || sy0 + tileSize > atlas.height) {
              alphaRejected++;
              continue;
            }

            let keep = false;
            for (let py = 0; py < tileSize && !keep; py++) {
              for (let px = 0; px < tileSize; px++) {
                const idx = ((sy0 + py) * atlas.width + (sx0 + px)) * 4 + 3;
                if ((atlas.data[idx] ?? 0) > alphaThreshold) {
                  keep = true;
                  break;
                }
              }
            }

            if (!keep) {
              alphaRejected++;
              continue;
            }

            placements.push({
              x: baseX + tx,
              y: baseY + ty,
              layer: layer as LayerType,
              tileId,
            });
          }
        }

        const result = mapState.placeTilesBatch(placements);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              entityId,
              anchor,
              layer,
              base: { x: baseX, y: baseY },
              size: { w: entry.tilesW, h: entry.tilesH },
              stats: {
                candidateTiles,
                alphaRejected,
                placed: result.placed,
                skippedOutOfBounds: result.skipped,
                clearFootprint,
              },
            }, null, 2),
          }],
        };
      }

      case 'place_semantic': {
        const { x, y, layer, semantic } = PlaceSemanticSchema.parse(args);
        const entry = mappingMgr.getEntry(semantic);
        if (!entry) {
          return { content: [{ type: 'text', text: `Semantic not found in active mapping: ${semantic}` }], isError: true };
        }
        const success = mapState.placeTile(x, y, layer as LayerType, entry.tileId);
        return {
          content: [{ type: 'text', text: success ? `Placed semantic ${semantic} (tileId=${entry.tileId}) at (${x},${y}) layer=${layer}` : 'Out of bounds' }],
          isError: !success,
        };
      }

      case 'fill_rect_semantic': {
        const { x1, y1, x2, y2, layer, semantic } = FillRectSemanticSchema.parse(args);
        const entry = mappingMgr.getEntry(semantic);
        if (!entry) {
          return { content: [{ type: 'text', text: `Semantic not found in active mapping: ${semantic}` }], isError: true };
        }
        const count = mapState.fillRect({ x1, y1, x2, y2 }, layer as LayerType, entry.tileId);
        return {
          content: [{ type: 'text', text: `Filled ${count} tiles with semantic ${semantic} (tileId=${entry.tileId}) layer=${layer}` }],
        };
      }

      default:
        return {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (error) {
    return {
      content: [{ type: 'text', text: `Error: ${error instanceof Error ? error.message : String(error)}` }],
      isError: true,
    };
  }
});

// ============== Resources ==============

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: 'editor://map/current',
      name: 'Current Map State',
      description: 'The current state of the map being edited',
      mimeType: 'application/json',
    },
    {
      uri: 'editor://map/preview',
      name: 'Map ASCII Preview',
      description: 'ASCII art preview of the current map',
      mimeType: 'text/plain',
    },
    {
      uri: 'editor://templates',
      name: 'Building Templates',
      description: 'List of available building templates',
      mimeType: 'application/json',
    },
    {
      uri: 'editor://tiles/ground',
      name: 'Ground Tile IDs',
      description: 'Available ground tile types and their IDs',
      mimeType: 'application/json',
    },
    {
      uri: 'editor://tiles/road',
      name: 'Road Tile IDs',
      description: 'Available road tile types and their IDs',
      mimeType: 'application/json',
    },
    {
      uri: 'editor://mapping/active',
      name: 'Active Mapping',
      description: 'Active semantic->tileId mapping (validated with sha256 anchors)',
      mimeType: 'application/json',
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  switch (uri) {
    case 'editor://map/current':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(mapState.getState(), null, 2),
          },
        ],
      };

    case 'editor://map/preview':
      return {
        contents: [
          {
            uri,
            mimeType: 'text/plain',
            text: mapState.renderAsciiPreview(),
          },
        ],
      };

    case 'editor://templates':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(listTemplates(), null, 2),
          },
        ],
      };

    case 'editor://tiles/ground':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(GROUND_TILES, null, 2),
          },
        ],
      };

    case 'editor://tiles/road':
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(ROAD_TILES, null, 2),
          },
        ],
      };

    case 'editor://mapping/active': {
      const m = mappingMgr.getActive();
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(m ?? { ok: false, message: 'no active mapping' }, null, 2),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown resource: ${uri}`);
  }
});

// ============== Main ==============

async function main() {
  console.error('Editor MCP Server starting...');
  console.error(`Workspace: ${WORKSPACE_DIR}`);
  console.error(`Maps directory: ${MAPS_DIR}`);
  console.error(`MCP data directory: ${MCP_DATA_DIR}`);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  
  console.error('Editor MCP Server running on stdio');
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
