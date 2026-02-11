import * as activeMap from './activeMap';
import mappingSource from '../src/mcp-data/mappings/binance_town_v1.json';

export type PoiKind = 'exchange' | 'market' | 'cafe' | 'hall' | 'portal' | 'landmark' | 'lounge';

export type RectArea = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export type PoiService = 'work' | 'buy' | 'sell' | 'trade' | 'talk' | 'leisure';

export type PoiBinding = {
  poiId: string;
  label: string;
  semantic: string;
  tileId: number;
  kind: PoiKind;
  sceneId: string;
  venueId?: 'exchange' | 'market' | 'cafe';
  area: RectArea;
  services: PoiService[];
};

type MappingEntry = {
  semantic: string;
  tileId: number;
  category?: string;
  note?: string;
  walkable?: boolean;
};

type SemanticRule = {
  label: string;
  kind: PoiKind;
  sceneId: string;
  venueId?: 'exchange' | 'market' | 'cafe';
  services: PoiService[];
};

const mapping = mappingSource as { entries?: Record<string, MappingEntry> };
const mappingEntries = mapping.entries || {};

// 语义规则只描述“可能性”，不做硬编码行为树。
const SEMANTIC_RULES: Record<string, SemanticRule> = {
  obelisk: {
    label: '币安方尖碑',
    kind: 'landmark',
    sceneId: 'town',
    services: ['talk', 'leisure']
  },
  bull: {
    label: '金牛雕像',
    kind: 'landmark',
    sceneId: 'town',
    services: ['talk', 'leisure']
  },
  kiosk: {
    label: '交易终端',
    kind: 'exchange',
    sceneId: 'town',
    venueId: 'exchange',
    services: ['work', 'buy', 'sell', 'trade', 'talk']
  },
  desk_trading: {
    label: '交易工位',
    kind: 'exchange',
    sceneId: 'town',
    venueId: 'exchange',
    services: ['work', 'trade', 'talk']
  },
  server_rack: {
    label: '服务器区',
    kind: 'exchange',
    sceneId: 'town',
    venueId: 'exchange',
    services: ['work', 'talk']
  },
  sofa_black: {
    label: 'VIP 沙发区',
    kind: 'lounge',
    sceneId: 'town',
    services: ['talk', 'leisure']
  },
  armchair: {
    label: '休息位',
    kind: 'lounge',
    sceneId: 'town',
    services: ['talk', 'leisure']
  },
  table_round: {
    label: '圆桌会谈区',
    kind: 'lounge',
    sceneId: 'town',
    services: ['talk', 'leisure']
  }
};

function collectTileSpots(tileId: number): Array<{ x: number; y: number }> {
  const spots: Array<{ x: number; y: number }> = [];
  const seen = new Set<string>();
  const stacks = [...activeMap.objmap, ...activeMap.bgtiles];
  for (const layer of stacks) {
    for (let x = 0; x < activeMap.mapwidth; x++) {
      const col = layer[x];
      if (!col) continue;
      for (let y = 0; y < activeMap.mapheight; y++) {
        if (col[y] !== tileId) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        spots.push({ x, y });
      }
    }
  }
  return spots;
}

function buildAutoPoiBindings(): PoiBinding[] {
  const result: PoiBinding[] = [];
  for (const [semantic, rule] of Object.entries(SEMANTIC_RULES)) {
    const entry = mappingEntries[semantic];
    if (!entry || !Number.isFinite(entry.tileId)) continue;
    const tileId = entry.tileId;
    const spots = collectTileSpots(tileId);
    // 同语义物件很多时截断，避免提示过载。
    for (const spot of spots.slice(0, 24)) {
      result.push({
        poiId: `${semantic}-${spot.x}-${spot.y}`,
        label: rule.label,
        semantic,
        tileId,
        kind: rule.kind,
        sceneId: rule.sceneId,
        venueId: rule.venueId,
        services: rule.services,
        area: {
          minX: spot.x,
          minY: spot.y,
          maxX: spot.x,
          maxY: spot.y
        }
      });
    }
  }
  return result;
}

export const POI_BINDINGS: PoiBinding[] = buildAutoPoiBindings();

export function findPoiAt(position: { x: number; y: number }): PoiBinding | null {
  const x = Math.floor(position.x);
  const y = Math.floor(position.y);
  for (const poi of POI_BINDINGS) {
    if (x >= poi.area.minX && x <= poi.area.maxX && y >= poi.area.minY && y <= poi.area.maxY) {
      return poi;
    }
  }
  return null;
}

export function buildNearbyGoalHint(
  position: { x: number; y: number },
  limit = 5
): string | undefined {
  const x = Math.floor(position.x);
  const y = Math.floor(position.y);
  if (!POI_BINDINGS.length) return undefined;
  const ranked = [...POI_BINDINGS]
    .map((poi) => {
      const px = poi.area.minX;
      const py = poi.area.minY;
      const d = Math.abs(px - x) + Math.abs(py - y);
      return { poi, d, px, py };
    })
    .sort((a, b) => a.d - b.d);

  const dedup = new Set<string>();
  const lines: string[] = [];
  for (const item of ranked) {
    const key = `${item.poi.semantic}@${item.px},${item.py}`;
    if (dedup.has(key)) continue;
    dedup.add(key);
    lines.push(
      `${item.poi.label}(${item.poi.semantic})@(${item.px},${item.py}) 可做:${item.poi.services.join('/')}`
    );
    if (lines.length >= limit) break;
  }
  if (!lines.length) return undefined;
  return `可前往语义目标: ${lines.join('；')}。这些是可选机会点，请结合当前状态自主规划，不是强制任务。`;
}
