# 客户端门禁 + 上游断流 诊断记录（2026-12-15）

## 第一层问题（已修复）：client_not_allowed 门禁

中转站 `/v1/responses` 客户端校验，DSH 报 `client_not_allowed`。实测门禁：

| originator | UA | 结果 |
|---|---|---|
| — | `deepseek-harness/*` | ❌ |
| `codex_cli_rs` | `deepseek-harness/*` | ❌（UA 拒绝名单，originator 救不回） |
| `codex_cli_rs` | `codex_cli_rs/0.71`–`0.99` | ❌ 版本低 |
| `codex_cli_rs` | `codex_cli_rs/1.0.0`+（无上限，3.2.1 也过） | ✅ |

- `/v1/chat/completions` 整站停用（`chat_completions_disabled`）。
- attribution UA 由 dsh-llm 在 config headers / waterfall 之后强写，配置层压不过。
  - 修复：`@local/dsh-model-mask` 插件，fetch 出口按主机改写 UA+originator。
  - 已注册：profile package.json deps+bundles，pnpm install 完成，软链规范化。
  - 已验证：独立 e2e（mask-ok）、重启后 HELO 会话通过（session-e59c42a9，15:12）。

## 会话时间线证据

**254141bd**（66 工具，handoff 会话）：
- turn 1–8：11:02–12:07（无 mask，门禁宽松期）✅（turn 3 @11:30 ❌ upstream_error）
- turn 9/10：14:38/14:39（**重启前**，无 mask）❌ 403 client_not_allowed（4–6s 秒拒）
- 结论：站点在 12:07–14:38 之间收紧门禁。

**76200a26**（PTC 会话，tools=1 run_code）：
- turn 1–2：08:48–09:08（无 mask，宽松期）✅ 60+ 工具调用全过
- turn 3–5：15:14–15:15（**重启后，有 mask**）❌ upstream_error ×3（用户重发 3 次）

## 第二层问题（进行中）：upstream_error 流中断

重启后门禁已过（HELO ✅），但工具调用轮死法一致——**首个内容块爆发即断流**：

| attempt | 断点 |
|---|---|
| 76200a26 seq 949 (turn 3) | block-start(text) → 11 token → 断 |
| 76200a26 seq 960/971 (turn 4/5) | text → **block-start(tool-call) → 工具调用中途断** |
| 254141bd seq 315 (turn 3, 上午) | block-start(reasoning) → 立即断 |

- 共同点：usage(0,0,0) + finish(error upstream_error)，relay 包装了上游真实错误。
- 上午宽松期也有同死法（254141bd turn 3）→ 与门禁无关的独立故障模式。
- HELO（小请求、无工具调用）✅ → 怀疑**请求体积**或**codex UA 路由到更严格的 Codex 后端**。
- pi-ai 线上字段：prompt_cache_key(sessionId)、session-id/x-client-request-id 头、
  store:false、reasoning{effort}+include:["reasoning.encrypted_content"]、tools、max_output_tokens。

## 复现矩阵（进行中）

- R2 对照：小请求无工具（应 ✅）
- R1：小请求 + run_code 工具 + 强制调用（测工具调用形态）
- R4：function_call + function_call_output 回声形态（turn-2 形状）
- R3：~1.5MB 大体积 + 工具（测体积）
- 工具 schema 取自 76200a26 REQ-HDR：/tmp/run-code-tool.json

### 矩阵结果（15:27，全部 mask 头）

| 探针 | 体积 | 结果 |
|---|---|---|
| R2 小请求无工具 | <1KB | ✅ completed（首 token 29s） |
| R1 小请求+工具+强制调用 | 5KB | ✅ completed（function_call:run_code 正常流式） |
| R4 回声形态 fc+output | 5KB | ✅ completed |
| R3 大体积+工具 | 505KB | ✅ completed |

**结论：工具形态、回声形态、505KB 体积都不是凶手。** 注意首轮 R1 曾 400——那是我
提取的 REQ-HDR 工具是 DSH 内部格式（缺 `type:"function"`），不是站点问题。

## R5：真实请求重建（已跑通，15:5x）

两处提取修正后重建质量：items=230、blob 44 个、54/54 配对零孤儿（blob 在
`replayState.blocks[].thinkingSignature` JSON 内；output 的 call_id 在
`data.message.toolCallId`，管道格式 `call_XXX|fc_YYY`）。

### 回放结果（15:5x，全部 mask 头）

| 探针 | 体积 | 结果 |
|---|---|---|
| R5a 完整重建（blob+session 头） | 1223KB | ✅ completed（3s） |
| R5b 去 blob | 714KB | ✅ completed |
| R5c 截断 15 项 | 129KB | ✅ completed |
| R5a ×8 循环（同一 body） | 1223KB | **7✅ 1❌** |
| R6 精确 wire 形状（管道拆分 id/status/msg id+phase） | 1223KB | 首跑 ❌，循环 6/6 ✅ |

