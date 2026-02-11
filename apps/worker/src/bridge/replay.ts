import { createReadStream } from "node:fs";
import readline from "node:readline";
import { nanoid } from "nanoid";
import { bridgeClient } from "./client.js";
import type { BridgeEvent } from "./events.js";
import { config } from "../config.js";

const filePath = process.argv[2] || `${config.dataDir}/x402_receipts.jsonl`;

const main = async () => {
  if (!bridgeClient.enabled()) {
    // eslint-disable-next-line no-console
    console.error("[bridge] replay aborted: CONVEX_BRIDGE_* not configured");
    process.exit(1);
  }

  const rl = readline.createInterface({
    input: createReadStream(filePath),
    crlfDelay: Infinity
  });

  let sent = 0;
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: any;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const ts = Number(entry.ts ?? Date.now());
    const txHash = typeof entry.txHash === "string" ? entry.txHash : undefined;
    const idempotencyKey = txHash ? `x402:${txHash}` : `x402:${nanoid(12)}`;
    const event: BridgeEvent = {
      idempotencyKey,
      traceId: txHash,
      kind: "x402_receipt",
      version: 1,
      ts,
      source: "worker-replay",
      eventType: "X402Receipt",
      payload: {
        type: "X402Receipt",
        ts,
        ...entry
      }
    };
    bridgeClient.enqueue(event);
    sent += 1;
    if (sent % 50 === 0) {
      await bridgeClient.flush();
    }
  }

  await bridgeClient.flush();
  // eslint-disable-next-line no-console
  console.log(`[bridge] replay done, sent ${sent} events`);
};

void main();
