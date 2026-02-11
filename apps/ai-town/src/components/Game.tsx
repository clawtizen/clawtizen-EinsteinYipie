import { useRef, useState } from 'react';
import PixiGame, { ViewportControls } from './PixiGame.tsx';
import { useElementSize } from 'usehooks-ts';
import { Stage } from '@pixi/react';
import { ConvexProvider, useConvex, useQuery } from 'convex/react';
import PlayerDetails from './PlayerDetails.tsx';
import { api } from '../../convex/_generated/api';
import { useWorldHeartbeat } from '../hooks/useWorldHeartbeat.ts';
import { useHistoricalTime } from '../hooks/useHistoricalTime.ts';
import { DebugTimeManager } from './DebugTimeManager.tsx';
import { GameId } from '../../convex/aiTown/ids.ts';
import { useServerGame } from '../hooks/serverGame.ts';
import EconomyPanel from './EconomyPanel.tsx';

export const SHOW_DEBUG_UI = !!import.meta.env.VITE_SHOW_DEBUG_UI;

export default function Game() {
  const convex = useConvex();
  const [selectedElement, setSelectedElement] = useState<{
    kind: 'player';
    id: GameId<'players'>;
  }>();
  const [viewportControls, setViewportControls] = useState<ViewportControls | null>(null);
  const [gameWrapperRef, { width, height }] = useElementSize();

  const worldStatus = useQuery(api.world.defaultWorldStatus);
  const worldId = worldStatus?.worldId;
  const engineId = worldStatus?.engineId;

  const game = useServerGame(worldId);

  // Send a periodic heartbeat to our world to keep it alive.
  useWorldHeartbeat();

  const worldState = useQuery(api.world.worldState, worldId ? { worldId } : 'skip');
  const { historicalTime, timeManager } = useHistoricalTime(worldState?.engine);

  const scrollViewRef = useRef<HTMLDivElement | null>(null);

  if (!worldId || !engineId || !game) {
    return null;
  }
  return (
    <>
      {SHOW_DEBUG_UI && <DebugTimeManager timeManager={timeManager} width={200} height={100} />}
      <div className="mx-auto w-full grid grid-rows-[280px_1fr] lg:grid-rows-[1fr] lg:grid-cols-[minmax(0,1fr)_370px] max-w-[1360px] min-h-[520px] lg:h-[64vh] lg:max-h-[780px] game-frame town-stage">
        {/* Game area */}
        <div className="relative overflow-hidden bg-brown-900" ref={gameWrapperRef}>
          <div className="absolute left-3 top-3 z-10 flex gap-2 pointer-events-auto">
            <button
              className="town-map-control rounded px-3 py-1 text-xs"
              onClick={() => viewportControls?.fitToWorld()}
              type="button"
            >
              全景
            </button>
            <button
              className="town-map-control rounded px-3 py-1 text-xs"
              onClick={() => viewportControls?.zoomIn()}
              type="button"
            >
              放大
            </button>
            <button
              className="town-map-control rounded px-3 py-1 text-xs"
              onClick={() => viewportControls?.zoomOut()}
              type="button"
            >
              缩小
            </button>
            <button
              className="town-map-control rounded px-3 py-1 text-xs"
              onClick={() => viewportControls?.centerOnPlayer()}
              type="button"
            >
              回到我
            </button>
          </div>
          <div className="absolute inset-0">
            <div className="w-full h-full">
              <Stage width={width} height={height} options={{ backgroundColor: 0x7ab5ff }}>
                {/* Re-propagate context because contexts are not shared between renderers.
https://github.com/michalochman/react-pixi-fiber/issues/145#issuecomment-531549215 */}
                <ConvexProvider client={convex}>
                  <PixiGame
                    game={game}
                    worldId={worldId}
                    engineId={engineId}
                    width={width}
                    height={height}
                    historicalTime={historicalTime}
                    setSelectedElement={setSelectedElement}
                    onViewportReady={setViewportControls}
                  />
                </ConvexProvider>
              </Stage>
            </div>
          </div>
        </div>
        {/* Right column area */}
        <div
          className="town-side-panel flex flex-col overflow-y-auto shrink-0 px-4 py-5 sm:px-6"
          ref={scrollViewRef}
        >
          <div className="town-side-intro mb-4">
            <p className="town-side-kicker">Observer Panel</p>
            <h2>点击地图角色可查看对话与运行历史。</h2>
          </div>
          <PlayerDetails
            worldId={worldId}
            engineId={engineId}
            game={game}
            playerId={selectedElement?.id}
            setSelectedElement={setSelectedElement}
            scrollViewRef={scrollViewRef}
          />
          <EconomyPanel worldId={worldId} />
        </div>
      </div>
    </>
  );
}
