const elements = {
  status: document.getElementById("status-pill"),
  tick: document.getElementById("tick-label"),
  cursor: document.getElementById("cursor-label"),
  apiBase: document.getElementById("api-base"),
  apiApply: document.getElementById("api-apply"),
  chunkSize: document.getElementById("chunk-size"),
  chainLabel: document.getElementById("chain-label"),
  agentList: document.getElementById("agent-list"),
  agentSelect: document.getElementById("agent-select"),
  thoughtFilter: document.getElementById("thought-filter"),
  thoughtFeed: document.getElementById("thought-feed"),
  tradeFeed: document.getElementById("trade-feed"),
  planCountdown: document.getElementById("plan-countdown"),
  planCycle: document.getElementById("plan-cycle"),
  planPanel: document.getElementById("plan-panel"),
  llmBudget: document.getElementById("llm-budget"),
  economyTotal: document.getElementById("economy-total"),
  economyCurrency: document.getElementById("economy-currency"),
  eventFeed: document.getElementById("event-feed"),
  centerMap: document.getElementById("center-map"),
  toggleGrid: document.getElementById("toggle-grid"),
  jumpAgent: document.getElementById("jump-agent"),
  followAgent: document.getElementById("follow-agent"),
  cameraLabel: document.getElementById("camera-label"),
  hoverLabel: document.getElementById("hover-label"),
  regionLabel: document.getElementById("region-label"),
  fpsLabel: document.getElementById("fps-label"),
  walletConnect: document.getElementById("wallet-connect"),
  walletConnectButton: document.getElementById("walletconnect"),
  walletAddress: document.getElementById("wallet-address"),
  tipAmount: document.getElementById("tip-amount"),
  tipButton: document.getElementById("tip-button"),
  sayInput: document.getElementById("say-input"),
  sayButton: document.getElementById("say-button"),
  buildToggle: document.getElementById("build-toggle"),
  buildSelect: document.getElementById("build-select"),
  actionButtons: Array.from(document.querySelectorAll(".action-grid button"))
};

const state = {
  apiBase: "http://localhost:4000",
  chunkSize: 16,
  cursor: 0,
  camera: { x: 0, y: 0 },
  zoom: 2,
  showGrid: true,
  hover: null,
  keys: { space: false },
  build: { enabled: false, structure: "fence" },
  follow: { enabled: false },
  // Map rendering mode:
  // - "modern": procedural world terrain rendered with Serene.png mapping
  // - "gentle": authored AI-town gentle map (bgtiles/objmap) rendered from gentle-obj.png
  mapMode: "modern",
  sceneId: "town",
  transition: { active: false, phase: "idle", t0: 0, to: "town" },
  chunks: new Map(),
  agents: new Map(),
  contractAddress: "",
  chainId: 56,
  chainName: "BSC",
  walletConnectProjectId: "",
  plan: {
    cadenceMs: 60000,
    nextAt: null,
    cycle: 0
  },
  economy: {
    currency: "CTZ"
  },
  thoughts: [],
  trades: [],
  wallet: {
    provider: null,
    signer: null,
    address: null,
    wcProvider: null
  }
};

const terrainColors = {
  grass: 0x7dac6b,
  forest: 0x4f7b5a,
  sand: 0xd6b96c,
  rock: 0x8a8f99,
  water: 0x4c89a5,
  unknown: 0xded6c8
};

const pixiRoot = document.getElementById("pixi-root");
// Pixel-art rendering defaults.
PIXI.settings.SCALE_MODE = PIXI.SCALE_MODES.NEAREST;
PIXI.settings.ROUND_PIXELS = true;
const DPR = Math.min(2, window.devicePixelRatio || 1);
const app = new PIXI.Application({
  width: pixiRoot.clientWidth,
  height: pixiRoot.clientHeight,
  backgroundAlpha: 0,
  antialias: false,
  resolution: DPR,
  autoDensity: true
});

pixiRoot.appendChild(app.view);
app.view.style.imageRendering = "pixelated";
app.renderer.roundPixels = true;

const worldContainer = new PIXI.Container();
const tileLayer = new PIXI.Container();
const entityLayer = new PIXI.Container();
const gridLayer = new PIXI.Graphics();
const hoverLayer = new PIXI.Graphics();
worldContainer.addChild(tileLayer);
worldContainer.addChild(entityLayer);
worldContainer.addChild(gridLayer);
worldContainer.addChild(hoverLayer);
app.stage.addChild(worldContainer);

const toneLayer = new PIXI.Graphics();
app.stage.addChild(toneLayer);

const viewportMask = new PIXI.Graphics();
const frameLayer = new PIXI.Graphics();
const vignetteLayer = new PIXI.Graphics();
app.stage.addChild(viewportMask);
app.stage.addChild(vignetteLayer);
app.stage.addChild(frameLayer);
worldContainer.mask = viewportMask;

const ZOOM_STEPS = [1, 2, 3, 4];
const TILE_PX = 32;
const getTileSize = () => TILE_PX * state.zoom;

const ASSET_PATHS = {
  tileset: "assets/ai_town/Serene.png",
  aiTownGentleTiles: "assets/ai_town/gentle-obj.png",
  heroFront: "assets/ansimuz/hero/hero-walk-front.png",
  heroSide: "assets/ansimuz/hero/hero-walk-side.png",
  heroBack: "assets/ansimuz/hero/hero-back-walk.png"
};

const STRUCTURE_CATALOG = [
  { id: "portal", label: "传送门", tileId: 232 },
  { id: "marker", label: "路标", tileId: 232 },
  { id: "fence", label: "栅栏", tileId: 289 },
  { id: "fenceTall", label: "栅栏(立)", tileId: 308 },
  { id: "fenceWide", label: "栅栏(横)", tileId: 327 },
  { id: "boulder", label: "石块", tileId: 285 },
  { id: "boulder2", label: "石块(浅)", tileId: 286 },
  { id: "shrub", label: "灌木", tileId: 235 },
  { id: "bush", label: "草丛", tileId: 314 },
  { id: "berriesPatch", label: "浆果丛", tileId: 232 }
];

let textures = null;
const tileSprites = [];
const objectSprites = [];
const agentSprites = new Map();
const portalSprites = [];
const landmarkSprites = [];
let planCountdownTimer = null;

// AI Town-style baked maps (multi scenes).
import * as gentleMap from "./maps/ai_town_gentle.js";
import * as cafeMap from "./maps/scene_cafe.js";
import * as exchangeMap from "./maps/scene_exchange.js";

const gentleTexCache = new Map();
let gentleCols = 0;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const getMapSize = (map) => {
  const width = map.bgtiles?.[0]?.[0]?.length ?? 0;
  const height = map.bgtiles?.[0]?.length ?? 0;
  return { width, height };
};

