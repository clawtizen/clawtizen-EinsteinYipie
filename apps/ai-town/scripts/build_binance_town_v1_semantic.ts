import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { MapState } from '../src/mcp/map-state.ts';
import { EMPTY_TILE } from '../src/mcp/types.ts';

type EntityRow = {
  id: number;
  bbox: { x: number; y: number; w: number; h: number };
  area?: number;
};

type SemanticRow = {
  id: string;
  label_zh?: string;
  category?: string;
  tags?: string[];
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const root = path.resolve(appRoot, '..', '..');

const entitiesPath = path.join(
  appRoot,
  'public/assets/binance_town/atlas_all_entities_final.json',
);
const semanticPath = path.join(
  appRoot,
  'public/assets/binance_town/atlas_all_entities_final_semantic.json',
);
const baseAtlasPath = path.join(appRoot, 'public/assets/binance_town/atlas_all_clean.png');
const entityBankAtlasPath = path.join(
  appRoot,
  'public/assets/binance_town/atlas_all_clean_entitybank.png',
);
const entityCropDir = path.join(
  appRoot,
  'public/assets/binance_town/entities/final_crops/rgba',
);
const mappingPath = path.join(appRoot, 'src/mcp-data/mappings/binance_town_v1.json');
const outMapPath = path.join(appRoot, 'data/binance_town_v1.js');
const entityBankIndexPath = path.join(
  appRoot,
  'public/assets/binance_town/atlas_all_clean_entitybank_index.json',
);

const TILE_SIZE = 32;
const ATLAS_COLUMNS = 64;
const MAP_W = 96;
const MAP_H = 72;

const entitiesJson = JSON.parse(fs.readFileSync(entitiesPath, 'utf8')) as {
  entities: EntityRow[];
};
const semanticRows = JSON.parse(fs.readFileSync(semanticPath, 'utf8')) as SemanticRow[];
const mappingJson = JSON.parse(fs.readFileSync(mappingPath, 'utf8')) as {
  entries?: Record<string, { tileId?: number }>;
};
type EntityRenderDef = {
  startTileId: number;
  tilesW: number;
  tilesH: number;
  occupancy: number[][];
};

function buildEntityBankAtlas(): {
  atlasPath: string;
  atlasPxW: number;
  atlasPxH: number;
  renderByEntityId: Map<number, EntityRenderDef>;
} {
  const base = PNG.sync.read(fs.readFileSync(baseAtlasPath));
  const baseRows = Math.floor(base.height / TILE_SIZE);
  const atlasPxW = base.width;
  const atlasCols = Math.floor(atlasPxW / TILE_SIZE);

  if (atlasCols !== ATLAS_COLUMNS) {
    throw new Error(`Unexpected atlas column count: ${atlasCols}, expected ${ATLAS_COLUMNS}`);
  }

  const cropFromBase = (bbox: EntityRow['bbox']): PNG => {
    const w = Math.max(1, Math.floor(bbox.w));
    const h = Math.max(1, Math.floor(bbox.h));
    const x0 = Math.max(0, Math.floor(bbox.x));
    const y0 = Math.max(0, Math.floor(bbox.y));
    const cw = Math.min(w, Math.max(1, base.width - x0));
    const ch = Math.min(h, Math.max(1, base.height - y0));
    const out = new PNG({ width: cw, height: ch });
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const si = ((y0 + y) * base.width + (x0 + x)) * 4;
        const di = (y * cw + x) * 4;
        out.data[di] = base.data[si];
        out.data[di + 1] = base.data[si + 1];
        out.data[di + 2] = base.data[si + 2];
        out.data[di + 3] = base.data[si + 3];
      }
    }
    return out;
  };

  const trimByAlpha = (src: PNG, alphaMin = 10): PNG => {
    let minX = src.width;
    let minY = src.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const ai = (y * src.width + x) * 4 + 3;
        if (src.data[ai] < alphaMin) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < minX || maxY < minY) return src;
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const out = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const si = ((minY + y) * src.width + (minX + x)) * 4;
        const di = (y * w + x) * 4;
        out.data[di] = src.data[si];
        out.data[di + 1] = src.data[si + 1];
        out.data[di + 2] = src.data[si + 2];
        out.data[di + 3] = src.data[si + 3];
      }
    }
    return out;
  };

  const removeTinyAlphaComponents = (src: PNG, alphaMin = 10): PNG => {
    const w = src.width;
    const h = src.height;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const ai = (y * w + x) * 4 + 3;
        mask[y * w + x] = src.data[ai] >= alphaMin ? 1 : 0;
      }
    }

    const visited = new Uint8Array(w * h);
    const components: number[][] = [];
    const qx = new Int32Array(w * h);
    const qy = new Int32Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i0 = y * w + x;
        if (!mask[i0] || visited[i0]) continue;
        let head = 0;
        let tail = 0;
        qx[tail] = x;
        qy[tail] = y;
        tail += 1;
        visited[i0] = 1;
        const pixels: number[] = [];

        while (head < tail) {
          const cx = qx[head];
          const cy = qy[head];
          head += 1;
          const ci = cy * w + cx;
          pixels.push(ci);
          const n4 = [
            [cx + 1, cy],
            [cx - 1, cy],
            [cx, cy + 1],
            [cx, cy - 1],
          ] as const;
          for (const [nx, ny] of n4) {
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const ni = ny * w + nx;
            if (!mask[ni] || visited[ni]) continue;
            visited[ni] = 1;
            qx[tail] = nx;
            qy[tail] = ny;
            tail += 1;
          }
        }
        components.push(pixels);
      }
    }

    if (components.length <= 1) return src;
    let largest = 0;
    for (const c of components) largest = Math.max(largest, c.length);
    const minKeep = Math.max(24, Math.floor(largest * 0.03));
    const keepMask = new Uint8Array(w * h);
    for (const c of components) {
      if (c.length < minKeep) continue;
      for (const p of c) keepMask[p] = 1;
    }

    const out = new PNG({ width: w, height: h });
    out.data.set(src.data);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const pi = y * w + x;
        if (keepMask[pi]) continue;
        const i = pi * 4;
        out.data[i] = 0;
        out.data[i + 1] = 0;
        out.data[i + 2] = 0;
        out.data[i + 3] = 0;
      }
    }
    return out;
  };

  const crops = entitiesJson.entities
    .map((entity) => {
      const cropPath = path.join(entityCropDir, `entity_${String(entity.id).padStart(4, '0')}.png`);
      const cropRaw = fs.existsSync(cropPath)
        ? PNG.sync.read(fs.readFileSync(cropPath))
        : cropFromBase(entity.bbox);
      const crop = trimByAlpha(removeTinyAlphaComponents(cropRaw, 80), 80);
      const tilesW = Math.max(1, Math.ceil(crop.width / TILE_SIZE));
      const tilesH = Math.max(1, Math.ceil(crop.height / TILE_SIZE));
      return { id: entity.id, crop, tilesW, tilesH };
    })
    .sort((a, b) => a.id - b.id);

  // Shelf packing in appended rows.
  let col = 0;
  let row = baseRows;
  let shelfH = 0;
  const placed: Array<{ id: number; crop: PNG; tilesW: number; tilesH: number; col: number; row: number }> = [];
  for (const item of crops) {
    if (col + item.tilesW > ATLAS_COLUMNS) {
      row += shelfH;
      col = 0;
      shelfH = 0;
    }
    placed.push({ ...item, col, row });
    col += item.tilesW;
    shelfH = Math.max(shelfH, item.tilesH);
  }
  const atlasRows = row + shelfH;
  const atlasPxH = atlasRows * TILE_SIZE;

  const out = new PNG({ width: atlasPxW, height: atlasPxH });
  out.data.fill(0);
  // Copy original atlas to top.
  out.data.set(base.data.subarray(0, base.width * base.height * 4), 0);

  const blit = (src: PNG, dx0: number, dy0: number) => {
    const w = Math.max(0, Math.min(src.width, out.width - dx0));
    const h = Math.max(0, Math.min(src.height, out.height - dy0));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const si = (y * src.width + x) * 4;
        const di = ((dy0 + y) * out.width + (dx0 + x)) * 4;
        out.data[di] = src.data[si];
        out.data[di + 1] = src.data[si + 1];
        out.data[di + 2] = src.data[si + 2];
        out.data[di + 3] = src.data[si + 3];
      }
    }
  };

  const renderByEntityId = new Map<number, EntityRenderDef>();
  for (const item of placed) {
    const dx = item.col * TILE_SIZE;
    const dy = item.row * TILE_SIZE;
    blit(item.crop, dx, dy);

    const occupancy: number[][] = [];
    for (let ty = 0; ty < item.tilesH; ty++) {
      const rowOcc: number[] = [];
      for (let tx = 0; tx < item.tilesW; tx++) {
        let visible = 0;
        const x0 = tx * TILE_SIZE;
        const y0 = ty * TILE_SIZE;
        for (let yy = 0; yy < TILE_SIZE; yy++) {
          for (let xx = 0; xx < TILE_SIZE; xx++) {
            const cx = x0 + xx;
            const cy = y0 + yy;
            if (cx >= item.crop.width || cy >= item.crop.height) continue;
            const ai = (cy * item.crop.width + cx) * 4 + 3;
            if (item.crop.data[ai] > 12) visible += 1;
          }
        }
        rowOcc.push(visible / (TILE_SIZE * TILE_SIZE));
      }
      occupancy.push(rowOcc);
    }

    renderByEntityId.set(item.id, {
      startTileId: item.row * ATLAS_COLUMNS + item.col,
      tilesW: item.tilesW,
      tilesH: item.tilesH,
      occupancy,
    });
  }

  fs.writeFileSync(entityBankAtlasPath, Uint8Array.from(PNG.sync.write(out)));
  return {
    atlasPath: entityBankAtlasPath,
    atlasPxW,
    atlasPxH,
    renderByEntityId,
  };
}

