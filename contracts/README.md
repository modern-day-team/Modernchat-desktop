# contracts/ — 主仓库契约金样本同步副本

本目录的 `ws-frames.json` 是主仓库（Modernchat-new）`contracts/ws-frames.json` 的**同步副本**，供 `src/core/network/ws.test.ts` 直接消费，断言桌面端 WS 帧解析口径与主仓库一致。

- **禁止直接修改本副本**：改契约一律先改主仓库（`docs/backend/后端需求规格.md` → 金样本 → `proto.ts`），再复制过来；
- `ws-frames.sha256` 是副本的 LF 归一化 SHA-256 指纹，CI（`scripts/check-contracts.mjs`）用它校验副本未被本地手改——改副本不改指纹会挂 CI；
- **当前同步版本**：主仓库 `2026-12-15` 版（含 `message_agent`、`e2ee_state`、`agent.invoke/cancel/approve` 与 `agent_start/delta/end/error/tool_call/approval`），指纹 `726df61043cce1235072247184c89bff08c6149ae89d23ee6b93d5f08a4beadd`；
- 同步步骤：复制主仓库 `contracts/ws-frames.json` 到本目录 → 用主仓库 `contracts/README.md` 中的指纹生成命令重算 `ws-frames.sha256` → 提交。注意 `serverToClient` 的键名是语义名，`message_agent` 的 `type` 仍是 `message`，测试应按 `frame.type` 断言；

契约总览与跨端能力矩阵见主仓库 `docs/architecture/项目组架构与集成.md`。
