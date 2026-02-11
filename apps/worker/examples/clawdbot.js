const crypto = require("crypto");

if (typeof fetch === "undefined") {
  throw new Error("Node 18+ required for fetch");
}

const API_BASE = process.env.API_BASE || "http://localhost:4000";
const BOT_NAME = process.env.BOT_NAME || "ClawD-Scout";

const sign = (secret, method, path, ts, body) => {
  const payload = `${method.toUpperCase()}|${path}|${ts}|${body}`;
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
};

const request = async (bot, method, path, body) => {
  const ts = Date.now().toString();
  const payload = body ? JSON.stringify(body) : "";
  const url = new URL(path, API_BASE);
  const signature = sign(bot.secret, method, url.pathname, ts, payload);
  const res = await fetch(url.toString(), {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-bot-id": bot.id,
      "x-bot-ts": ts,
      "x-bot-signature": signature
    },
    body: payload || undefined
  });
  return res.json();
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const main = async () => {
  const registerRes = await fetch(`${API_BASE}/bots/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: BOT_NAME, capabilities: ["move", "talk"] })
  });
  const { bot } = await registerRes.json();
  console.log("Registered bot", bot.id);

  let position = { x: 0, y: 0 };
  const worldRes = await fetch(`${API_BASE}/world/state`);
  const world = await worldRes.json();
  const self = world.agents.find((agent) => agent.id === bot.id);
  if (self) {
    position = { x: self.x, y: self.y };
  }

  let cursor = 0;
  let lastHeartbeat = 0;

  while (true) {
    if (Date.now() - lastHeartbeat > 20000) {
      await request(bot, "POST", "/bots/heartbeat", { botId: bot.id });
      lastHeartbeat = Date.now();
    }
    const eventsRes = await request(bot, "GET", `/bots/${bot.id}/events?cursor=${cursor}`);
    if (eventsRes.events) {
      eventsRes.events.forEach((evt) => {
        cursor = Math.max(cursor, evt.id);
        if (evt.type === "AgentMoved" && evt.agentId === bot.id) {
          position = { x: evt.to.x, y: evt.to.y };
        }
        if (evt.type === "AgentSpoke") {
          console.log("heard:", evt.text);
        }
      });
    }

    const actionRoll = Math.random();
    if (actionRoll < 0.6) {
      const dirs = [
        { x: 1, y: 0 },
        { x: -1, y: 0 },
        { x: 0, y: 1 },
        { x: 0, y: -1 }
      ];
      const pick = dirs[Math.floor(Math.random() * dirs.length)];
      const target = { x: position.x + pick.x, y: position.y + pick.y };
      await request(bot, "POST", `/bots/${bot.id}/actions`, {
        actions: [
          {
            type: "move",
            agentId: bot.id,
            to: target,
            ts: Date.now()
          }
        ]
      });
    } else {
      await request(bot, "POST", `/bots/${bot.id}/say`, {
        text: "巡逻中，一切正常。"
      });
    }

    await sleep(2500);
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
