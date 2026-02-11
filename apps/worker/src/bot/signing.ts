import crypto from "node:crypto";
import type { Request } from "express";
import type { BotInfo } from "@clawtizen/shared";

export interface SignedRequest extends Request {
  rawBody?: string;
}

export const buildSignature = (secret: string, method: string, path: string, ts: string, body: string): string => {
  const payload = `${method.toUpperCase()}|${path}|${ts}|${body}`;
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
};

export const verifySignedRequest = (req: SignedRequest, bot: BotInfo, maxSkewMs = 5 * 60 * 1000): boolean => {
  const tsHeader = req.header("x-bot-ts");
  const signature = req.header("x-bot-signature");
  if (!tsHeader || !signature) return false;

  const ts = Number.parseInt(tsHeader, 10);
  if (!Number.isFinite(ts)) return false;
  const now = Date.now();
  if (Math.abs(now - ts) > maxSkewMs) return false;

  const body = req.rawBody ?? "";
  const expected = buildSignature(bot.secret, req.method, req.path, tsHeader, body);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
};
