import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';
import closeImg from '../../assets/close.svg';
import { SelectElement } from './Player';
import { Messages } from './Messages';
import { toastOnError } from '../toasts';
import { useSendInput } from '../hooks/sendInput';
import { Player } from '../../convex/aiTown/player';
import { GameId } from '../../convex/aiTown/ids';
import { ServerGame } from '../hooks/serverGame';

const fmtHistoryTs = (ts?: number) => {
  if (!ts) return '--:--:--';
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
};

const summarizeTimelineItem = (item: any): string => {
  if (!item) return '空事件';
  if (item.kind === 'trade') {
    const trade = item.payload ?? {};
    return `💱 ${trade.item ?? '物品'} x${trade.quantity ?? 1} · ${trade.total ?? 0} ${trade.currency ?? 'CTZ'}（${trade.kind ?? '交易'}）`;
  }

  const payload = item.payload ?? {};
  switch (item.type) {
    case 'AgentThought':
      return `💭 ${String(payload.thought ?? '').trim() || '...'} `;
    case 'AgentSpoke':
      return `💬 ${String(payload.text ?? '').trim() || '（空消息）'}`;
    case 'LeisureActivity':
      return `🌴 ${String(payload.activity ?? '休闲活动')}`;
    case 'RelationChanged':
      return `❤️ 关系 -> ${String(payload.targetId ?? 'unknown')}（${String(payload.status ?? 'updated')}）`;
    case 'BalanceChanged':
      return `💰 ${Number(payload.delta ?? 0) >= 0 ? '+' : ''}${Number(payload.delta ?? 0)} ${String(payload.currency ?? 'CTZ')}（${String(payload.reason ?? '更新')}）`;
    case 'TradeExecuted':
      return `💱 ${String(payload.kind ?? '交易')} ${String(payload.item ?? '')} x${Number(payload.quantity ?? 1)}`;
    case 'AgentBrainError':
      return `⚠️ 决策错误：${String(payload.phase ?? 'unknown')}`;
    case 'AgentBrainFallback':
      return `↩️ 决策降级：${String(payload.phase ?? 'unknown')}`;
    case 'AgentOperationFallback':
      return `↩️ 操作降级：${String(payload.phase ?? 'unknown')}`;
    case 'BridgeApplyError':
      return `⚠️ Bridge 应用错误：${String(payload.eventType ?? 'unknown')}`;
    default:
      return `${String(item.type ?? 'event')} ${payload.phase ? `(${String(payload.phase)})` : ''}`;
  }
};

