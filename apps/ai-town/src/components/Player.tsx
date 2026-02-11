import { Character } from './Character.tsx';
import { orientationDegrees } from '../../convex/util/geometry.ts';
import { characters } from '../../data/characters.ts';
import { toast } from 'react-toastify';
import { Player as ServerPlayer } from '../../convex/aiTown/player.ts';
import { GameId } from '../../convex/aiTown/ids.ts';
import { Id } from '../../convex/_generated/dataModel';
import { Location, locationFields, playerLocation } from '../../convex/aiTown/location.ts';
import { useHistoricalValue } from '../hooks/useHistoricalValue.ts';
import { PlayerDescription } from '../../convex/aiTown/playerDescription.ts';
import { WorldMap } from '../../convex/aiTown/worldMap.ts';
import { ServerGame } from '../hooks/serverGame.ts';

export type SelectElement = (element?: { kind: 'player'; id: GameId<'players'> }) => void;

const logged = new Set<string>();
const THINKING_HINT_BY_OPERATION: Record<string, string> = {
  agentDoSomething: '正在规划下一步',
  agentGenerateMessage: '正在组织语言',
  agentRememberConversation: '正在回顾记忆',
};

export const Player = ({
  game,
  isViewer,
  player,
  liveStatus,
  onClick,
  historicalTime,
}: {
  game: ServerGame;
  isViewer: boolean;
  player: ServerPlayer;
  liveStatus?: {
    speechText?: string;
    speechTs?: number;
    thoughtText?: string;
    thoughtTs?: number;
    fallbackReason?: string;
    fallbackTs?: number;
  };

  onClick: SelectElement;
  historicalTime?: number;
}) => {
  const playerCharacter = game.playerDescriptions.get(player.id)?.character;
  if (!playerCharacter) {
    throw new Error(`Player ${player.id} has no character`);
  }
  const character = characters.find((c) => c.name === playerCharacter);

  const locationBuffer = game.world.historicalLocations?.get(player.id);
  const historicalLocation = useHistoricalValue<Location>(
    locationFields,
    historicalTime,
    playerLocation(player),
    locationBuffer,
  );
  if (!character) {
    if (!logged.has(playerCharacter)) {
      logged.add(playerCharacter);
      toast.error(`Unknown character ${playerCharacter}`);
    }
    return null;
  }

  if (!historicalLocation) {
    return null;
  }

  const matchedAgent = [...game.world.agents.values()].find((a) => a.playerId === player.id);
  const isSpeaking = !![...game.world.conversations.values()].find(
    (c) => c.isTyping?.playerId === player.id,
  );
  const isThinking =
    !isSpeaking &&
    !!matchedAgent?.inProgressOperation;
  const showRecentSpeech =
    !!liveStatus?.speechTs && Date.now() - liveStatus.speechTs < 6_000;
  const showRecentThought =
    !!liveStatus?.thoughtTs && Date.now() - liveStatus.thoughtTs < 6_000;
  const shouldShowSpeech = isSpeaking || showRecentSpeech;
  const shouldShowThought = !shouldShowSpeech && (isThinking || showRecentThought);
  const thinkingOperationName = matchedAgent?.inProgressOperation?.name;
  const recentFallbackReason =
    liveStatus?.fallbackReason &&
    liveStatus?.fallbackTs &&
    Date.now() - liveStatus.fallbackTs < 45_000
      ? liveStatus.fallbackReason
      : undefined;
  const thoughtText = shouldShowThought
    ? liveStatus?.thoughtText?.trim() ||
      recentFallbackReason ||
      THINKING_HINT_BY_OPERATION[thinkingOperationName ?? ''] ||
      '思考中...'
    : undefined;
  const speechText = shouldShowSpeech ? liveStatus?.speechText?.trim() || '正在对话...' : undefined;
  const tileDim = game.worldMap.tileDim;
  const historicalFacing = { dx: historicalLocation.dx, dy: historicalLocation.dy };
  return (
    <>
      <Character
        x={historicalLocation.x * tileDim + tileDim / 2}
        y={historicalLocation.y * tileDim + tileDim / 2}
        orientation={orientationDegrees(historicalFacing)}
        isMoving={historicalLocation.speed > 0}
        isThinking={shouldShowThought}
        isSpeaking={shouldShowSpeech}
        thoughtText={thoughtText}
        speechText={speechText}
        emoji={
          player.activity && player.activity.until > (historicalTime ?? Date.now())
            ? player.activity?.emoji
            : undefined
        }
        isViewer={isViewer}
        textureUrl={character.textureUrl}
        spritesheetData={character.spritesheetData}
        speed={character.speed}
        visualScale={character.renderScale ?? 1.35}
        onClick={() => {
          onClick({ kind: 'player', id: player.id });
        }}
      />
    </>
  );
};