const createScene = ({ id, label, map, portals, overlay, landmarks }) => {
  const { width, height } = getMapSize(map);
  return {
    id,
    label,
    map,
    portals,
    overlay,
    landmarks: landmarks ?? [],
    width,
    height,
    origin: { x: Math.floor(width / 2), y: Math.floor(height / 2) }
  };
};

const sceneCatalog = {
  town: createScene({
    id: "town",
    label: "主城广场",
    map: gentleMap,
    portals: [
      { x: -6, y: 6, to: "cafe", label: "进入咖啡馆" },
      { x: 8, y: 4, to: "exchange", label: "进入交易所" }
    ],
    overlay: null,
    landmarks: [
      { x: 0, y: 0, type: "obelisk" },
      { x: -2, y: 1, type: "flag" },
      { x: 2, y: 1, type: "flag" }
    ]
  }),
  cafe: createScene({
    id: "cafe",
    label: "咖啡馆",
    map: cafeMap,
    portals: [{ x: 0, y: 6, to: "town", label: "返回主城" }],
    overlay: { color: 0x3a2a1a, alpha: 0.12 }
  }),
  exchange: createScene({
    id: "exchange",
    label: "交易所大厅",
    map: exchangeMap,
    portals: [{ x: 0, y: 6, to: "town", label: "返回主城" }],
    overlay: { color: 0x1a2b3b, alpha: 0.12 }
  })
};

const getScene = () => sceneCatalog[state.sceneId] ?? sceneCatalog.town;

const getSceneTileId = (scene, layerArr, worldX, worldY) => {
  if (!layerArr) return -1;
  const h = layerArr.length;
  const w = layerArr[0]?.length ?? 0;
  if (!w || !h) return -1;
  const ix = worldX + scene.origin.x;
  const iy = worldY + scene.origin.y;
  if (ix < 0 || iy < 0 || ix >= w || iy >= h) return -1;
  return layerArr[iy][ix];
};

const getGentleTex = (id) => {
  if (!textures?.gentleBase) return null;
  if (id == null || id < 0) return null;
  const cached = gentleTexCache.get(id);
  if (cached) return cached;
  const col = id % gentleCols;
  const row = Math.floor(id / gentleCols);
  const tex = new PIXI.Texture(textures.gentleBase, new PIXI.Rectangle(col * TILE_PX, row * TILE_PX, TILE_PX, TILE_PX));
  gentleTexCache.set(id, tex);
  return tex;
};

const createLandmarkSprite = (type) => {
  const container = new PIXI.Container();
  const g = new PIXI.Graphics();
  if (type === "obelisk") {
    g.beginFill(0xf3ba2f, 0.95);
    g.drawPolygon([0, -44, 10, -22, 6, -4, 0, 0, -6, -4, -10, -22]);
    g.endFill();
    g.beginFill(0xd39d26, 0.9);
    g.drawRect(-4, -18, 8, 18);
    g.endFill();
    g.lineStyle(2, 0x1a140c, 0.2);
    g.drawPolygon([0, -44, 10, -22, 6, -4, 0, 0, -6, -4, -10, -22]);
  } else {
    g.beginFill(0xf3ba2f, 0.9);
    g.drawPolygon([0, -16, 10, -10, 0, -6]);
    g.endFill();
    g.lineStyle(2, 0x1a140c, 0.25);
    g.moveTo(0, -6);
    g.lineTo(0, 0);
  }
  container.addChild(g);
  return container;
};

const sliceTileset = (baseTexture, col, row) =>
  new PIXI.Texture(baseTexture, new PIXI.Rectangle(col * TILE_PX, row * TILE_PX, TILE_PX, TILE_PX));

const loadAssets = async () => {
  await PIXI.Assets.load(Object.values(ASSET_PATHS));

  const tilesetBase = PIXI.BaseTexture.from(ASSET_PATHS.tileset);
  const gentleBase = PIXI.BaseTexture.from(ASSET_PATHS.aiTownGentleTiles);
  gentleCols = Math.floor(gentleBase.width / TILE_PX);
  const sereneCols = Math.floor(tilesetBase.width / TILE_PX);
  const sereneById = (id) => sliceTileset(tilesetBase, id % sereneCols, Math.floor(id / sereneCols));

  // Terrain mapping picked from Serene.png (32x32 grid).
  // Keep this table small and tweakable; visual quality comes from assets, not procedural colors.
  const terrain = {
    // row 0
    water: sliceTileset(tilesetBase, 1, 0),
    forest: sliceTileset(tilesetBase, 3, 0),
    grass: sliceTileset(tilesetBase, 5, 0),
    // row 1
    sand: sliceTileset(tilesetBase, 6, 1),
    rock: sliceTileset(tilesetBase, 0, 8),
    unknown: sliceTileset(tilesetBase, 5, 0)
  };

  // Object sprites (resource / structure) from Serene.png.
  // These IDs are easy to tweak by cropping tiles into `assets/_debug_serene_obj/`.
  const objects = {
    berries: sereneById(232),
    wood: sereneById(268),
    stone: sereneById(286)
  };
  STRUCTURE_CATALOG.forEach((item) => {
    objects[item.id] = sereneById(item.tileId);
  });
  // Fallback (legacy).
  objects.structure = objects.marker ?? sereneById(286);

  const heroBase = PIXI.BaseTexture.from(ASSET_PATHS.heroFront);
  const heroFrames = [];
  for (let i = 0; i < 6; i += 1) {
    heroFrames.push(new PIXI.Texture(heroBase, new PIXI.Rectangle(i * 32, 0, 32, 32)));
  }

  textures = { terrain, objects, heroFrames };
  textures.gentleBase = gentleBase;
};

const resizePixi = () => {
  app.renderer.resize(pixiRoot.clientWidth, pixiRoot.clientHeight);
  drawScene();
};
window.addEventListener("resize", resizePixi);

const setStatus = (text, ok = true) => {
  elements.status.textContent = text;
  elements.status.style.background = ok
    ? "linear-gradient(120deg, #1f6f78 0%, #2a9b90 100%)"
    : "linear-gradient(120deg, #d66b38 0%, #e3945a 100%)";
};

const loadConfig = async () => {
  try {
    const res = await fetch("config.json");
    const cfg = await res.json();
    if (cfg.apiBase) state.apiBase = cfg.apiBase;
    if (cfg.walletConnectProjectId) state.walletConnectProjectId = cfg.walletConnectProjectId;
    if (cfg.mapMode === "gentle" || cfg.mapMode === "modern") state.mapMode = cfg.mapMode;
  } catch (err) {
    // ignore
  }

  const stored = localStorage.getItem("clawtizen-api");
  if (stored) state.apiBase = stored;
  elements.apiBase.value = state.apiBase;
};

