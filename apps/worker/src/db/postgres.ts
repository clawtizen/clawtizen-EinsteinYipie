import { Pool } from "pg";
import type { WorldEvent, WorldState } from "@clawtizen/shared";
import type { WorldPersistence } from "./persistence.js";

export class PostgresPersistence implements WorldPersistence {
  private pool: Pool;

  constructor(private readonly url: string) {
    this.pool = new Pool({ connectionString: url });
  }

  async init(): Promise<void> {
    await this.pool.query(`
      create table if not exists world_state (
        id int primary key,
        payload jsonb not null,
        updated_at timestamptz not null default now()
      );
    `);

    await this.pool.query(`
      create table if not exists world_events (
        id bigint primary key,
        type text not null,
        ts bigint not null,
        payload jsonb not null
      );
    `);

    await this.pool.query(`
      create table if not exists bots (
        id text primary key,
        secret text not null,
        name text not null,
        avatar_url text,
        capabilities jsonb not null,
        created_at bigint not null,
        last_seen bigint not null
      );
    `);
  }

  async loadWorld(): Promise<WorldState | null> {
    const result = await this.pool.query("select payload from world_state where id = 1");
    if (result.rowCount === 0) return null;
    return result.rows[0].payload as WorldState;
  }

  async saveWorld(state: WorldState): Promise<void> {
    await this.pool.query(
      "insert into world_state (id, payload, updated_at) values (1, $1, now()) on conflict (id) do update set payload = excluded.payload, updated_at = now()",
      [state]
    );
  }

  async appendEvent(event: WorldEvent): Promise<void> {
    await this.pool.query(
      "insert into world_events (id, type, ts, payload) values ($1, $2, $3, $4) on conflict (id) do nothing",
      [event.id, event.type, event.ts, event]
    );
  }

  async loadRecentEvents(limit: number): Promise<WorldEvent[]> {
    const result = await this.pool.query(
      "select payload from world_events order by id desc limit $1",
      [limit]
    );
    return result.rows.map((row) => row.payload as WorldEvent).reverse();
  }

  getPool(): Pool {
    return this.pool;
  }
}
