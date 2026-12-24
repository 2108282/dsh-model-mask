# dsh-model-mask

请求终端门禁伪装 —— 部分中转站的 `/v1/responses` 通道只放行最新官方编程客户端（`codex_cli_rs` ≥ 1.0.0），本插件在 fetch 出口按主机改写 UA 并补 originator，让 DSH 的请求通过门禁。

## 问题

部分中转站的 `/v1/responses` 通道启用客户端校验，DSH 请求报：

```json
{"error":{"code":"client_not_allowed","message":"本站 OpenAI 模型仅支持最新官方交互式编程客户端使用，请升级客户端至最新版本后重试","type":"permission_error"}}
```

2026-12 实测的门禁规则：

| originator | User-Agent | 结果 |
|---|---|---|
| — | `deepseek-harness/*`（DSH 默认） | ❌ client_not_allowed |
| `codex_cli_rs` | `deepseek-harness/*` | ❌ 拒绝名单命中，originator 救不回 |
| `codex_cli_rs` | `codex_cli_rs/0.71`–`0.99` | ❌ 版本低于门槛 |
| `codex_cli_rs` | `codex_cli_rs/1.0.0`+（无上限） | ✅ 流式全通 |
| `codex_cli_rs` | 其他未知 UA（如 curl） | ✅ 过门禁 |

另外 `/v1/chat/completions` 已整站停用（`chat_completions_disabled`），只能走 Responses API。

## 为什么不能在配置层修

- provider config 的 `headers` 与 `llm-pi-ai/request-headers` waterfall 都在
  `attributionHeaders()` **之前**应用，DSH 强制写入的 `user-agent: deepseek-harness/*`
  永远最后落盘（`dsh-llm-pi-ai` 的 `requestHeaders()`）；
- pi-ai 每次请求 `createClient → new OpenAI({ fetch: options?.fetch ?? Shims.getDefaultFetch() })`，
  `getDefaultFetch()` 在**调用时**读取全局 `fetch` —— 所以插件加载期补丁
  `globalThis.fetch`，按主机名改写 `user-agent` 并补 `originator`，即可通过全部门禁。

## 配置

```yaml
- id: model-mask
  name: 'dsh-model-mask'
  config:
    enabled: true
    targets:
      - host: api.relay-site.com
        version: '1.0.0'        # UA 里的 Codex CLI 客户端版本号；站点上调门槛时改这里
        # userAgent: '…'        # 可选：显式 UA 优先于 version；留空按 version 组装
        originator: codex_cli_rs
```

- `targets` 缺省即**空列表**（不伪装任何主机）；域名在设置卡片按主机名增删，其他站点日后加门禁时追加条目即可。
- 只按主机名精确匹配，未命中主机零改写；改写环节异常一律原样透传。
- **version** = UA 里 `codex_cli_rs/<ver>` 的版本号（OpenAI Codex CLI 客户端版本，
  门禁按它判「是否最新官方编程客户端」，2026-12 实测 >= 1.0.0 放行、无上限）。
  Codex 升级、站点上调门槛时改这个字段即可，不用动代码。
- `userAgent` 显式填写时优先于 version；留空按 `codex_cli_rs/<version> (Linux 6.6.0; x86_64)` 组装。

## 设置卡片（v1.1）

`enabled`/`targets` 声明为 **volatile** Config（schemastery），插件自带设置页
（`settings.configure({ auto: false })` + client 的 `settings.section` 注册）：

- **入口**：设置导航出现「Codex 门禁伪装」页；Plugin Manager 里本 bundle 行
  自动得到 **Configure** 按钮（注册包名 = bundle 自身包名的认领规则）。
- **编辑**：按主机名精确匹配增删域名；每行带独立的**版本**字段（站点上调门槛
  时改它即可），可展开覆盖 `userAgent`/`originator`（留空 = 按版本号组装 /
  默认 `codex_cli_rs`）；保存走 revision 围栏的 `configForms.mutate`。
  回显时等于组装值/默认值的 UA、originator 自动置空，bump 版本不会被旧 UA 钉死。