const atlasBuild = buildEntityBankAtlas();
const renderByEntityId = atlasBuild.renderByEntityId;
const atlasPng = PNG.sync.read(fs.readFileSync(atlasBuild.atlasPath));

fs.writeFileSync(
  entityBankIndexPath,
  JSON.stringify(
    {
      atlasPath: path.relative(appRoot, atlasBuild.atlasPath),
      atlasPxW: atlasBuild.atlasPxW,
      atlasPxH: atlasBuild.atlasPxH,
      tileSize: TILE_SIZE,
      columns: ATLAS_COLUMNS,
      entries: [...renderByEntityId.entries()].map(([entityId, v]) => ({
        entityId,
        startTileId: v.startTileId,
        tilesW: v.tilesW,
        tilesH: v.tilesH,
      })),
    },
    null,
    2,
  ) + '\n',
);

const semanticByEntityId = new Map<number, SemanticRow>();
for (const row of semanticRows) {
  const m = /entity_(\d+)\.png$/i.exec(String(row.id || '').trim());
  if (!m) continue;
  semanticByEntityId.set(Number(m[1]), row);
}

const alphaCache = new Map<number, number>();
function alphaCoverage(tileId: number): number {
  const cached = alphaCache.get(tileId);
  if (cached !== undefined) return cached;
  if (!Number.isFinite(tileId) || tileId < 0) return 0;
  const col = tileId % ATLAS_COLUMNS;
  const row = Math.floor(tileId / ATLAS_COLUMNS);
  const x0 = col * TILE_SIZE;
  const y0 = row * TILE_SIZE;
  if (
    x0 < 0 ||
    y0 < 0 ||
    x0 + TILE_SIZE > atlasPng.width ||
    y0 + TILE_SIZE > atlasPng.height
  ) {
    return 0;
  }
  let visible = 0;
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const idx = ((y0 + y) * atlasPng.width + (x0 + x)) * 4 + 3;
      if (atlasPng.data[idx] > 10) visible += 1;
    }
  }
  const ratio = visible / (TILE_SIZE * TILE_SIZE);
  alphaCache.set(tileId, ratio);
  return ratio;
}

