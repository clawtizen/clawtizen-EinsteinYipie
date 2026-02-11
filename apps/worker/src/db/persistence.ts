import type { WorldEvent, WorldState } from "@clawtizen/shared";

export interface WorldPersistence {
  init(): Promise<void>;
  loadWorld(): Promise<WorldState | null>;
  saveWorld(state: WorldState): Promise<void>;
  appendEvent(event: WorldEvent): Promise<void>;
  loadRecentEvents(limit: number): Promise<WorldEvent[]>;
}
