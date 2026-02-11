import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";

// Serve the static `public/` directory.
const root = normalize(join(process.cwd(), "public"));
const port = Number.parseInt(process.env.PORT || "3000", 10) || 3000;

const mime = {
  html: "text/html; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  json: "application/json; charset=utf-8",
  webp: "image/webp",
  ico: "image/x-icon"
};

const safePath = (url) => {
  const p = decodeURIComponent(String(url || "/")).split("?")[0].split("#")[0];
  return p.startsWith("/") ? p : `/${p}`;
};

const server = http.createServer((req, res) => {
  const u = safePath(req.url);
  const rel = u === "/" ? "/index.html" : u;
  const relPath = rel.startsWith("/") ? rel.slice(1) : rel;
  const file = normalize(join(root, relPath));

  // Prevent path traversal.
  if (!file.startsWith(root)) {
    res.writeHead(403);
    res.end("forbidden");
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404);
    res.end("not found");
    return;
  }

  const ext = extname(file).slice(1);
  res.setHeader("Content-Type", mime[ext] || "application/octet-stream");
  createReadStream(file).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  // eslint-disable-next-line no-console
  console.log(`[web] listening on :${port}`);
});

