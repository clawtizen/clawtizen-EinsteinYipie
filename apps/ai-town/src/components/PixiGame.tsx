import * as PIXI from 'pixi.js';
import { useApp } from '@pixi/react';
import { Player, SelectElement } from './Player.tsx';
import { useEffect, useRef, useState } from 'react';
import { PixiStaticMap } from './PixiStaticMap.tsx';
import PixiViewport from './PixiViewport.tsx';
import { Viewport } from 'pixi-viewport';
import { Id } from '../../convex/_generated/dataModel';
import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api.js';
import { useSendInput } from '../hooks/sendInput.ts';
import { toastOnError } from '../toasts.ts';
import { DebugPath } from './DebugPath.tsx';
import { PositionIndicator } from './PositionIndicator.tsx';
import { SHOW_DEBUG_UI } from './Game.tsx';
import { ServerGame } from '../hooks/serverGame.ts';

export type ViewportControls = {
  fitToWorld: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  centerOnPlayer: () => void;
};

export const PixiGame = (props: {
  worldId: Id<'worlds'>;
  engineId: Id<'engines'>;
  game: ServerGame;
  historicalTime: number | undefined;
  width: number;
  height: number;
  setSelectedElement: SelectElement;
  onViewportReady?: (controls: ViewportControls) => void;
}) => {
  // PIXI setup.
  const pixiApp = useApp();
  const viewportRef = useRef<Viewport | undefined>();

  const humanTokenIdentifier = useQuery(api.world.userStatus, { worldId: props.worldId }) ?? null;
  const humanPlayerId = [...props.game.world.players.values()].find(
    (p) => p.human === humanTokenIdentifier,
  )?.id;

  const moveTo = useSendInput(props.engineId, 'moveTo');
  const liveStatusMap = useQuery(
    (api as any)['clawtizen/dashboard'].agentStatusMap,
    { worldId: props.worldId } as any,
  ) as
    | Record<
        string,
        {
          speechText?: string;
          speechTs?: number;
          thoughtText?: string;
          thoughtTs?: number;
          fallbackReason?: string;
          fallbackTs?: number;
        }
      >
    | undefined;

  // Interaction for clicking on the world to navigate.
  const dragStart = useRef<{ screenX: number; screenY: number } | null>(null);
  const onMapPointerDown = (e: any) => {
    // https://pixijs.download/dev/docs/PIXI.FederatedPointerEvent.html
    dragStart.current = { screenX: e.global.x, screenY: e.global.y };
  };

  const [lastDestination, setLastDestination] = useState<{
    x: number;
    y: number;
    t: number;
  } | null>(null);
  const onMapPointerUp = async (e: any) => {
    if (dragStart.current) {
      const { screenX, screenY } = dragStart.current;
      dragStart.current = null;
      const [dx, dy] = [screenX - e.global.x, screenY - e.global.y];
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > 10) {
        console.log(`Skipping navigation on drag event (${dist}px)`);
        return;
      }
    }
    if (!humanPlayerId) {
      return;
    }
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const gameSpacePx = viewport.toWorld(e.global.x, e.global.y);
    const tileDim = props.game.worldMap.tileDim;
    const gameSpaceTiles = {
      x: gameSpacePx.x / tileDim,
      y: gameSpacePx.y / tileDim,
    };
    setLastDestination({ t: Date.now(), ...gameSpaceTiles });
    const roundedTiles = {
      x: Math.floor(gameSpaceTiles.x),
      y: Math.floor(gameSpaceTiles.y),
    };
    console.log(`Moving to ${JSON.stringify(roundedTiles)}`);
    await toastOnError(moveTo({ playerId: humanPlayerId, destination: roundedTiles }));
  };
  const { width, height, tileDim } = props.game.worldMap;
  const players = [...props.game.world.players.values()];

  // Zoom on the user’s avatar when it is created
  useEffect(() => {
    if (!viewportRef.current || humanPlayerId === undefined) return;

    const humanPlayer = props.game.world.players.get(humanPlayerId)!;
    viewportRef.current.animate({
      position: new PIXI.Point(humanPlayer.position.x * tileDim, humanPlayer.position.y * tileDim),
      scale: 1.5,
    });
  }, [humanPlayerId]);

  useEffect(() => {
    if (!props.onViewportReady) return;
    const tileDim = props.game.worldMap.tileDim;
    const worldWidthPx = props.game.worldMap.width * tileDim;
    const worldHeightPx = props.game.worldMap.height * tileDim;
    const fitScale = Math.min(
      props.width / Math.max(1, worldWidthPx),
      props.height / Math.max(1, worldHeightPx),
    );
    props.onViewportReady({
      fitToWorld: () => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        viewport.animate({
          position: new PIXI.Point(worldWidthPx / 2, worldHeightPx / 2),
          scale: fitScale,
          time: 200,
        });
      },
      zoomIn: () => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        const next = Math.min(viewport.scale.x * 1.2, viewport.scale.x + 1.2);
        viewport.setZoom(next, true);
      },
      zoomOut: () => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        const next = Math.max(viewport.scale.x / 1.2, fitScale * 0.9);
        viewport.setZoom(next, true);
      },
      centerOnPlayer: () => {
        const viewport = viewportRef.current;
        if (!viewport || humanPlayerId === undefined) return;
        const humanPlayer = props.game.world.players.get(humanPlayerId);
        if (!humanPlayer) return;
        viewport.animate({
          position: new PIXI.Point(humanPlayer.position.x * tileDim, humanPlayer.position.y * tileDim),
          time: 200,
        });
      },
    });
  }, [
    humanPlayerId,
    props.game,
    props.height,
    props.onViewportReady,
    props.width,
  ]);

  return (
    <PixiViewport
      app={pixiApp}
      screenWidth={props.width}
      screenHeight={props.height}
      worldWidth={width * tileDim}
      worldHeight={height * tileDim}
      viewportRef={viewportRef}
    >
      <PixiStaticMap
        map={props.game.worldMap}
        onpointerup={onMapPointerUp}
        onpointerdown={onMapPointerDown}
      />
      {players.map(
        (p) =>
          // Only show the path for the human player in non-debug mode.
          (SHOW_DEBUG_UI || p.id === humanPlayerId) && (
            <DebugPath key={`path-${p.id}`} player={p} tileDim={tileDim} />
          ),
      )}
      {lastDestination && <PositionIndicator destination={lastDestination} tileDim={tileDim} />}
      {players.map((p) => (
        <Player
          key={`player-${p.id}`}
          game={props.game}
          player={p}
          isViewer={p.id === humanPlayerId}
          liveStatus={liveStatusMap?.[p.id]}
          onClick={props.setSelectedElement}
          historicalTime={props.historicalTime}
        />
      ))}
    </PixiViewport>
  );
};
export default PixiGame;
