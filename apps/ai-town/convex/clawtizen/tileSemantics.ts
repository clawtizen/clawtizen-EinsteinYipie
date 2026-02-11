import entitiesSource from '../../public/assets/binance_town/atlas_all_entities_final.json';
import semanticSource from '../../public/assets/binance_town/atlas_all_entities_final_semantic.json';

type BBox = { x: number; y: number; w: number; h: number };
type EntityRow = { id: number; bbox: BBox };
type SemanticRow = {
  id: string;
  label_zh?: string;
  category?: string;
  tags?: string[];
  interactive?: boolean;
  collider?: boolean;
  notes?: string;
};

export type TileContext = {
  currentObjectTileIds: number[];
  currentBgTileIds: number[];
  nearObjectTileIds: number[];
  nearBgTileIds: number[];
};

type SemanticHit = {
  entityId: number;
  score: number;
  semantic: SemanticRow | null;
};

const TILE_SIZE = 32;
const ATLAS_COLUMNS = 64;

const entitiesJson = entitiesSource as { entities?: EntityRow[] };
const semanticJson = semanticSource as SemanticRow[] | { entities?: SemanticRow[] };

const entities: EntityRow[] = Array.isArray(entitiesJson.entities) ? entitiesJson.entities : [];
const semanticRows: SemanticRow[] = Array.isArray(semanticJson)
  ? semanticJson
  : Array.isArray((semanticJson as any).entities)
    ? (semanticJson as any).entities
    : [];

const semanticByEntityId = new Map<number, SemanticRow>();
for (const row of semanticRows) {
  const m = /entity_(\d+)\.png$/i.exec(String(row.id || '').trim());
  if (!m) continue;
  const id = Number(m[1]);
  if (!Number.isFinite(id)) continue;
  semanticByEntityId.set(id, row);
}

const tileToSemantic = new Map<number, SemanticHit>();

const rectOverlap = (a: BBox, b: BBox): number => {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
};

for (const entity of entities) {
  const bb = entity.bbox;
  if (!bb || bb.w <= 0 || bb.h <= 0) continue;
  const colStart = Math.floor(bb.x / TILE_SIZE);
  const colEnd = Math.floor((bb.x + bb.w - 1) / TILE_SIZE);
  const rowStart = Math.floor(bb.y / TILE_SIZE);
  const rowEnd = Math.floor((bb.y + bb.h - 1) / TILE_SIZE);
  const entityArea = Math.max(1, bb.w * bb.h);
  const semantic = semanticByEntityId.get(entity.id) ?? null;

  for (let row = rowStart; row <= rowEnd; row++) {
    for (let col = colStart; col <= colEnd; col++) {
      if (col < 0 || row < 0) continue;
      const tileRect: BBox = {
        x: col * TILE_SIZE,
        y: row * TILE_SIZE,
        w: TILE_SIZE,
        h: TILE_SIZE
      };
      const overlap = rectOverlap(bb, tileRect);
      if (overlap <= 0) continue;
      const tileId = col + row * ATLAS_COLUMNS;
      // Higher overlap wins; secondary tie-break uses smaller entity area.
      const score = overlap * 100000 - entityArea;
      const prev = tileToSemantic.get(tileId);
      if (!prev || score > prev.score) {
        tileToSemantic.set(tileId, { entityId: entity.id, score, semantic });
      }
    }
  }
}

const possibilityByCategory: Record<string, string[]> = {
  statue: ['可触发感叹、纪念、人生思考、约会合影等情境'],
  building_tower: ['可作为“宏伟地标”场景，激发野心、敬畏或目标讨论'],
  building_facade: ['可作为会面与观察人流场景，促进社交或关系推进'],
  building_entrance: ['可作为约见、进入活动前的停留与对话点'],
  kiosk_terminal: ['可作为交易研究、行情讨论、任务接单的场景'],
  screen_large: ['可作为信息广播与群体讨论场景'],
  screen_small: ['可作为个人查看消息、短交流的场景'],
  signage: ['可作为方向确认与叙事提示场景'],
  bench: ['可作为休息、约会聊天、关系升温的场景'],
  lamp_post: ['可作为夜晚散步、停留对话的氛围点'],
  planter: ['可作为放松与轻社交场景'],
  palm_tree: ['可作为观景与闲聊场景'],
  water_feature: ['可作为发呆、放空、反思的场景'],
  bridge_segment: ['可作为过渡与偶遇场景'],
  helipad_tile: ['可作为高价值任务或特殊会面的象征场景'],
  road_straight: ['可作为移动、偶遇与短对话场景'],
  road_corner: ['可作为转折、偶遇与方向选择场景'],
  road_junction: ['可作为人流交汇与社交触发场景'],
  pavement_tile: ['可作为普通活动场景'],
  fence: ['可作为边界感与私密对话场景'],
  stairs: ['可作为上下层切换与阶段转场场景']
};

export function buildTileSemanticHint(tileContext?: TileContext): string | undefined {
  if (!tileContext) return undefined;
  const orderedIds = [
    ...tileContext.currentObjectTileIds,
    ...tileContext.currentBgTileIds,
    ...tileContext.nearObjectTileIds,
    ...tileContext.nearBgTileIds
  ].filter((id) => Number.isFinite(id) && id >= 0);

  if (!orderedIds.length) return undefined;

  const seenEntity = new Set<number>();
  const picked: Array<{ category: string; label: string; interactive: boolean; note?: string }> = [];

  for (const tileId of orderedIds) {
    const hit = tileToSemantic.get(tileId);
    if (!hit || seenEntity.has(hit.entityId) || !hit.semantic) continue;
    seenEntity.add(hit.entityId);
    picked.push({
      category: String(hit.semantic.category || 'unknown_fragment'),
      label: String(hit.semantic.label_zh || `实体${hit.entityId}`),
      interactive: Boolean(hit.semantic.interactive),
      note: hit.semantic.notes
    });
    if (picked.length >= 4) break;
  }

  if (!picked.length) return undefined;

  const categoryHints = new Set<string>();
  for (const p of picked) {
    const hints = possibilityByCategory[p.category];
    if (hints && hints.length) categoryHints.add(hints[0]);
  }

  const entitySummary = picked
    .map((p) => `${p.label}[${p.category}]${p.interactive ? '(可交互)' : ''}`)
    .join('、');
  const possibilitySummary = [...categoryHints].slice(0, 3).join('；');

  if (!possibilitySummary) return `附近语义实体: ${entitySummary}`;
  return `附近语义实体: ${entitySummary}。可能性: ${possibilitySummary}。注意: 这些是情境可能性，不是硬性指令。`;
}

