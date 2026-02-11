import * as modern from '../modern';

// atlas_all layout:
//  - exterior: tileId 0..4095
//  - modern:   tileId 4096..8191
//  - interior: tileId 8192..12287
// Current map data was authored against modern.png (0-based),
// so remap non-empty tiles into the middle segment.
const MODERN_ATLAS_OFFSET = 4096;

function remapLayer(layer: number[][]): number[][] {
  return layer.map((col) => col.map((tileId) => (tileId >= 0 ? tileId + MODERN_ATLAS_OFFSET : tileId)));
}

function remapStack(layers: number[][][]): number[][][] {
  return layers.map(remapLayer);
}

export const tilesetpath = '/ai-town/assets/binance_town/atlas_all.png';
export const tiledim = modern.tiledim;
export const screenxtiles = modern.screenxtiles;
export const screenytiles = modern.screenytiles;
export const tilesetpxw = 2048;
export const tilesetpxh = 6144;
export const bgtiles = remapStack(modern.bgtiles);
export const objmap = remapStack(modern.objmap);
export const animatedsprites = modern.animatedsprites;
export const mapwidth = modern.mapwidth;
export const mapheight = modern.mapheight;
