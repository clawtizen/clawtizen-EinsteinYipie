import * as base from "./ai_town_gentle.js";

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const cropLayer = (layer, x0, y0, w, h) => {
  if (!layer || !layer.length) return [];
  const rows = [];
  for (let y = 0; y < h; y += 1) {
    const row = layer[y0 + y]?.slice(x0, x0 + w) ?? [];
    rows.push(row);
  }
  return rows;
};

const baseWidth = base.bgtiles?.[0]?.[0]?.length ?? 0;
const baseHeight = base.bgtiles?.[0]?.length ?? 0;
const width = Math.min(28, baseWidth);
const height = Math.min(18, baseHeight);
const cx = Math.floor(baseWidth / 2) - 12;
const cy = Math.floor(baseHeight / 2) - 8;
const x0 = clamp(cx, 0, Math.max(0, baseWidth - width));
const y0 = clamp(cy, 0, Math.max(0, baseHeight - height));

export const tilesetpath = base.tilesetpath;
export const tiledim = base.tiledim;
export const screenxtiles = width;
export const screenytiles = height;
export const tilesetpxw = base.tilesetpxw;
export const tilesetpxh = base.tilesetpxh;

export const bgtiles = [
  cropLayer(base.bgtiles?.[0], x0, y0, width, height),
  cropLayer(base.bgtiles?.[1], x0, y0, width, height)
];

export const objmap = [cropLayer(base.objmap?.[0], x0, y0, width, height)];