function mappedTile(semantic: string, fallback: number): number {
  const tileId = mappingJson.entries?.[semantic]?.tileId;
  return Number.isFinite(tileId) ? Number(tileId) : fallback;
}

function getEntity(entityId: number): EntityRow {
  const entity = entitiesJson.entities.find((e) => e.id === entityId);
  if (!entity) throw new Error(`Entity not found: ${entityId}`);
  return entity;
}

function representativeTile(entityId: number): number {
  const entity = getEntity(entityId);
  const srcX1 = Math.floor(entity.bbox.x / TILE_SIZE);
  const srcY1 = Math.floor(entity.bbox.y / TILE_SIZE);
  const srcX2 = Math.floor((entity.bbox.x + entity.bbox.w - 1) / TILE_SIZE);
  const srcY2 = Math.floor((entity.bbox.y + entity.bbox.h - 1) / TILE_SIZE);
  const cx = (srcX1 + srcX2) / 2;
  const cy = (srcY1 + srcY2) / 2;

  let bestTile = srcY1 * ATLAS_COLUMNS + srcX1;
  let bestScore = -Infinity;
  for (let y = srcY1; y <= srcY2; y++) {
    for (let x = srcX1; x <= srcX2; x++) {
      const tileId = y * ATLAS_COLUMNS + x;
      const alpha = alphaCoverage(tileId);
      if (alpha < 0.08) continue;
      const d = Math.abs(x - cx) + Math.abs(y - cy);
      const score = alpha * 10 - d * 0.1;
      if (score > bestScore) {
        bestScore = score;
        bestTile = tileId;
      }
    }
  }
  return bestTile;
}

