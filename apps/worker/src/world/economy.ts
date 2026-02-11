import type { Agent, AgentAction, ResourceType } from "@clawtizen/shared";
import { config } from "../config.js";

export interface Venue {
  id: string;
  name: string;
  sceneId: string;
  kind: "cafe" | "market" | "exchange" | "hall";
  menu: Record<string, number>;
}

export interface EconomySettings {
  currency: string;
  faucet: number;
  wagePerCycle: number;
  workReward: number;
  lowBalanceThreshold: number;
  venues: Venue[];
  resourcePrices: Record<ResourceType, number>;
}

export const economySettings: EconomySettings = {
  currency: config.economyCurrency,
  faucet: config.economyFaucet,
  wagePerCycle: config.economyWage,
  workReward: config.economyWorkReward,
  lowBalanceThreshold: 25,
  venues: [
    {
      id: "cafe",
      name: "潮声咖啡馆",
      sceneId: "cafe",
      kind: "cafe",
      menu: {
        latte: 15,
        americano: 12,
        bun: 8,
        stew: 22
      }
    },
    {
      id: "exchange",
      name: "交易所大厅",
      sceneId: "exchange",
      kind: "exchange",
      menu: {
        "market-pass": 18,
        "data-brief": 28
      }
    },
    {
      id: "market",
      name: "集市柜台",
      sceneId: "town",
      kind: "market",
      menu: {
        berries: 6,
        fish: 12,
        wood: 10,
        stone: 10
      }
    }
  ],
  resourcePrices: {
    berries: 5,
    fish: 10,
    wood: 8,
    stone: 8
  }
};

const itemEffects: Record<string, { hunger: number; energy: number; mood: number }> = {
  latte: { hunger: -8, energy: 10, mood: 5 },
  americano: { hunger: -6, energy: 8, mood: 4 },
  bun: { hunger: -16, energy: 4, mood: 2 },
  stew: { hunger: -26, energy: 6, mood: 4 }
};

export const getVenueById = (id: string): Venue | undefined =>
  economySettings.venues.find((venue) => venue.id === id);

export const applyItemEffects = (agent: Agent, item: string): void => {
  const effect = itemEffects[item];
  if (!effect) return;
  agent.stats.hunger = Math.max(0, Math.min(100, agent.stats.hunger + effect.hunger));
  agent.stats.energy = Math.max(0, Math.min(100, agent.stats.energy + effect.energy));
  agent.stats.mood = Math.max(0, Math.min(100, agent.stats.mood + effect.mood));
};

const pickAffordableItem = (agent: Agent, venue: Venue, rng: () => number): { item: string; price: number } | null => {
  const entries = Object.entries(venue.menu);
  if (!entries.length) return null;
  const affordable = entries.filter(([, price]) => agent.balance >= price);
  if (!affordable.length) return null;
  const choice = affordable[Math.floor(rng() * affordable.length)];
  return { item: choice[0], price: choice[1] };
};

export const decideEconomyAction = (agent: Agent, rng: () => number): AgentAction | null => {
  if (agent.stats.hunger > 68) {
    const cafe = getVenueById("cafe");
    if (cafe) {
      const pick = pickAffordableItem(agent, cafe, rng);
      if (pick) {
        return {
          type: "buy",
          agentId: agent.id,
          venueId: cafe.id,
          item: pick.item,
          quantity: 1,
          ts: Date.now()
        };
      }
    }
  }

  if (agent.balance < economySettings.lowBalanceThreshold && rng() < 0.55) {
    return {
      type: "work",
      agentId: agent.id,
      venueId: "exchange",
      ts: Date.now()
    };
  }

  const sellable = (Object.entries(agent.inventory) as Array<[ResourceType, number]>).filter(
    ([, amount]) => amount > 0
  );
  if (sellable.length && rng() < 0.18) {
    const [resource] = sellable[Math.floor(rng() * sellable.length)];
    return {
      type: "sell",
      agentId: agent.id,
      venueId: "market",
      item: resource,
      quantity: 1,
      ts: Date.now()
    };
  }

  return null;
};
