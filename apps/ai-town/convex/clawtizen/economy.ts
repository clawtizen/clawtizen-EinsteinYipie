export interface Venue {
  id: string;
  name: string;
  sceneId: string;
  kind: 'cafe' | 'market' | 'exchange' | 'hall';
  menu: Record<string, number>;
}

export interface EconomySettings {
  currency: string;
  faucet: number;
  wagePerCycle: number;
  workReward: number;
  lowBalanceThreshold: number;
  venues: Venue[];
  resourcePrices: Record<'berries' | 'wood' | 'stone' | 'fish', number>;
}

const num = (value: string | undefined, fallback: number) => {
  const text = (value ?? '').trim();
  if (!text) return fallback;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const economySettings: EconomySettings = {
  currency: process.env.ECONOMY_CURRENCY || 'CTZ',
  faucet: num(process.env.ECONOMY_FAUCET, 120),
  wagePerCycle: num(process.env.ECONOMY_WAGE, 12),
  workReward: num(process.env.ECONOMY_WORK_REWARD, 6),
  lowBalanceThreshold: 25,
  venues: [
    {
      id: 'cafe',
      name: '潮声咖啡馆',
      sceneId: 'town',
      kind: 'cafe',
      menu: {
        latte: 15,
        americano: 12,
        bun: 8,
        stew: 22,
      },
    },
    {
      id: 'exchange',
      name: '交易所大厅',
      sceneId: 'town',
      kind: 'exchange',
      menu: {
        'market-pass': 18,
        'data-brief': 28,
      },
    },
    {
      id: 'market',
      name: '集市柜台',
      sceneId: 'town',
      kind: 'market',
      menu: {
        berries: 6,
        fish: 12,
        wood: 10,
        stone: 10,
      },
    },
  ],
  resourcePrices: {
    berries: 5,
    fish: 10,
    wood: 8,
    stone: 8,
  },
};

const itemEffects: Record<string, { hunger: number; energy: number; mood: number }> = {
  latte: { hunger: -8, energy: 10, mood: 5 },
  americano: { hunger: -6, energy: 8, mood: 4 },
  bun: { hunger: -16, energy: 4, mood: 2 },
  stew: { hunger: -26, energy: 6, mood: 4 },
};

export const getVenueById = (id: string): Venue | undefined =>
  economySettings.venues.find((venue) => venue.id === id);

export const applyItemEffects = (
  stats: { hunger: number; energy: number; mood: number },
  item: string,
): void => {
  const effect = itemEffects[item];
  if (!effect) return;
  stats.hunger = Math.max(0, Math.min(100, stats.hunger + effect.hunger));
  stats.energy = Math.max(0, Math.min(100, stats.energy + effect.energy));
  stats.mood = Math.max(0, Math.min(100, stats.mood + effect.mood));
};