const saveApiBase = () => {
  state.apiBase = elements.apiBase.value.trim();
  localStorage.setItem("clawtizen-api", state.apiBase);
  boot();
};

const chunkKey = (cx, cy) => `${cx},${cy}`;

const getTileAt = (x, y) => {
  const size = state.chunkSize;
  const cx = Math.floor(x / size);
  const cy = Math.floor(y / size);
  const chunk = state.chunks.get(chunkKey(cx, cy));
  if (!chunk) return null;
  const localX = ((x % size) + size) % size;
  const localY = ((y % size) + size) % size;
  const idx = localY * size + localX;
  return chunk.tiles[idx];
};

const updateAgentsUI = () => {
  const selected = elements.agentSelect?.value ?? "";
  elements.agentList.innerHTML = "";
  elements.agentSelect.innerHTML = "";
  Array.from(state.agents.values()).forEach((agent) => {
    const item = document.createElement("li");
    item.innerHTML = `<strong>${agent.name}</strong><span>ID ${agent.id} · mood ${agent.stats.mood} · 余额 ${agent.balance ?? 0}</span>`;
    elements.agentList.appendChild(item);

    const option = document.createElement("option");
    option.value = agent.id;
    option.textContent = `${agent.name} (${agent.id})`;
    elements.agentSelect.appendChild(option);
  });
  if (selected) {
    elements.agentSelect.value = selected;
  }

  if (elements.thoughtFilter) {
    elements.thoughtFilter.innerHTML = "";
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = "全部 Agent";
    elements.thoughtFilter.appendChild(all);
    Array.from(state.agents.values()).forEach((agent) => {
      const option = document.createElement("option");
      option.value = agent.id;
      option.textContent = agent.name;
      elements.thoughtFilter.appendChild(option);
    });
  }
  updatePlanPanel();
  updateEconomySummary();
};

const pushFeed = (message, meta = "") => {
  const item = document.createElement("div");
  item.className = "event-item";
  item.textContent = message;
  if (meta) {
    const span = document.createElement("span");
    span.textContent = meta;
    item.appendChild(span);
  }
  elements.eventFeed.prepend(item);
  while (elements.eventFeed.children.length > 30) {
    elements.eventFeed.removeChild(elements.eventFeed.lastChild);
  }
};

const renderThoughts = () => {
  if (!elements.thoughtFeed) return;
  const filter = elements.thoughtFilter?.value ?? "all";
  elements.thoughtFeed.innerHTML = "";
  const list = state.thoughts.filter((entry) => filter === "all" || entry.agentId === filter);
  list.slice(0, 30).forEach((entry) => {
    const item = document.createElement("div");
    item.className = "thought-item";
    const name = state.agents.get(entry.agentId)?.name ?? entry.agentId;
    item.innerHTML = `<strong>${name}</strong><span>${entry.text}</span>`;
    elements.thoughtFeed.appendChild(item);
  });
};

const pushThought = (entry) => {
  state.thoughts.unshift(entry);
  if (state.thoughts.length > 80) state.thoughts.pop();
  renderThoughts();
};

const renderTrades = () => {
  if (!elements.tradeFeed) return;
  elements.tradeFeed.innerHTML = "";
  state.trades.slice(0, 24).forEach((trade) => {
    const item = document.createElement("div");
    item.className = "trade-item";
    item.innerHTML = `<strong>${trade.label}</strong><span>${trade.meta}</span>`;
    elements.tradeFeed.appendChild(item);
  });
};

const pushTrade = (trade) => {
  state.trades.unshift(trade);
  if (state.trades.length > 60) state.trades.pop();
  renderTrades();
};

const updatePlanPanel = () => {
  if (!elements.planPanel) return;
  const agentId = elements.agentSelect?.value;
  const agent = agentId ? state.agents.get(agentId) : null;
  elements.planPanel.textContent = agent?.plan?.text ?? "暂无计划";
};

const updateEconomySummary = () => {
  if (!elements.economyTotal) return;
  let total = 0;
  state.agents.forEach((agent) => {
    total += agent.balance ?? 0;
  });
  elements.economyTotal.textContent = total.toFixed(0);
  if (elements.economyCurrency) elements.economyCurrency.textContent = state.economy.currency;
};

