import crypto from "node:crypto";

export const buildBridgeSignature = (
  secret: string,
  method: string,
  path: string,
  ts: string,
  nonce: string,
  body: string
): string => {
  const payload = `${method.toUpperCase()}|${path}|${ts}|${nonce}|${body}`;
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
};
