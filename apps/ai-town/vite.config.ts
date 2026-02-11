import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

function entityPaintApiPlugin() {
  const appRoot = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(appRoot, '..', '..');

  function sourceToRepoPath(rawInput: string, fallback: string): string {
    const raw = (rawInput || '').trim();
    if (!raw) return fallback;

    let p = raw;
    try {
      if (/^https?:\/\//i.test(p)) {
        p = new URL(p).pathname || '';
      }
    } catch {
      // keep original text
    }

    if (p.startsWith('/ai-town/')) {
      p = p.slice('/ai-town'.length);
    }

    if (p.startsWith('/assets/')) {
      return `apps/ai-town/public${p}`;
    }
    if (p.startsWith('assets/')) {
      return `apps/ai-town/public/${p}`;
    }

    if (p.startsWith('./')) {
      p = p.slice(2);
    }
    return p || fallback;
  }

  function parseJsonBody(req: any): Promise<any> {
    return new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf-8');
        if (raw.length > 5_000_000) {
          reject(new Error('Payload too large'));
        }
      });
      req.on('end', () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(res: any, status: number, payload: any) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
  }

  return {
    name: 'entity-paint-api',
    configureServer(server: any) {
      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (req.method !== 'POST') return next();

        if (
          req.url !== '/api/entity-paint/save-and-apply' &&
          req.url !== '/ai-town/api/entity-paint/save-and-apply'
        ) {
          return next();
        }

        try {
          const body = await parseJsonBody(req);
          const refinePathRaw = String(body.refinePath || '').trim();
          const refineJson = String(body.refineJson || '');
          if (!refinePathRaw || !refineJson) {
            return sendJson(res, 400, { ok: false, error: 'Missing refinePath or refineJson' });
          }

          const refinePath = path.resolve(repoRoot, refinePathRaw);
          if (!refinePath.startsWith(repoRoot + path.sep)) {
            return sendJson(res, 400, { ok: false, error: 'refinePath must stay inside repo' });
          }

          const atlasPathRaw = sourceToRepoPath(
            String(body.atlasSource || body.atlasPath || ''),
            'apps/ai-town/public/assets/binance_town/atlas_all_clean.png'
          );
          const boxesPathRaw = sourceToRepoPath(
            String(body.boxesSource || body.boxesPath || ''),
            'apps/ai-town/public/assets/binance_town/atlas_all_entities_final.json'
          );
          const outJsonPathRaw = sourceToRepoPath(
            String(body.outJsonPath || ''),
            'apps/ai-town/public/assets/binance_town/atlas_all_entities_final.json'
          );
          const outPreviewPathRaw = sourceToRepoPath(
            String(body.outPreviewPath || ''),
            'apps/ai-town/public/assets/binance_town/atlas_all_entities_final_preview.png'
          );
          const outMasksDirRaw = sourceToRepoPath(
            String(body.outMasksDir || ''),
            'apps/ai-town/public/assets/binance_town/entities/masks'
          );

          const atlasPath = path.resolve(repoRoot, atlasPathRaw);
          const boxesPath = path.resolve(repoRoot, boxesPathRaw);
          const outJsonPath = path.resolve(repoRoot, outJsonPathRaw);
          const outPreviewPath = path.resolve(repoRoot, outPreviewPathRaw);
          const outMasksDir = path.resolve(repoRoot, outMasksDirRaw);
          const resolvedPaths = [atlasPath, boxesPath, outJsonPath, outPreviewPath, outMasksDir];
          if (resolvedPaths.some((p) => !p.startsWith(repoRoot + path.sep))) {
            return sendJson(res, 400, { ok: false, error: 'One or more paths are outside repo' });
          }
          if (!fs.existsSync(atlasPath)) {
            return sendJson(res, 400, { ok: false, error: `Atlas path not found: ${atlasPathRaw}` });
          }
          if (!fs.existsSync(boxesPath)) {
            return sendJson(res, 400, { ok: false, error: `Entities/boxes path not found: ${boxesPathRaw}` });
          }

          fs.mkdirSync(path.dirname(refinePath), { recursive: true });
          fs.writeFileSync(refinePath, refineJson, 'utf-8');
          fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
          fs.mkdirSync(path.dirname(outPreviewPath), { recursive: true });
          fs.mkdirSync(outMasksDir, { recursive: true });

          const args = [
            'scripts/segment_entities_masks.py',
            path.relative(repoRoot, atlasPath),
            '--boxes-json',
            path.relative(repoRoot, boxesPath),
            '--refine-json',
            path.relative(repoRoot, refinePath),
            '--alpha-threshold',
            '16',
            '--min-area',
            '80',
            '--out-json',
            path.relative(repoRoot, outJsonPath),
            '--out-preview',
            path.relative(repoRoot, outPreviewPath),
            '--out-masks-dir',
            path.relative(repoRoot, outMasksDir),
          ];

          let run = spawnSync('python', args, {
            cwd: repoRoot,
            encoding: 'utf-8',
            timeout: 120_000,
          });
          if (run.error || run.status !== 0) {
            run = spawnSync('python3', args, {
              cwd: repoRoot,
              encoding: 'utf-8',
              timeout: 120_000,
            });
          }

          if (run.error || run.status !== 0) {
            return sendJson(res, 500, {
              ok: false,
              error: run.error?.message || run.stderr || 'apply failed',
              stdout: run.stdout,
              stderr: run.stderr,
            });
          }

          return sendJson(res, 200, {
            ok: true,
            message: 'Saved refine JSON and applied segmentation.',
            refinePath: path.relative(repoRoot, refinePath),
            boxesPath: path.relative(repoRoot, boxesPath),
            atlasPath: path.relative(repoRoot, atlasPath),
            outJsonPath: path.relative(repoRoot, outJsonPath),
            stdout: run.stdout,
          });
        } catch (err: any) {
          return sendJson(res, 500, { ok: false, error: String(err?.message || err) });
        }
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  base: '/ai-town',
  plugins: [react(), entityPaintApiPlugin()],
  server: {
    host: '127.0.0.1',
    allowedHosts: ['ai-town-your-app-name.fly.dev', 'localhost', '127.0.0.1'],
  },
});