const startPlanCountdown = () => {
  if (!elements.planCountdown) return;
  const update = () => {
    if (!state.plan.nextAt) {
      elements.planCountdown.textContent = "--:--";
      return;
    }
    const remaining = Math.max(0, state.plan.nextAt - Date.now());
    const sec = Math.floor(remaining / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    elements.planCountdown.textContent = `${mm}:${ss}`;
  };
  update();
  if (planCountdownTimer) return;
  planCountdownTimer = setInterval(update, 500);
};

const clampCameraToMap = () => {
  const scene = getScene();
  if (!scene?.width || !scene?.height) return;
  const tileSize = getTileSize();
  const tilesX = Math.max(1, Math.floor(app.screen.width / tileSize));
  const tilesY = Math.max(1, Math.floor(app.screen.height / tileSize));

  // Map is centered at (0,0). Keep camera so viewport stays within bounds.
  const halfW = scene.width / 2;
  const halfH = scene.height / 2;
  const viewHalfX = tilesX / 2;
  const viewHalfY = tilesY / 2;
  const minX = -halfW + viewHalfX;
  const maxX = halfW - viewHalfX;
  const minY = -halfH + viewHalfY;
  const maxY = halfH - viewHalfY;

  state.camera.x = clamp(state.camera.x, minX, maxX);
  state.camera.y = clamp(state.camera.y, minY, maxY);
};

const centerOnSelectedAgent = () => {
  const agentId = elements.agentSelect?.value;
  const agent = agentId ? state.agents.get(agentId) : null;
  if (!agent) return;
  state.camera.x = agent.x;
  state.camera.y = agent.y;
  clampCameraToMap();
  drawScene();
};

const getChunkAt = (cx, cy) => state.chunks.get(chunkKey(cx, cy));

const ensureChunksInView = async () => {
  // fixed scenes: no streaming chunks needed.
};

const setScene = (next) => {
  if (state.sceneId === next) return;
  state.sceneId = next;
  state.follow.enabled = false;
  if (elements.followAgent) elements.followAgent.textContent = "跟随：关";
  state.camera = { x: 0, y: 0 };
  if (elements.regionLabel) elements.regionLabel.textContent = `scene ${next}`;
  drawScene();
};

const startTransitionTo = (next) => {
  if (state.transition.active) return;
  state.transition = { active: true, phase: "fadeOut", t0: performance.now(), to: next };
};

const drawScene = () => {
  const scene = getScene();
  const width = app.screen.width;
  const height = app.screen.height;
  if (state.follow.enabled) {
    const agentId = elements.agentSelect?.value;
    const agent = agentId ? state.agents.get(agentId) : null;
    if (agent) {
      state.camera.x = agent.x;
      state.camera.y = agent.y;
    }
  }
  clampCameraToMap();
  const tileSize = getTileSize();
  const tilesX = Math.floor(width / tileSize);
  const tilesY = Math.floor(height / tileSize);
  const camX = state.camera.x;
  const camY = state.camera.y;
  const camXi = Math.floor(camX);
  const camYi = Math.floor(camY);
  const subX = camX - camXi;
  const subY = camY - camYi;
  const startX = camXi - Math.floor(tilesX / 2);
  const startY = camYi - Math.floor(tilesY / 2);
  const offsetPxX = -subX * tileSize;
  const offsetPxY = -subY * tileSize;

  // Terrain tiles (sprite-based).
  if (textures) {
    const needed = tilesX * tilesY;
    while (tileSprites.length < needed) {
      const spr = new PIXI.Sprite(textures.terrain.unknown);
      spr.anchor.set(0);
      tileLayer.addChild(spr);
      tileSprites.push(spr);
    }
    for (let i = 0; i < tileSprites.length; i += 1) {
      tileSprites[i].visible = i < needed;
    }

    const bg0 = scene?.map?.bgtiles?.[0];
    const bg1 = scene?.map?.bgtiles?.[1];
    const useGentle = state.mapMode === "gentle" && Boolean(bg0);
    for (let y = 0; y < tilesY; y += 1) {
      for (let x = 0; x < tilesX; x += 1) {
        const worldX = startX + x;
        const worldY = startY + y;

        let texture = null;
        if (useGentle) {
          const id = getSceneTileId(scene, bg0, worldX, worldY);
          texture = getGentleTex(id);
        } else {
          const tile = getTileAt(worldX, worldY);
          texture = textures.terrain[tile?.terrain ?? "unknown"] ?? textures.terrain.unknown;
        }
        if (!texture) texture = textures.terrain.grass;

        const idx = y * tilesX + x;
        const spr = tileSprites[idx];
        if (spr.texture !== texture) spr.texture = texture;
        spr.x = x * tileSize + offsetPxX;
        spr.y = y * tileSize + offsetPxY;
        spr.width = tileSize;
        spr.height = tileSize;
      }
    }

    // Optional overlay layer (bgtiles layer 1), drawn above entities.
    if (textures.overlayLayer) {
      textures.overlayLayer.visible = useGentle && Boolean(bg1);
    }
    if (useGentle && bg1) {
      if (!textures.overlayLayer) {
        textures.overlayLayer = new PIXI.Container();
        worldContainer.addChildAt(textures.overlayLayer, worldContainer.getChildIndex(gridLayer));
      }
      const overlay = textures.overlayLayer;
      // reuse tileSprites pool size for overlay sprites, but separate array
      if (!textures.overlaySprites) textures.overlaySprites = [];
      const overlaySprites = textures.overlaySprites;
      while (overlaySprites.length < needed) {
        const spr = new PIXI.Sprite(PIXI.Texture.EMPTY);
        spr.visible = false;
        overlay.addChild(spr);
        overlaySprites.push(spr);
      }
      for (let i = 0; i < overlaySprites.length; i += 1) overlaySprites[i].visible = i < needed;
      for (let y = 0; y < tilesY; y += 1) {
        for (let x = 0; x < tilesX; x += 1) {
          const worldX = startX + x;
          const worldY = startY + y;
          const id = getSceneTileId(scene, bg1, worldX, worldY);
          const tex = getGentleTex(id);
          const idx = y * tilesX + x;
          const spr = overlaySprites[idx];
          if (!tex) {
            spr.visible = false;
            continue;
          }
          spr.visible = true;
          if (spr.texture !== tex) spr.texture = tex;
          spr.x = x * tileSize + offsetPxX;
          spr.y = y * tileSize + offsetPxY;
          spr.width = tileSize;
          spr.height = tileSize;
        }
      }
    }
  } else {
    // Fallback before assets load.
    tileLayer.removeChildren();
    tileSprites.length = 0;
    for (let y = 0; y < tilesY; y += 1) {
      for (let x = 0; x < tilesX; x += 1) {
        const worldX = startX + x;
        const worldY = startY + y;
        const tile = getTileAt(worldX, worldY);
        const color = terrainColors[tile?.terrain ?? "unknown"];
        const g = new PIXI.Graphics();
        g.beginFill(color, 0.95);
        g.drawRect(x * tileSize + offsetPxX, y * tileSize + offsetPxY, tileSize, tileSize);
        g.endFill();
        tileLayer.addChild(g);
      }
    }
  }

  // Objects & agents share a single layer for y-sort.
  if (textures) {
    const bg0 = scene?.map?.bgtiles?.[0];
    const useGentle = state.mapMode === "gentle" && Boolean(bg0);
    const needed = tilesX * tilesY;
    while (objectSprites.length < needed) {
      const spr = new PIXI.Sprite(PIXI.Texture.EMPTY);
      spr.visible = false;
      spr.anchor.set(0.5, 1);
      entityLayer.addChild(spr);
      objectSprites.push(spr);
    }
    for (let i = 0; i < objectSprites.length; i += 1) {
      objectSprites[i].visible = false;
    }

    for (let y = 0; y < tilesY; y += 1) {
      for (let x = 0; x < tilesX; x += 1) {
        const worldX = startX + x;
        const worldY = startY + y;
        const tile = getTileAt(worldX, worldY);
        const idx = y * tilesX + x;
        const spr = objectSprites[idx];

        let tex = null;
        if (tile?.structure) {
          // User/system placed props should always be visible, even in AI Town map mode.
          tex = textures.objects[tile.structure] ?? textures.objects.structure;
        } else if (useGentle && scene?.map?.objmap?.[0]) {
          // objmap is already authored for town look.
          const id = getSceneTileId(scene, scene.map.objmap[0], worldX, worldY);
          tex = getGentleTex(id);
        } else if (tile?.resource && tile.resource.amount > 0) {
          tex = textures.objects[tile.resource.type] ?? textures.objects.berries;
        }

        if (!tex) continue;
        spr.visible = true;
        if (spr.texture !== tex) spr.texture = tex;
        // Place at tile bottom center; allow sprite to overlap up for “town feel”.
        spr.x = x * tileSize + offsetPxX + tileSize / 2;
        spr.y = y * tileSize + offsetPxY + tileSize;
        spr.width = tileSize;
        spr.height = tileSize;
      }
    }
  }

  // Portals: always visible markers.
  if (textures) {
    const portals = scene?.portals ?? [];
    while (portalSprites.length < portals.length) {
      const spr = new PIXI.Sprite(textures.objects.portal ?? textures.objects.marker ?? textures.objects.structure);
      spr.anchor.set(0.5, 1);
      entityLayer.addChild(spr);
      portalSprites.push(spr);
    }
    for (let i = 0; i < portalSprites.length; i += 1) {
      portalSprites[i].visible = i < portals.length;
    }
    for (let i = 0; i < portals.length; i += 1) {
      const p = portals[i];
      const offsetX = p.x - startX;
      const offsetY = p.y - startY;
      const spr = portalSprites[i];
      if (offsetX < 0 || offsetY < 0 || offsetX >= tilesX || offsetY >= tilesY) {
        spr.visible = false;
        continue;
      }
      spr.visible = true;
      spr.texture = textures.objects.portal ?? textures.objects.marker ?? textures.objects.structure;
      spr.x = offsetX * tileSize + offsetPxX + tileSize / 2;
      spr.y = offsetY * tileSize + offsetPxY + tileSize;
      spr.width = tileSize;
      spr.height = tileSize;
      // Make portal markers stand out.
      spr.alpha = 0.95;
      spr.tint = 0xffffff;
    }
  }

  // Landmarks (scene-specific).
  if (textures) {
    const landmarks = scene?.landmarks ?? [];
    while (landmarkSprites.length < landmarks.length) {
      const sprite = createLandmarkSprite("obelisk");
      entityLayer.addChild(sprite);
      landmarkSprites.push(sprite);
    }
    for (let i = 0; i < landmarkSprites.length; i += 1) {
      landmarkSprites[i].visible = i < landmarks.length;
    }
    for (let i = 0; i < landmarks.length; i += 1) {
      const mark = landmarks[i];
      const offsetX = mark.x - startX;
      const offsetY = mark.y - startY;
      const sprite = landmarkSprites[i];
      if (offsetX < 0 || offsetY < 0 || offsetX >= tilesX || offsetY >= tilesY) {
        sprite.visible = false;
        continue;
      }
      if (sprite.__type !== mark.type) {
        entityLayer.removeChild(sprite);
        const next = createLandmarkSprite(mark.type);
        next.__type = mark.type;
        entityLayer.addChild(next);
        landmarkSprites[i] = next;
      }
      const current = landmarkSprites[i];
      current.visible = true;
      current.__type = mark.type;
      const scale = tileSize / TILE_PX;
      current.scale.set(scale);
      current.x = offsetX * tileSize + offsetPxX + tileSize / 2;
      current.y = offsetY * tileSize + offsetPxY + tileSize;
    }
  }

  // Grid / overlays.
  gridLayer.clear();
  for (let y = 0; y < tilesY; y += 1) {
    for (let x = 0; x < tilesX; x += 1) {
      const worldX = startX + x;
      const worldY = startY + y;
      const tile = getTileAt(worldX, worldY);
      const posX = x * tileSize + offsetPxX;
      const posY = y * tileSize + offsetPxY;
      if (state.showGrid) {
        gridLayer.lineStyle(1, 0x1a140c, 0.08);
        gridLayer.drawRect(posX, posY, tileSize, tileSize);
      }
    }
  }

  // Hover cursor (build placement).
  hoverLayer.clear();
  if (state.build.enabled && state.hover) {
    const hx = state.hover.x - startX;
    const hy = state.hover.y - startY;
    if (hx >= 0 && hy >= 0 && hx < tilesX && hy < tilesY) {
      const px = hx * tileSize + offsetPxX;
      const py = hy * tileSize + offsetPxY;
      hoverLayer.lineStyle(2, 0xe36b2c, 0.7);
      hoverLayer.beginFill(0xe36b2c, 0.08);
      hoverLayer.drawRoundedRect(px + 1, py + 1, tileSize - 2, tileSize - 2, 6);
      hoverLayer.endFill();
    }
  }

  // Agents (sprites only; labels removed for cleaner look).
  Array.from(state.agents.values()).forEach((agent) => {
    const offsetX = agent.x - startX;
    const offsetY = agent.y - startY;
    if (offsetX < 0 || offsetY < 0 || offsetX >= tilesX || offsetY >= tilesY) return;
    let spr = agentSprites.get(agent.id);
    if (!spr) {
      // Use a pixel sprite instead of circles (town feel).
      const tex = textures?.heroFrames?.[0] ?? PIXI.Texture.WHITE;
      spr = new PIXI.Sprite(tex);
      spr.anchor.set(0.5, 1);
      entityLayer.addChild(spr);
      agentSprites.set(agent.id, spr);
    }
    spr.x = offsetX * tileSize + offsetPxX + tileSize / 2;
    spr.y = offsetY * tileSize + offsetPxY + tileSize;
    spr.width = tileSize;
    spr.height = tileSize;
  });

  // y-sort: lower sprites render in front.
  entityLayer.children.sort((a, b) => (a.y ?? 0) - (b.y ?? 0));

  elements.cameraLabel.textContent = `Camera ${state.camera.x.toFixed(2)},${state.camera.y.toFixed(2)} · zoom ${state.zoom}x`;
  if (elements.hoverLabel) {
    elements.hoverLabel.textContent = state.hover ? `@ ${state.hover.x},${state.hover.y}` : "—";
  }

  toneLayer.clear();
  if (scene?.overlay) {
    toneLayer.beginFill(scene.overlay.color, scene.overlay.alpha);
    toneLayer.drawRect(0, 0, width, height);
    toneLayer.endFill();
  }

  // Viewport mask + frame + vignette for “world window” feel.
  const pad = 6;
  const radius = 18;
  viewportMask.clear();
  viewportMask.beginFill(0xffffff, 1);
  viewportMask.drawRoundedRect(pad, pad, width - pad * 2, height - pad * 2, radius);
  viewportMask.endFill();

  frameLayer.clear();
  frameLayer.lineStyle(3, 0x1a140c, 0.28);
  frameLayer.drawRoundedRect(pad, pad, width - pad * 2, height - pad * 2, radius);
  frameLayer.lineStyle(1, 0x1a140c, 0.12);
  frameLayer.drawRoundedRect(pad + 3, pad + 3, width - (pad + 3) * 2, height - (pad + 3) * 2, radius - 3);

  vignetteLayer.clear();
  // simple edge darkening (cheap vignette)
  vignetteLayer.beginFill(0x000000, 0.18);
  vignetteLayer.drawRect(0, 0, width, pad + 8);
  vignetteLayer.drawRect(0, height - (pad + 8), width, pad + 8);
  vignetteLayer.drawRect(0, 0, pad + 8, height);
  vignetteLayer.drawRect(width - (pad + 8), 0, pad + 8, height);
  vignetteLayer.endFill();
};

const screenToWorldTile = (clientX, clientY) => {
  const rect = app.view.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) return null;

  const width = app.screen.width;
  const height = app.screen.height;
  const tileSize = getTileSize();
  const tilesX = Math.floor(width / tileSize);
  const tilesY = Math.floor(height / tileSize);
  const camX = state.camera.x;
  const camY = state.camera.y;
  const camXi = Math.floor(camX);
  const camYi = Math.floor(camY);
  const subX = camX - camXi;
  const subY = camY - camYi;
  const startX = camXi - Math.floor(tilesX / 2);
  const startY = camYi - Math.floor(tilesY / 2);
  const offsetPxX = -subX * tileSize;
  const offsetPxY = -subY * tileSize;

  const ix = Math.floor((sx - offsetPxX) / tileSize);
  const iy = Math.floor((sy - offsetPxY) / tileSize);
  if (ix < 0 || iy < 0 || ix >= tilesX || iy >= tilesY) return null;
  return { x: startX + ix, y: startY + iy };
};