function findEntityIdByRules(
  name: string,
  rules: Array<{
    category?: string;
    labelIncludes?: string[];
    labelExcludes?: string[];
    tagIncludes?: string[];
    idMin?: number;
    idMax?: number;
  }>,
): number {
  const ids = [...semanticByEntityId.keys()].sort((a, b) => a - b);

  for (const rule of rules) {
    const hit = ids.find((id) => {
      const sem = semanticByEntityId.get(id);
      if (!sem) return false;
      if (rule.category && sem.category !== rule.category) return false;
      if (rule.idMin !== undefined && id < rule.idMin) return false;
      if (rule.idMax !== undefined && id > rule.idMax) return false;

      const label = String(sem.label_zh || '');
      const tags = (sem.tags || []).map((t) => String(t).toLowerCase());

      if (rule.labelIncludes && !rule.labelIncludes.every((s) => label.includes(s))) return false;
      if (rule.labelExcludes && rule.labelExcludes.some((s) => label.includes(s))) return false;
      if (rule.tagIncludes && !rule.tagIncludes.every((s) => tags.includes(s.toLowerCase()))) {
        return false;
      }
      return true;
    });
    if (hit !== undefined) return hit;
  }

  throw new Error(`Unable to resolve semantic entity for: ${name}`);
}

const state = new MapState({
  tilesetPath: '/ai-town/assets/binance_town/atlas_all_clean_entitybank.png',
  tileDim: 32,
  mapWidth: MAP_W,
  mapHeight: MAP_H,
  tilesetPxW: atlasBuild.atlasPxW,
  tilesetPxH: atlasBuild.atlasPxH,
});

const fill = (
  layer: 'bg0' | 'bg1' | 'obj0' | 'obj1',
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  tileId: number,
) => state.fillRect({ x1, y1, x2, y2 }, layer, tileId);