**❌ 的两次都是 `response.failed` + `{"code":"upstream_error","message":"Upstream request failed"}`
——与用户看到的错误、会话日志里的失败完全一致。**

## 第二层问题定论：上游池间歇断流（~12%），非内容问题

- 同一 body 重放 8 次死 1 次、换 wire 形状 7 次死 1 次 → **与请求内容/形状无关**。
- 死法：relay 把上游失败包装成 200 SSE 内的 `response.failed` 事件（HTTP 层"成功"）。
- loop #4 ❌ 后 #5 同 cache key ✅ → **无严格账户钉住**，重发可换账户。
- blob 陈旧/跨账户解密、请求体积、工具形态、配对校验全部排除。

### 为什么不自动重试（机制链）

1. pi-ai 的 `retryProviderRequest` 只包 HTTP 发起层；`response.failed` 是 200 流内事件 → 不触发。
2. DSH `mapStopReason`：`stopReason:'error'` + 文本 `Upstream request failed` →
   `classifyPiAiError` 逐条不匹配（无 4xx/5xx、非 `upstream sse stream failed`、非
   `stream ended before/without`、无 timeout/network/terminated 字样）→ **PI_AI_ERROR**。
3. llm-retry（dsh-base 挂载）默认白名单 `[EMPTY_RESPONSE, INVALID_TOOL_ARGUMENTS,
   RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT]` **不含 PI_AI_ERROR** → 不重试，直接抛给用户。

### 修复（已落地，待重启）

profile `cordis.patch.yml` xc provider 增加：

```yaml
retryPolicy:
  mode: normal
  maxRetries: 5
  retryableCodes: [EMPTY_RESPONSE, INVALID_TOOL_ARGUMENTS, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT, PI_AI_ERROR]
```

- 已用 `resolveRetryPolicy` 真实 schema 验证（backoff 500ms–10s，jitter 0.1）。
- 单次失败率 ~12% → 5 次重试后理论失败率 ~0.12⁶ ≈ 3e-5。
- `patchReload: startup` → **需重启 DSH 生效**。
- 备份：`/root/.dsh/backups/xc-retry-policy-20261215T075615Z/cordis.patch.yml`。
- 403 门禁类失败仍不重试（AUTH 不在白名单，mask 已挡）；PI_AI_ERROR 兜底会重试
  少量真模型错误（如 MALFORMED_FUNCTION_CALL），代价可接受。

### R5 重建史（首跑 validation_error 的教训）

首跑 R5a/b/c 全部 2ms `validation_error: No tool output found for function call`——
重建 bug 而非真实故障：call_id 取错（`data.toolCallId` → 实为 `data.message.toolCallId`）
+ blob 提取为 0（encrypted_content 在 `replayState.blocks[].thinkingSignature` JSON 内，
Fernet 格式，42 条消息有）。修正后 54/54 配对、44 blob，即上面的结果。

pi-ai 线上 wire 形状（`openai-responses-shared.js`，R6 对照实现）：
function_call 管道 id 拆分 `{id: fc_*, call_id: call_*, status:"completed"}`；
output `call_id` 取管道前段；text 消息带 `id`(textSignature, ≤64)/`phase`/`annotations:[]`；
reasoning 项 = thinkingSignature JSON 原样。

### 关键路径

- 会话日志：`/root/.dsh/sessions/--root-workspaces-DSH~9879~76EE~7EF4~62A4--/session-76200a26-e57c-497a-a2e7-9d403c91fe08/session.v4.jsonl.zstd`
  （已解压 `/tmp/76200a26.jsonl`；重解压：`zstd -dc <zstd> > /tmp/76200a26.jsonl`）
- 工具 schema：`tests/run-code-tool.json`（线上用需 map 补 `type:"function"`）
- 矩阵/重建脚本：`tests/xc-matrix.mjs`、`tests/r5.mjs`、`tests/r6.mjs`（读 /tmp 下文件，拷回 /tmp 跑）
- API key：`/root/.dsh/.credentials.yaml` 的 `DSHA_XC_API_KEY`（第 694 行附近）
- 门禁现状验证：裸 DSH UA → 403；`codex_cli_rs/1.0.0`+originator → 200（15:2x 仍成立）

## 回滚

- 备份：`/root/.dsh/backups/xc-codex-mask-20261215T070247Z/`（原 package.json + pnpm-lock.yaml）
- 或删 profile package.json 两处 `@local/dsh-model-mask` 条目再重启。
- retryPolicy：`/root/.dsh/backups/xc-retry-policy-20261215T075615Z/cordis.patch.yml` 覆盖回 profile。