const updateFromEvent = (event) => {
  state.cursor = event.id;
  elements.cursor.textContent = `cursor ${state.cursor}`;

  switch (event.type) {
    case "ChunkCreated":
      state.chunks.set(`${event.chunk.cx},${event.chunk.cy}`, event.chunk);
      drawScene();
      break;
    case "TileChanged": {
      const size = state.chunkSize;
      const cx = Math.floor(event.x / size);
      const cy = Math.floor(event.y / size);
      const key = chunkKey(cx, cy);
      const chunk = state.chunks.get(key);
      if (chunk) {
        const lx = ((event.x % size) + size) % size;
        const ly = ((event.y % size) + size) % size;
        chunk.tiles[ly * size + lx] = event.tile;
      }
      drawScene();
      break;
    }
    case "ResourceChanged":
      drawScene();
      break;
    case "AgentMoved": {
      const agent = state.agents.get(event.agentId);
      if (agent) {
        agent.x = event.to.x;
        agent.y = event.to.y;
        state.agents.set(agent.id, agent);
        drawScene();
      }
      break;
    }
    case "AgentSpoke": {
      const agent = state.agents.get(event.agentId);
      const name = agent ? agent.name : event.agentId;
      const meta = event.model
        ? `${event.model} · ${new Date(event.ts).toLocaleTimeString()}`
        : new Date(event.ts).toLocaleTimeString();
      pushFeed(`${name}: ${event.text}`, meta);
      break;
    }
    case "AgentThought": {
      const name = state.agents.get(event.agentId)?.name ?? event.agentId;
      pushThought({
        agentId: event.agentId,
        text: event.thought,
        ts: event.ts,
        model: event.model,
        name
      });
      break;
    }
    case "PlanCycle": {
      state.plan.cycle = event.cycle;
      state.plan.nextAt = event.nextAt;
      if (elements.planCycle) elements.planCycle.textContent = `第 ${event.cycle} 刻`;
      pushFeed(`第 ${event.cycle} 刻：全体重规划`, new Date(event.ts).toLocaleTimeString());
      break;
    }
    case "PlanUpdated": {
      const agent = state.agents.get(event.agentId);
      if (agent) {
        agent.plan = {
          cycle: event.cycle,
          text: event.plan,
          source: event.source,
          updatedAt: event.ts
        };
        state.agents.set(agent.id, agent);
        updatePlanPanel();
      }
      const name = agent ? agent.name : event.agentId;
      pushFeed(`${name} 更新计划`, `${event.source} · 第 ${event.cycle} 刻`);
      break;
    }
    case "BalanceChanged": {
      const agent = state.agents.get(event.agentId);
      if (agent) {
        agent.balance = event.balance;
        state.agents.set(agent.id, agent);
        updateAgentsUI();
      }
      updateEconomySummary();
      break;
    }
    case "TradeExecuted": {
      const payer = state.agents.get(event.payerId)?.name ?? event.payerId;
      const payee = state.agents.get(event.payeeId)?.name ?? event.payeeId;
      const label = `${event.kind.toUpperCase()} · ${event.item}`;
      const meta = `${payer} → ${payee} · ${event.total} ${event.currency} · ${event.sceneId}`;
      pushTrade({ label, meta });
      break;
    }
    case "RelationChanged": {
      const agent = state.agents.get(event.agentId);
      const target = state.agents.get(event.targetId);
      const name = agent ? agent.name : event.agentId;
      const other = target ? target.name : event.targetId;
      const status = event.status ? ` · ${event.status}` : "";
      pushFeed(`关系变化：${name} ↔ ${other}${status}`, `${event.reason} · 亲密${event.affinity}/浪漫${event.romance}`);
      break;
    }
    case "LeisureActivity": {
      const agent = state.agents.get(event.agentId);
      const name = agent ? agent.name : event.agentId;
      const withName = event.withAgentId ? state.agents.get(event.withAgentId)?.name ?? event.withAgentId : "";
      const partner = withName ? `（和 ${withName}）` : "";
      pushFeed(`${name} 休闲：${event.activity}${partner}`, `心情${event.moodDelta >= 0 ? "+" : ""}${event.moodDelta}`);
      break;
    }
    case "TxConfirmed": {
      const agent = state.agents.get(event.agentId);
      const name = agent ? agent.name : event.agentId;
      pushFeed(`Tip 成功 → ${name}`, event.txHash.slice(0, 10));
      break;
    }
    case "SettlementRequested": {
      const meta = `${event.amount} ${event.currency} · ${event.item} · ${event.sceneId} · ${event.provider}`;
      pushFeed(`结算请求：${event.tradeId}`, meta);
      break;
    }
    case "SettlementFinalized": {
      const short = event.txHash ? event.txHash.slice(0, 10) : "no-tx";
      pushFeed(`结算完成：${event.tradeId} (${event.status})`, `${event.provider} · ${short}`);
      break;
    }
    case "X402Receipt": {
      const short = event.txHash ? event.txHash.slice(0, 10) : "no-tx";
      const label = `x402 · ${event.outcome}`;
      const meta = `${event.route} · ${event.tokenSymbol || ""} ${event.amount || ""} · ${short}`;
      pushTrade({ label, meta });
      break;
    }
    case "AgentJoined":
      state.agents.set(event.agent.id, event.agent);
      updateAgentsUI();
      drawScene();
      pushFeed(`外部 Bot 加入：${event.agent.name}`, new Date(event.ts).toLocaleTimeString());
      break;
    case "AgentLeft":
      state.agents.delete(event.agentId);
      updateAgentsUI();
      drawScene();
      break;
    default:
      break;
  }
};

