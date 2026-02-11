export type Rng = () => number;

export const createRng = (seed: number): Rng => {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
};

export const pick = <T>(rng: Rng, items: T[]): T => {
  if (items.length === 0) {
    throw new Error("pick called with empty array");
  }
  const idx = Math.floor(rng() * items.length);
  return items[Math.max(0, Math.min(items.length - 1, idx))];
};

export const jitter = (rng: Rng, base: number, spread: number) => {
  return base + (rng() - 0.5) * spread;
};
