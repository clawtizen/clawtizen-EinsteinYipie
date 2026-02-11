import { useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { Id } from '../../convex/_generated/dataModel';

const fmtTs = (ts: number) => {
  if (!ts) return '-';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const fmtNum = (value: number, digits = 2) => {
  if (!Number.isFinite(value)) return '0';
  return value.toLocaleString(undefined, {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
};

export default function EconomyPanel({ worldId }: { worldId: Id<'worlds'> }) {
  const snapshot = useQuery(
    (api as any)['clawtizen/dashboard'].economySnapshot,
    { worldId } as any,
  ) as any;

  return (
    <div className="mt-6 box town-economy-card p-3 sm:p-4">
      <h3 className="font-display text-xl tracking-wide town-section-title p-2 -m-3 sm:-m-4 sm:p-3">
        小镇经济
      </h3>
      {!snapshot && <p className="mt-2 text-sm opacity-80">正在加载经济数据...</p>}
      {snapshot && (
        <>
          <div className="mt-3 text-sm leading-6">
            <div>
              金库余额：{fmtNum(snapshot.treasury.balance)} {snapshot.treasury.currency}
            </div>
            <div>
              结算资产：{snapshot.settlementConfig.settlementAsset}（1{' '}
              {snapshot.settlementConfig.settlementAsset} ={' '}
              {fmtNum(snapshot.settlementConfig.ctzPerSettlementUnit, 4)} CTZ）
            </div>
            <div>小镇钱包：{snapshot.treasury.chainWallet || '未配置'}</div>
          </div>

          <div className="mt-4">
            <h4 className="text-sm font-semibold uppercase tracking-wide opacity-90">最近交易</h4>
            <div className="mt-2 space-y-2 text-xs sm:text-sm">
              {snapshot.recentTrades.length === 0 && <div className="opacity-70">暂无交易。</div>}
              {snapshot.recentTrades.slice(0, 6).map((trade: any) => (
                <div className="rounded bn-item town-feed-item px-2 py-2" key={trade.tradeId}>
                  <div className="flex justify-between">
                    <span>
                      {trade.payerName} → {trade.payeeName}
                    </span>
                    <span>{fmtTs(trade.updatedAt)}</span>
                  </div>
                  <div className="mt-1">
                    {trade.item} x{trade.quantity} · {fmtNum(trade.total)} {trade.currency}
                  </div>
                  <div className="opacity-80">
                    x402 等价：{fmtNum(trade.settlementAmount, trade.settlementAsset === 'BNB' ? 8 : 6)}{' '}
                    {trade.settlementAsset}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