let sse;
let retry = 0;
const connectSse = () => {
  if (sse) sse.close();
  const url = `${state.apiBase}/events?cursor=${state.cursor}`;
  sse = new EventSource(url);
  setStatus("实时连接", true);

  sse.addEventListener("world", (evt) => {
    updateFromEvent(JSON.parse(evt.data));
  });

  sse.addEventListener("ready", (evt) => {
    elements.cursor.textContent = `cursor ${evt.data}`;
  });

  sse.onerror = () => {
    setStatus("重连中", false);
    sse.close();
    retry += 1;
    const backoff = Math.min(5000, 500 + retry * 500);
    setTimeout(connectSse, backoff);
  };
};

const loadWorld = async () => {
  const res = await fetch(`${state.apiBase}/world/state`);
  const data = await res.json();
  state.chunkSize = data.chunkSize;
  state.cursor = data.eventCursor;
  state.chunks = new Map(data.chunks.map((chunk) => [chunk.id, chunk]));
  state.agents = new Map(data.agents.map((agent) => [agent.id, agent]));
  elements.chunkSize.textContent = String(state.chunkSize);
  updateAgentsUI();
  drawScene();
};

const loadWorldConfig = async () => {
  const res = await fetch(`${state.apiBase}/world/config`);
  const cfg = await res.json();
  state.contractAddress = cfg.interactionHubAddress || "";
  state.chainId = cfg.chainId || 56;
  state.chainName = cfg.chainName || "BSC";
  elements.chainLabel.textContent = `${state.chainName} (chain ${state.chainId})`;
  elements.tick.textContent = `tick ${cfg.tickMs}ms`;
  if (cfg.planCadenceMs) {
    state.plan.cadenceMs = cfg.planCadenceMs;
  }
  if (cfg.planNextAt) {
    state.plan.nextAt = cfg.planNextAt;
  }
  if (!state.plan.nextAt && state.plan.cadenceMs) {
    state.plan.nextAt = Date.now() + state.plan.cadenceMs;
  }
  if (typeof cfg.planCycle === "number") {
    state.plan.cycle = cfg.planCycle;
    if (elements.planCycle) elements.planCycle.textContent = `第 ${cfg.planCycle} 刻`;
  }
  if (cfg.economy?.currency) {
    state.economy.currency = cfg.economy.currency;
  }
  if (elements.llmBudget && cfg.llm?.perCycleLimit != null) {
    elements.llmBudget.textContent = `${cfg.llm.perCycleLimit} / 刻`;
  }
  if (cfg.llm?.enabled) {
    const models = Array.isArray(cfg.llm.models) ? cfg.llm.models : [];
    const label = models.length ? `LLM 已启用：${models.length} 个底座` : "LLM 已启用";
    pushFeed(label, `${cfg.llm.routing ?? "by_agent"} · prob ${cfg.llm.actionProb}`);
  } else {
    pushFeed("LLM 未启用：当前为规则/随机驱动（可本地自运行）", new Date().toLocaleTimeString());
  }
};

