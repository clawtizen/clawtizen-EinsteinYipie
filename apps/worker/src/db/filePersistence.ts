import fs from "node:fs/promises";
import path from "node:path";
import type { WorldEvent, WorldState } from "@clawtizen/shared";
import type { WorldPersistence } from "./persistence.js";

export class FilePersistence implements WorldPersistence {
  private readonly worldPath: string;
  private readonly eventsPath: string;

  constructor(private readonly dataDir: string) {
    this.worldPath = path.join(dataDir, "world.json");
    this.eventsPath = path.join(dataDir, "events.log");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
  }

  async loadWorld(): Promise<WorldState | null> {
    try {
      const raw = await fs.readFile(this.worldPath, "utf8");
      return JSON.parse(raw) as WorldState;
    } catch (err) {
      return null;
    }
  }

  async saveWorld(state: WorldState): Promise<void> {
    // Use a unique temp file to avoid concurrent save collisions.
    const tmp = path.join(this.dataDir, `world.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.json`);
    await fs.writeFile(tmp, JSON.stringify(state, null, 2), "utf8");
    await fs.rename(tmp, this.worldPath);
  }

  async appendEvent(event: WorldEvent): Promise<void> {
    await fs.appendFile(this.eventsPath, `${JSON.stringify(event)}\n`, "utf8");
  }

  async loadRecentEvents(limit: number): Promise<WorldEvent[]> {
    try {
      const raw = await fs.readFile(this.eventsPath, "utf8");
      const lines = raw.trim().split("\n").filter(Boolean);
      const slice = lines.slice(-limit);
      return slice.map((line) => JSON.parse(line) as WorldEvent);
    } catch (err) {
      return [];
    }
  }
}