const clearObj = (x1: number, y1: number, x2: number, y2: number) =>
  fill('obj0', x1, y1, x2, y2, EMPTY_TILE);

function stampEntity(
  entityId: number,
  anchorX: number,
  anchorY: number,
  opts?: { layer?: 'obj0' | 'obj1'; anchor?: 'bottom_center' | 'top_left'; alphaThreshold?: number },
): void {
  const render = renderByEntityId.get(entityId);
  if (!render) {
    throw new Error(`Missing entity render definition: ${entityId}`);
  }
  const layer = opts?.layer ?? 'obj0';
  const anchor = opts?.anchor ?? 'bottom_center';
  const alphaThreshold = opts?.alphaThreshold ?? 0.07;
  const tilesW = render.tilesW;
  const tilesH = render.tilesH;

  let dstX1 = anchorX;
  let dstY1 = anchorY;
  if (anchor === 'bottom_center') {
    dstX1 = anchorX - Math.floor(tilesW / 2);
    dstY1 = anchorY - (tilesH - 1);
  }

  for (let ty = 0; ty < tilesH; ty++) {
    for (let tx = 0; tx < tilesW; tx++) {
      const coverage = render.occupancy[ty]?.[tx] ?? 0;
      if (coverage < alphaThreshold) continue;
      const tileId = render.startTileId + ty * ATLAS_COLUMNS + tx;
      const dx = dstX1 + tx;
      const dy = dstY1 + ty;
      if (dx < 0 || dy < 0 || dx >= MAP_W || dy >= MAP_H) continue;
      state.placeTile(dx, dy, layer, tileId);
    }
  }
}

// Manual curated entities (fixed IDs first, semantic only as reference).
const ENT = {
  bull: 314,
  obelisk: 11,
  kiosk: 59,
  bench: 262,
  palmOutdoor: 330,
  palmIndoor: 330,
  screenLarge: 212,
  screenSmall: 288,
  tradingDesk: 370,
  serverRack: 283,
  sofaBlack: 311,
  armchair: 331,
  tableRound: 319,
};

const TILE = {
  sand: mappedTile('sand', representativeTile(1)),
  water: mappedTile('water', representativeTile(79)),
  roadV: mappedTile('road_v', representativeTile(7)),
  roadH: mappedTile('road_h', representativeTile(43)),
  roadX: mappedTile('road_x', representativeTile(42)),
  techFloor: mappedTile('tech_floor', representativeTile(110)),
  // Avoid helipad/H contamination from old mapping tile #8.
  techWall: representativeTile(113),
};

// Ground layers (large map).
fill('bg0', 0, 0, MAP_W - 1, MAP_H - 1, TILE.sand);
fill('bg0', 44, 0, MAP_W - 1, MAP_H - 1, TILE.techFloor);
fill('bg0', 36, 0, 43, MAP_H - 1, TILE.water);

// Roads.
fill('bg1', 0, 33, MAP_W - 1, 35, TILE.roadH);
fill('bg1', 16, 0, 17, MAP_H - 1, TILE.roadV);
fill('bg1', 64, 0, 65, MAP_H - 1, TILE.roadV);
fill('bg1', 16, 33, 17, 35, TILE.roadX);
fill('bg1', 64, 33, 65, 35, TILE.roadX);
fill('bg1', 2, 17, 34, 18, TILE.roadH);
fill('bg1', 2, 52, 34, 53, TILE.roadH);
fill('bg1', 48, 15, 92, 16, TILE.roadH);
fill('bg1', 48, 52, 92, 53, TILE.roadH);

// Tech zone walls.
fill('obj0', 50, 10, 92, 10, TILE.techWall);
fill('obj0', 50, 59, 92, 59, TILE.techWall);
fill('obj0', 50, 10, 50, 59, TILE.techWall);
fill('obj0', 92, 10, 92, 59, TILE.techWall);
fill('obj0', 57, 22, 85, 22, TILE.techWall);
fill('obj0', 57, 44, 85, 44, TILE.techWall);