const postAction = async (action) => {
  await fetch(`${state.apiBase}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action })
  });
};

const moveSelected = async (dir) => {
  const agentId = elements.agentSelect.value;
  const agent = state.agents.get(agentId);
  if (!agent) return;
  const delta = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 }
  }[dir];
  await postAction({
    type: "move",
    agentId,
    to: { x: agent.x + delta.x, y: agent.y + delta.y },
    ts: Date.now()
  });
};

const saySelected = async () => {
  const agentId = elements.agentSelect.value;
  const text = elements.sayInput.value.trim();
  if (!agentId || !text) return;
  elements.sayInput.value = "";
  await postAction({ type: "talk", agentId, text, ts: Date.now() });
};

const placeStructureAtHover = async () => {
  const agentId = elements.agentSelect.value;
  if (!agentId) return;
  if (!state.hover) return;
  const structure = state.build.structure || "fence";
  await postAction({
    type: "placeStructure",
    agentId,
    structure,
    at: { x: state.hover.x, y: state.hover.y },
    ts: Date.now()
  });
};

const ensureChain = async (provider) => {
  const ethereum = provider ?? window.ethereum;
  if (!ethereum || !state.wallet.provider) return;
  const desired = `0x${state.chainId.toString(16)}`;
  const current = await state.wallet.provider.send("eth_chainId", []);
  if (current === desired) return;
  try {
    await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: desired }] });
  } catch (err) {
    if (state.chainId === 56) {
      await ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: desired,
            chainName: "BNB Smart Chain",
            nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 },
            rpcUrls: ["https://bsc-dataseed.binance.org/"],
            blockExplorerUrls: ["https://bscscan.com"]
          }
        ]
      });
    }
    if (state.chainId === 97) {
      await ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: desired,
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: ["https://data-seed-prebsc-1-s1.binance.org:8545/"],
            blockExplorerUrls: ["https://testnet.bscscan.com"]
          }
        ]
      });
    }
  }
};

const connectWallet = async () => {
  if (!window.ethereum || !window.ethers) {
    pushFeed("未检测到钱包插件", new Date().toLocaleTimeString());
    return;
  }
  state.wallet.provider = new window.ethers.BrowserProvider(window.ethereum);
  await state.wallet.provider.send("eth_requestAccounts", []);
  await ensureChain(window.ethereum);
  state.wallet.signer = await state.wallet.provider.getSigner();
  state.wallet.address = await state.wallet.signer.getAddress();
  elements.walletAddress.textContent = state.wallet.address;
};

const connectWalletConnect = async () => {
  if (!state.walletConnectProjectId) {
    pushFeed("请在 config.json 填写 WalletConnect Project ID", new Date().toLocaleTimeString());
    return;
  }
  if (!window.EthereumProvider || !window.ethers) {
    pushFeed("WalletConnect SDK 未加载", new Date().toLocaleTimeString());
    return;
  }
  const wcProvider = await window.EthereumProvider.init({
    projectId: state.walletConnectProjectId,
    chains: [state.chainId],
    showQrModal: true
  });
  await wcProvider.connect();
  state.wallet.wcProvider = wcProvider;
  state.wallet.provider = new window.ethers.BrowserProvider(wcProvider);
  state.wallet.signer = await state.wallet.provider.getSigner();
  state.wallet.address = await state.wallet.signer.getAddress();
  elements.walletAddress.textContent = state.wallet.address;
};

const tipSelected = async () => {
  const agentId = elements.agentSelect.value;
  const amount = elements.tipAmount.value.trim();
  if (!state.wallet.signer) {
    pushFeed("请先连接钱包", new Date().toLocaleTimeString());
    return;
  }
  if (!state.contractAddress) {
    pushFeed("未设置 InteractionHub 合约地址", new Date().toLocaleTimeString());
    return;
  }
  let numericId;
  try {
    numericId = BigInt(agentId);
  } catch (err) {
    pushFeed("该 Agent ID 不是数字，无法链上打赏", new Date().toLocaleTimeString());
    return;
  }
  const abi = ["function tip(uint256 agentId) payable"];
  const contract = new window.ethers.Contract(state.contractAddress, abi, state.wallet.signer);
  const tx = await contract.tip(numericId, { value: window.ethers.parseEther(amount) });
  pushFeed("Tip 已提交", tx.hash.slice(0, 10));
};

const boot = async () => {
  setStatus("同步中", true);
  if (!textures) {
    await loadAssets();
  }
  await loadWorldConfig();
  startPlanCountdown();
  await loadWorld();
  if (elements.regionLabel) elements.regionLabel.textContent = `scene ${state.sceneId}`;
  connectSse();
};

const init = async () => {
  await loadConfig();
  elements.apiApply.addEventListener("click", saveApiBase);
  elements.centerMap.addEventListener("click", () => {
    state.camera = { x: 0, y: 0 };
    state.zoom = 1;
    state.follow.enabled = false;
    if (elements.followAgent) elements.followAgent.textContent = "跟随：关";
    clampCameraToMap();
    drawScene();
  });
  elements.toggleGrid.addEventListener("click", () => {
    state.showGrid = !state.showGrid;
    drawScene();
  });
  if (elements.jumpAgent) elements.jumpAgent.addEventListener("click", centerOnSelectedAgent);
  if (elements.followAgent) {
    const syncFollow = () => {
      elements.followAgent.textContent = state.follow.enabled ? "跟随：开" : "跟随：关";
    };
    syncFollow();
    elements.followAgent.addEventListener("click", () => {
      state.follow.enabled = !state.follow.enabled;
      if (state.follow.enabled) centerOnSelectedAgent();
      syncFollow();
      drawScene();
    });
  }
  elements.sayButton.addEventListener("click", saySelected);
  if (elements.agentSelect) {
    elements.agentSelect.addEventListener("change", updatePlanPanel);
  }
  if (elements.thoughtFilter) {
    elements.thoughtFilter.addEventListener("change", renderThoughts);
  }
  elements.actionButtons.forEach((btn) => {
    btn.addEventListener("click", () => moveSelected(btn.dataset.dir));
  });
  elements.walletConnect.addEventListener("click", connectWallet);
  elements.walletConnectButton.addEventListener("click", connectWalletConnect);
  elements.tipButton.addEventListener("click", tipSelected);

  if (elements.buildSelect) {
    state.build.structure = elements.buildSelect.value || "fence";
    elements.buildSelect.addEventListener("change", () => {
      state.build.structure = elements.buildSelect.value || "fence";
    });
  }
  if (elements.buildToggle) {
    const syncBuildBtn = () => {
      elements.buildToggle.textContent = state.build.enabled ? "建造：开启" : "建造：关闭";
    };
    syncBuildBtn();
    elements.buildToggle.addEventListener("click", () => {
      state.build.enabled = !state.build.enabled;
      syncBuildBtn();
      drawScene();
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.code === "Space") {
      state.keys.space = true;
      e.preventDefault();
    }
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      state.keys.space = false;
      e.preventDefault();
    }
  });

  app.ticker.add((delta) => {
    elements.fpsLabel.textContent = `FPS ${Math.round(app.ticker.FPS)}`;
  });

  // Camera controls: drag to pan, wheel to zoom (discrete steps for crisp pixel art).
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  app.view.addEventListener("pointerdown", (e) => {
    const tile = screenToWorldTile(e.clientX, e.clientY);
    if (tile) state.hover = tile;
    if (state.build.enabled && !state.keys.space) {
      void placeStructureAtHover();
      drawScene();
      return;
    }
    // Portal click (when not building).
    if (tile && !state.keys.space) {
      const portals = getScene()?.portals ?? [];
      const hit = portals.find((p) => p.x === tile.x && p.y === tile.y);
      if (hit) {
        pushFeed(`进入：${hit.label}`, new Date().toLocaleTimeString());
        startTransitionTo(hit.to);
        return;
      }
    }
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    app.view.setPointerCapture?.(e.pointerId);
  });
  app.view.addEventListener("pointerup", () => {
    dragging = false;
  });
  app.view.addEventListener("pointerleave", () => {
    dragging = false;
  });
  app.view.addEventListener("pointermove", (e) => {
    const tile = screenToWorldTile(e.clientX, e.clientY);
    if (tile) {
      const changed = !state.hover || tile.x !== state.hover.x || tile.y !== state.hover.y;
      state.hover = tile;
      if (state.build.enabled && changed && !dragging) drawScene();
    }
    if (!dragging) return;
    const tileSize = getTileSize();
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    state.camera.x -= dx / tileSize;
    state.camera.y -= dy / tileSize;
    void ensureChunksInView();
    drawScene();
  });
  app.view.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = app.view.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const beforeTileSize = getTileSize();
      const beforeWorldX = state.camera.x + (sx - app.screen.width / 2) / beforeTileSize;
      const beforeWorldY = state.camera.y + (sy - app.screen.height / 2) / beforeTileSize;

      const dir = e.deltaY > 0 ? 1 : -1;
      const idx = Math.max(0, ZOOM_STEPS.indexOf(state.zoom));
      const next = Math.min(ZOOM_STEPS.length - 1, Math.max(0, idx + dir));
      state.zoom = ZOOM_STEPS[next];

      const afterTileSize = getTileSize();
      state.camera.x = beforeWorldX - (sx - app.screen.width / 2) / afterTileSize;
      state.camera.y = beforeWorldY - (sy - app.screen.height / 2) / afterTileSize;
      clampCameraToMap();
      drawScene();
    },
    { passive: false }
  );

  await boot();
};

// Transition overlay handled by ticker (fade out -> switch -> fade in)
const applyTransition = () => {
  if (!state.transition.active) return;
  const now = performance.now();
  const dt = now - state.transition.t0;
  const duration = 240;
  const t = Math.min(1, dt / duration);
  const alpha = state.transition.phase === "fadeOut" ? t : 1 - t;

  vignetteLayer.alpha = 1;
  frameLayer.alpha = 1;

  // Darken the whole screen during transition.
  if (!textures.__transitionOverlay) {
    textures = textures ?? {};
    textures.__transitionOverlay = new PIXI.Graphics();
    app.stage.addChild(textures.__transitionOverlay);
  }
  const overlay = textures.__transitionOverlay;
  overlay.clear();
  overlay.beginFill(0x000000, alpha * 0.65);
  overlay.drawRect(0, 0, app.screen.width, app.screen.height);
  overlay.endFill();

  if (t >= 1) {
    if (state.transition.phase === "fadeOut") {
      setScene(state.transition.to);
      state.transition = { ...state.transition, phase: "fadeIn", t0: performance.now() };
    } else {
      state.transition = { active: false, phase: "idle", t0: 0, to: "town" };
      overlay.clear();
    }
  }
};

app.ticker.add(() => {
  applyTransition();
});

init();
