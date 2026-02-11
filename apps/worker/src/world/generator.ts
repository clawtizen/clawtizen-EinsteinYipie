import type { Chunk, ResourceType, Tile, TileTerrain } from "@clawtizen/shared";
import { createRng } from "../utils/rng.js";

const terrainFromNoise = (n: number): TileTerrain => {
  if (n < 0.12) return "water";
  if (n < 0.22) return "sand";
  if (n < 0.42) return "forest";
  if (n < 0.52) return "rock";
  return "grass";
};

const resourceForTerrain = (terrain: TileTerrain, n: number): { type: ResourceType; amount: number } | undefined => {
  if (terrain === "forest" && n < 0.4) return { type: "wood", amount: 2 + Math.floor(n * 5) };
  if (terrain === "grass" && n < 0.25) return { type: "berries", amount: 1 + Math.floor(n * 4) };
  if (terrain === "rock" && n < 0.3) return { type: "stone", amount: 1 + Math.floor(n * 3) };
  if (terrain === "water" && n < 0.2) return { type: "fish", amount: 1 + Math.floor(n * 2) };
  return undefined;
};

export const generateChunk = (
  seed: number,
  chunkSize: number,
  cx: number,
  cy: number
): Chunk => {
  const derivedSeed = seed ^ (cx * 374761393) ^ (cy * 668265263);
  const rng = createRng(derivedSeed);
  const tiles: Tile[] = [];

  for (let y = 0; y < chunkSize; y += 1) {
    for (let x = 0; x < chunkSize; x += 1) {
      const noise = rng();
      const terrain = terrainFromNoise(noise);
      const resourceNoise = rng();
      const resource = resourceForTerrain(terrain, resourceNoise);
      tiles.push({ terrain, resource });
    }
  }

  return {
    id: `${cx},${cy}`,
    cx,
    cy,
    seed: derivedSeed,
    tiles
  };
};