export default function PlayerDetails({
  worldId,
  engineId,
  game,
  playerId,
  setSelectedElement,
  scrollViewRef,
}: {
  worldId: Id<'worlds'>;
  engineId: Id<'engines'>;
  game: ServerGame;
  playerId?: GameId<'players'>;
  setSelectedElement: SelectElement;
  scrollViewRef: React.RefObject<HTMLDivElement>;
}) {
  const humanTokenIdentifier = useQuery(api.world.userStatus, { worldId });

  const players = [...game.world.players.values()];
  const humanPlayer = players.find((p) => p.human === humanTokenIdentifier);
  const humanConversation = humanPlayer ? game.world.playerConversation(humanPlayer) : undefined;
  // Always select the other player if we're in a conversation with them.
  if (humanPlayer && humanConversation) {
    const otherPlayerIds = [...humanConversation.participants.keys()].filter(
      (p) => p !== humanPlayer.id,
    );
    playerId = otherPlayerIds[0];
  }

  const player = playerId && game.world.players.get(playerId);
  const playerConversation = player && game.world.playerConversation(player);

  const previousConversation = useQuery(
    api.world.previousConversation,
    playerId ? { worldId, playerId } : 'skip',
  );
  const observerFeed = useQuery(
    (api as any)['clawtizen/dashboard'].agentObserverFeed,
    playerId ? ({ worldId, playerId, limit: 40 } as any) : 'skip',
  ) as any;

  const playerDescription = playerId && game.playerDescriptions.get(playerId);

  const startConversation = useSendInput(engineId, 'startConversation');
  const acceptInvite = useSendInput(engineId, 'acceptInvite');
  const rejectInvite = useSendInput(engineId, 'rejectInvite');
  const leaveConversation = useSendInput(engineId, 'leaveConversation');

  if (!playerId) {
    return <div className="town-empty-state">请选择一位角色，查看对话、关系和运行历史。</div>;
  }
  if (!player) {
    return null;
  }
  const isMe = humanPlayer && player.id === humanPlayer.id;
  const canInvite = !isMe && !playerConversation && humanPlayer && !humanConversation;
  const sameConversation =
    !isMe &&
    humanPlayer &&
    humanConversation &&
    playerConversation &&
    humanConversation.id === playerConversation.id;

  const humanStatus =
    humanPlayer && humanConversation && humanConversation.participants.get(humanPlayer.id)?.status;
  const playerStatus = playerConversation && playerConversation.participants.get(playerId)?.status;

  const haveInvite = sameConversation && humanStatus?.kind === 'invited';
  const waitingForAccept =
    sameConversation && playerConversation.participants.get(playerId)?.status.kind === 'invited';
  const waitingForNearby =
    sameConversation && playerStatus?.kind === 'walkingOver' && humanStatus?.kind === 'walkingOver';

  const inConversationWithMe =
    sameConversation &&
    playerStatus?.kind === 'participating' &&
    humanStatus?.kind === 'participating';

  const onStartConversation = async () => {
    if (!humanPlayer || !playerId) {
      return;
    }
    console.log(`Starting conversation`);
    await toastOnError(startConversation({ playerId: humanPlayer.id, invitee: playerId }));
  };
  const onAcceptInvite = async () => {
    if (!humanPlayer || !humanConversation || !playerId) {
      return;
    }
    await toastOnError(
      acceptInvite({
        playerId: humanPlayer.id,
        conversationId: humanConversation.id,
      }),
    );
  };
  const onRejectInvite = async () => {
    if (!humanPlayer || !humanConversation) {
      return;
    }
    await toastOnError(
      rejectInvite({
        playerId: humanPlayer.id,
        conversationId: humanConversation.id,
      }),
    );
  };
  const onLeaveConversation = async () => {
    if (!humanPlayer || !inConversationWithMe || !humanConversation) {
      return;
    }
    await toastOnError(
      leaveConversation({
        playerId: humanPlayer.id,
        conversationId: humanConversation.id,
      }),
    );
  };
  // const pendingSuffix = (inputName: string) =>
  //   [...inflightInputs.values()].find((i) => i.name === inputName) ? ' opacity-50' : '';

  const pendingSuffix = (s: string) => '';
  return (
    <>
      <div className="flex gap-4">
        <div className="box w-3/4 sm:w-full mr-auto">
          <h2 className="bn-card-header p-2 font-display text-2xl sm:text-4xl tracking-wider shadow-solid text-center">
            {playerDescription?.name}
          </h2>
        </div>
        <a
          className="button text-white shadow-solid text-2xl cursor-pointer pointer-events-auto"
          onClick={() => setSelectedElement(undefined)}
        >
          <h2 className="h-full bn-btn-inner">
            <img className="w-4 h-4 sm:w-5 sm:h-5" src={closeImg} alt="Close" />
          </h2>
        </a>
      </div>
      {canInvite && (
        <a
          className={
            'mt-6 button text-white shadow-solid text-xl cursor-pointer pointer-events-auto' +
            pendingSuffix('startConversation')
          }
          onClick={onStartConversation}
        >
          <div className="h-full bn-btn-inner text-center">
            <span>发起对话</span>
          </div>
        </a>
      )}
      {waitingForAccept && (
        <a className="mt-6 button text-white shadow-solid text-xl cursor-pointer pointer-events-auto opacity-50">
          <div className="h-full bn-btn-inner text-center">
            <span>等待对方接受...</span>
          </div>
        </a>
      )}
      {waitingForNearby && (
        <a className="mt-6 button text-white shadow-solid text-xl cursor-pointer pointer-events-auto opacity-50">
          <div className="h-full bn-btn-inner text-center">
            <span>正在靠近...</span>
          </div>
        </a>
      )}
      {inConversationWithMe && (
        <a
          className={
            'mt-6 button text-white shadow-solid text-xl cursor-pointer pointer-events-auto' +
            pendingSuffix('leaveConversation')
          }
          onClick={onLeaveConversation}
        >
          <div className="h-full bn-btn-inner text-center">
            <span>结束对话</span>
          </div>
        </a>
      )}
      {haveInvite && (
        <>
          <a
            className={
              'mt-6 button text-white shadow-solid text-xl cursor-pointer pointer-events-auto' +
              pendingSuffix('acceptInvite')
            }
            onClick={onAcceptInvite}
          >
            <div className="h-full bn-btn-inner text-center">
              <span>接受</span>
            </div>
          </a>
          <a
            className={
              'mt-6 button text-white shadow-solid text-xl cursor-pointer pointer-events-auto' +
              pendingSuffix('rejectInvite')
            }
            onClick={onRejectInvite}
          >
            <div className="h-full bn-btn-inner text-center">
              <span>拒绝</span>
            </div>
          </a>
        </>
      )}
      {!playerConversation && player.activity && player.activity.until > Date.now() && (
        <div className="box flex-grow mt-6">
          <h2 className="bn-card-header text-base sm:text-lg text-center">
            {player.activity.description}
          </h2>
        </div>
      )}
      <div className="desc my-6">
        <p className="leading-tight p-4 text-base sm:text-sm">
          {!isMe && playerDescription?.description}
          {isMe && <i>这是你！</i>}
          {!isMe && inConversationWithMe && (
            <>
              <br />
              <br />(<i>正在和你对话！</i>)
            </>
          )}
        </p>
      </div>
      {!isMe && playerConversation && playerStatus?.kind === 'participating' && (
        <Messages
          worldId={worldId}
          engineId={engineId}
          inConversationWithMe={inConversationWithMe ?? false}
          conversation={{ kind: 'active', doc: playerConversation }}
          humanPlayer={humanPlayer}
          scrollViewRef={scrollViewRef}
        />
      )}
      {!playerConversation && previousConversation && (
        <>
          <div className="box flex-grow">
            <h2 className="bg-brown-700 text-lg text-center">历史对话</h2>
          </div>
          <Messages
            worldId={worldId}
            engineId={engineId}
            inConversationWithMe={false}
            conversation={{ kind: 'archived', doc: previousConversation }}
            humanPlayer={humanPlayer}
            scrollViewRef={scrollViewRef}
          />
        </>
      )}
      {!isMe && (
        <div className="mt-6 box p-3">
          <h2 className="text-lg font-semibold">观察时间线</h2>
          {!observerFeed && <p className="mt-2 text-sm opacity-80">正在加载历史...</p>}
          {observerFeed && (
            <>
              <div className="mt-2 text-xs sm:text-sm leading-6">
                <div>
                  角色：{observerFeed.agent?.name ?? playerDescription?.name ?? playerId}
                </div>
                <div>
                  余额：{Number(observerFeed.agent?.balance ?? 0).toFixed(2)} CTZ · 工资：{' '}
                  {Number(observerFeed.agent?.wage ?? 0).toFixed(2)}
                </div>
                <div>
                  心情/体力/饥饿：{observerFeed.agent?.stats?.mood ?? '-'} /{' '}
                  {observerFeed.agent?.stats?.energy ?? '-'} /{' '}
                  {observerFeed.agent?.stats?.hunger ?? '-'}
                </div>
                <div>规划轮次：{observerFeed.agent?.planCycle ?? 0}</div>
              </div>
              <div className="mt-3 max-h-64 overflow-y-auto space-y-2 text-xs sm:text-sm">
                {(observerFeed.timeline ?? []).length === 0 && (
                  <div className="opacity-70">暂无历史事件。</div>
                )}
                {(observerFeed.timeline ?? []).slice(0, 30).map((item: any, index: number) => (
                  <div
                    className="rounded bn-item town-feed-item px-2 py-2"
                    key={`${item.traceId ?? item.ts}-${index}`}
                  >
                    <div className="flex justify-between gap-2">
                      <span className="opacity-80">{item.type}</span>
                      <span className="opacity-70">{fmtHistoryTs(item.ts)}</span>
                    </div>
                    <div className="mt-1 leading-5">{summarizeTimelineItem(item)}</div>
                    {item.traceId && (
                      <div className="mt-1 opacity-60 text-[10px] break-all">追踪ID: {String(item.traceId)}</div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