- **生效**：volatile 字段写入后 Loader 原地提交引用并发 `loader/volatile-update`，
  插件监听事件**原地换表**——不重挂 fiber、不用重启 DSH。即使普通字段变更触发
  重挂，`installMask` 的 already-patched 分支也只换表不叠加包装。
- **落盘**：写入落 Harness home patch（用户层覆盖组合层）；bundle patch 基线只带
  `enabled` 开关，`targets` 缺省为空表，域名条目由卡片维护。
- **语义**：`targets` 为 `undefined` 与空数组等价（不伪装任何主机）；组合基线为空，
  生效域名以用户层 patch 的列表为准。
- **升级路径**：升级前已挂在 `globalThis.fetch` 上的旧包装没有 STATE 槽，
  重载时会被**再包一层**（新层接管状态表）。旧层只会对「它旧表里的主机」
  用自己的旧值覆写头——旧表即升级时的配置，所以卡片**新增域名立即生效**；
  只有改动/删除旧表主机的头要等 **DSH 重启一次**（重启后链上只剩新包装）。
  回归见 `tests/settings-smoke.mjs`（T9）与 `tests/client-smoke.mjs`。

## 构建（预编译 lib）

`src/` 是 TypeScript 源码，`npm run build` 三步产出预编译 lib：tsc 编译 host 半 →
`lib/index.js` + `lib/types/index.d.ts`；tsc 编译 client 半 → `.client-build/`；
`scripts/build-client.mjs` 按 require 图拓扑排序内联、包上 `window.__ModuleLoader__.load`
→ `lib/client.js`。**`lib/` 随仓库提交**（预编译产物），Loader 经 package.json exports
解析（`.` → `lib/index.js`、`./client` → `lib/client.js`）。构建依赖全局 typescript
（`/usr/local/lib/node_modules/typescript`）；client 侧 `noEmitOnError: false`，
类型声明走 `src/client/runtime.d.ts` 本地声明，不需要 node_modules 里有真包。

## 依赖与解析

`src/index.ts` 导入 `@deepseek-ai/schemastery`（Config schema；settings 服务的
`volatileForm` 依赖 schemastery 的 `meta.volatile`/`dict` 结构）。该包随 DSH 安装
与 profile 分发，故声明为 **peerDependency**（不随包安装、运行时由宿主解析）——
云端 / 仓库安装不依赖任何本地路径。本机插件目录内另放符号链接
`node_modules/@deepseek-ai/schemastery` 指向 profile 的副本，供构建期类型检查与
`tests/settings-smoke.mjs` 冒烟测试解析（符号链接不入库，.gitignore 已排除）。

## 安装

profile `package.json`：dependencies 加 `"dsh-model-mask": "link:/root/workspaces/DSH项目维护/dsh-model-mask"`，
`dsh.profile.bundles` 加 `"dsh-model-mask"`，重启 DSH（`patchReload: startup`）。

## 配套：xc provider retryPolicy（第二层问题）

门禁过了之后仍偶发 `本轮运行失败 upstream_error: Upstream request failed`。
实测（同一 1.2MB 真实请求重放 15 次）：中转站**上游池间歇断流 ~12%**，与请求内容
无关；relay 把失败包装成 200 SSE 内的 `response.failed` 事件，DSH 分类为
`PI_AI_ERROR`，而 llm-retry 默认白名单不含它 → 不重试直接抛给用户。

修法：profile `cordis.patch.yml` 的 xc provider 加 `retryPolicy`
（`mode: normal`、`maxRetries: 5`、白名单追加 `PI_AI_ERROR`），5 次自动重发后
理论失败率 ~3e-5。实测同 cache key 重发可换上游账户，重试有效。
详见 [DIAGNOSIS.md](DIAGNOSIS.md)。