// Clear major travel corridors before placing curated entities.
clearObj(0, 33, MAP_W - 1, 35);
clearObj(16, 0, 17, MAP_H - 1);
clearObj(64, 0, 65, MAP_H - 1);
clearObj(2, 17, 34, 18);
clearObj(2, 52, 34, 53);
clearObj(48, 15, 92, 16);
clearObj(48, 52, 92, 53);
clearObj(36, 33, 43, 35);

// Landmarks.
stampEntity(ENT.bull, 9, 30);
stampEntity(ENT.obelisk, 71, 36);

// Left beach district.
for (const [x, y] of [
  [6, 26],
  [24, 26],
  [6, 42],
  [24, 42],
] as const) stampEntity(ENT.kiosk, x, y);
for (const [x, y] of [
  [5, 14],
  [12, 14],
  [20, 14],
  [28, 14],
  [5, 58],
  [12, 58],
  [20, 58],
  [28, 58],
] as const) stampEntity(ENT.bench, x, y);
for (const [x, y] of [
  [3, 10],
  [10, 10],
  [18, 10],
  [30, 10],
  [4, 35],
  [30, 35],
  [3, 67],
  [12, 67],
  [21, 67],
  [31, 67],
] as const) stampEntity(ENT.palmOutdoor, x, y);
for (const [x, y] of [
  [11, 26],
  [19, 26],
  [11, 46],
  [19, 46],
] as const) stampEntity(ENT.kiosk, x, y);

// Trading hall.
for (const [x, y] of [
  [62, 33],
  [74, 33],
  [86, 33],
  [62, 42],
  [74, 42],
  [86, 42],
] as const) stampEntity(ENT.tradingDesk, x, y);
for (const [x, y] of [
  [59, 16],
  [64, 16],
  [69, 16],
  [74, 16],
  [79, 16],
  [84, 16],
  [59, 54],
  [64, 54],
  [69, 54],
  [74, 54],
  [79, 54],
  [84, 54],
] as const) stampEntity(ENT.serverRack, x, y);

// VIP lounge.
for (const [x, y] of [
  [75, 38],
  [86, 38],
] as const) stampEntity(ENT.sofaBlack, x, y);
for (const [x, y] of [
  [78, 41],
  [89, 41],
] as const) stampEntity(ENT.armchair, x, y);
stampEntity(ENT.tableRound, 82, 40);

// Screens and decor.
for (const [x, y] of [
  [64, 28],
  [76, 28],
  [88, 28],
] as const) stampEntity(ENT.screenLarge, x, y);
for (const [x, y] of [
  [56, 28],
  [56, 45],
  [91, 28],
  [91, 45],
] as const) stampEntity(ENT.screenSmall, x, y);
for (const [x, y] of [
  [53, 30],
  [53, 46],
  [92, 30],
  [92, 46],
] as const) stampEntity(ENT.palmIndoor, x, y);
for (const [x, y] of [
  [58, 34],
  [90, 34],
] as const) stampEntity(ENT.kiosk, x, y);

const js = state.exportToJS('/ai-town/assets/binance_town/atlas_all_clean_entitybank.png');
fs.writeFileSync(outMapPath, js, 'utf8');

const stats = state.getStats() as Record<string, number>;
const semanticLog = Object.entries(ENT)
  .map(([k, id]) => {
    const sem = semanticByEntityId.get(id);
    return `${k}=entity_${String(id).padStart(4, '0')}(${sem?.label_zh || 'n/a'})`;
  })
  .join(', ');

console.log(`Generated map: ${path.relative(root, outMapPath)}`);
console.log(`Curated entities: ${semanticLog}`);
console.log(
  `Stats: bg=${stats.bgTileCount ?? 0}, obj=${stats.objTileCount ?? 0}, size=${MAP_W}x${MAP_H}`,
);
