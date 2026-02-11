# Clawtizen

Clawtizen 是一个 AI 小镇世界控制台项目。  
仓库包含前端控制台、世界模拟后端、共享类型包和链上身份合约源码。

## 功能概览

- 实时地图与多场景视图（主城/咖啡馆/交易所）
- Agent 状态、思考流、事件流、经济流可视化
- 钱包连接与链上交互入口（MetaMask / WalletConnect）
- `x402` 相关支付/经济对接位
- `bap578` 护照元数据与身份合约入口

## 仓库结构

- `apps/web`：Web 控制台前端与静态资源
- `apps/ai-town`：世界模拟前端 + Convex 逻辑（主应用）
- `apps/worker`：事件桥接、支付与世界状态服务
- `packages/shared`：跨应用共享类型/常量
- `contracts/contracts/AgentPassport.sol`：Agent 护照合约（BAP-578 相关身份层）
- `contracts/contracts/InteractionHub.sol`：交互/业务接口合约
- `apps/web/public/passports/agent-1.json`：`bap578.v1` 示例元数据

## 本地运行（示例）

```bash
cd apps/web
npm install
npm run dev
```

默认页面会读取 `apps/web/public/config.json`，其中 `apiBase` 默认是 `http://localhost:4000`。

## 关于 x402 与 bap578

- `x402`：当前仓库包含前端展示与接口对接位置，便于后续接入实际结算服务。
- `bap578`：包含护照元数据结构示例与对应合约源码，可用于身份层扩展。
