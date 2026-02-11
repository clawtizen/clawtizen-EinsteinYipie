import type { SerializedWorldMap } from './worldMap';
import { PORTALS, type PortalLink } from '../../data/portals';

export const TILE_DIM_PX = 32;
export const TILE_ID_FORMULA = 'col + row * cols';
export const COLLISION_SOURCE = 'objectTiles';

export type Portal = PortalLink;
export const SCENES: Array<{ id: string }> = [{ id: 'town' }, { id: 'exchange' }];

export function tilesetColumns(tileSetDimX: number, tileDim: number): number {
  return Math.floor(tileSetDimX / tileDim);
}

export function tilesetRows(tileSetDimY: number, tileDim: number): number {
  return Math.floor(tileSetDimY / tileDim);
}

export function tileIdFromCoords(col: number, row: number, cols: number): number {
  return col + row * cols;
}

export function tileCoordsFromId(tileId: number, cols: number): { col: number; row: number } {
  return { col: tileId % cols, row: Math.floor(tileId / cols) };
}

export function assertMapContracts(map: SerializedWorldMap): void {
  const errors: string[] = [];
  if (map.tileDim !== TILE_DIM_PX) {
    errors.push(`tileDim must be ${TILE_DIM_PX}px (got ${map.tileDim})`);
  }

  if (map.tileSetDimX <= 0 || map.tileSetDimY <= 0) {
    errors.push('tileSetDimX/tileSetDimY must be positive');
  }

  const cols = tilesetColumns(map.tileSetDimX, map.tileDim);
  const rows = tilesetRows(map.tileSetDimY, map.tileDim);
  if (cols * map.tileDim !== map.tileSetDimX || rows * map.tileDim !== map.tileSetDimY) {
    errors.push(
      `tileset dims must be divisible by tileDim (${map.tileDim}). ` +
        `Got ${map.tileSetDimX}x${map.tileSetDimY}`,
    );
  }

  const maxTileId = cols * rows - 1;
  if (map.bgTiles.length === 0) {
    errors.push('bgTiles must contain at least one layer');
  }

  const validateLayer = (layer: number[][], label: string) => {
    if (layer.length !== map.width) {
      errors.push(`${label} width mismatch: ${layer.length} != ${map.width}`);
      return;
    }
    for (let x = 0; x < layer.length; x++) {
      const column = layer[x];
      if (!column || column.length !== map.height) {
        errors.push(`${label} height mismatch at x=${x}: ${column?.length} != ${map.height}`);
        return;
      }
      for (let y = 0; y < column.length; y++) {
        const tileId = column[y];
        if (tileId === -1) continue;
        if (tileId < 0 || tileId > maxTileId) {
          errors.push(`${label} tileId out of range at ${x},${y}: ${tileId}`);
          return;
        }
      }
    }
  };

  map.bgTiles.forEach((layer, idx) => validateLayer(layer, `bgTiles[${idx}]`));
  map.objectTiles.forEach((layer, idx) => validateLayer(layer, `objectTiles[${idx}]`));

  for (const sprite of map.animatedSprites) {
    if (sprite.x < 0 || sprite.y < 0) {
      errors.push(`animatedSprites out of bounds: ${JSON.stringify(sprite)}`);
      break;
    }
    if (sprite.x + sprite.w > map.width * map.tileDim) {
      errors.push(`animatedSprites width overflow: ${JSON.stringify(sprite)}`);
      break;
    }
    if (sprite.y + sprite.h > map.height * map.tileDim) {
      errors.push(`animatedSprites height overflow: ${JSON.stringify(sprite)}`);
      break;
    }
  }

  const sceneIds = new Set(SCENES.map((scene) => scene.id));
  if (sceneIds.size !== SCENES.length) {
    errors.push('scene ids must be unique');
  }
  const isBlocked = (x: number, y: number) =>
    map.objectTiles.some((layer) => layer[x]?.[y] !== undefined && layer[x][y] !== -1);
  for (const portal of PORTALS) {
    if (portal.from.sceneId && !sceneIds.has(portal.from.sceneId)) {
      errors.push(`portal.from.sceneId not defined: ${portal.from.sceneId}`);
      break;
    }
    if (portal.to.sceneId && !sceneIds.has(portal.to.sceneId)) {
      errors.push(`portal.to.sceneId not defined: ${portal.to.sceneId}`);
      break;
    }
    if (
      portal.from.x < 0 ||
      portal.from.y < 0 ||
      portal.from.x >= map.width ||
      portal.from.y >= map.height
    ) {
      errors.push(`portal.from out of bounds: ${JSON.stringify(portal.from)}`);
      break;
    }
    if (
      portal.to.x < 0 ||
      portal.to.y < 0 ||
      portal.to.x >= map.width ||
      portal.to.y >= map.height
    ) {
      errors.push(`portal.to out of bounds: ${JSON.stringify(portal.to)}`);
      break;
    }
    if (isBlocked(portal.from.x, portal.from.y)) {
      errors.push(`portal.from is blocked by objectTiles: ${JSON.stringify(portal.from)}`);
      break;
    }
    if (isBlocked(portal.to.x, portal.to.y)) {
      errors.push(`portal.to is blocked by objectTiles: ${JSON.stringify(portal.to)}`);
      break;
    }
  }

  if (errors.length) {
    throw new Error(`Map contract validation failed: ${errors.join('; ')}`);
  }
}
