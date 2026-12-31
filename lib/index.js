/**
 * dsh-model-mask — 请求终端门禁伪装（fetch 出口改写）。
 *
 * 背景（2026-12 实测中转站 /v1/responses 门禁）：
 *   站点 /v1/responses 通道启用客户端校验，只放行「最新官方交互式编程客户端」：
 *   - UA 形如 codex_cli_rs/<ver> 且版本 >= 1.0.0 才放行（0.99 被拒、1.0.0 起放行，无上限）；
 *   - deepseek-harness 的 UA 在拒绝名单内，即使带 originator: codex_cli_rs 也被拒；
 *   - 非编程客户端 UA（如 curl）配合 originator: codex_cli_rs 可过门禁；
 *   - /v1/chat/completions 已整站停用，只能走 Responses API；
 *   - 系统指令（instructions 及 input[] 内 system/developer 文本）含 DeepSeek Harness
 *     等客户端特征词也会被 403 拒绝（user/assistant/tools/工具结果不受影响）。
 *
 * 为什么必须在 fetch 出口拦截：
 *   DSH 的 attribution 头（dsh-llm attributionHeaders）在 provider config headers
 *   与 llm-pi-ai/request-headers waterfall 之后强制写入 user-agent，配置层压不过；
 *   而 pi-ai 每次请求都经 createClient → new OpenAI({ fetch: options?.fetch ??
 *   Shims.getDefaultFetch() })，getDefaultFetch() 在调用时读取全局 fetch ——
 *   插件加载期补丁 globalThis.fetch 即可覆盖后续所有客户端构造。
 *
 * 设置卡片（2026-12 增）：
 *   enabled/targets 声明为 volatile，设置卡片（src/client 的 settings.section）
 *   经 configForms 写入后 Loader 原地提交引用并发 loader/volatile-update，
 *   不重挂 fiber；本插件监听该事件原地换表。即使发生普通字段重挂，
 *   installMask 的 already-patched 分支也会换表而不是叠加包装。
 *
 * 铁律：
 *   1. 只按主机名精确匹配，非命中主机原样透传（仅一次 URL 解析的代价）；
 *   2. 改写环节任何意外（URL 解析、Headers 构造）一律回退原始参数透传，
 *      绝不弄挂一次模型调用；
 *   3. 幂等：热重载重复 apply 不会叠加包装（Symbol 标记），只原地换目标表。
 *
 * 构建：tsc -p tsconfig.json → lib/index.js（+ lib/types），预编译产物随仓库提交。
 */
import z from '@deepseek-ai/schemastery';
export const name = 'model-mask';
const PATCHED = Symbol.for('dsh.model-mask.patched');
const STATE = Symbol.for('dsh.model-mask.state');
/** 伪装版本号默认值（UA 里的 codex_cli_rs 客户端版本，站点上调门槛时改这里）。 */
const DEFAULT_VERSION = '1.0.0';
const DEFAULT_ORIGINATOR = 'codex_cli_rs';
/** UA 模板：codex_cli_rs/<版本> + 平台后缀（沿用官方客户端形状）。 */
const useragentFor = (version) => `codex_cli_rs/${version} (Linux 6.6.0; x86_64)`;
/** 默认目标表：空（不伪装任何主机）；域名条目由设置卡片写入用户层 patch 维护。 */
const DEFAULT_TARGETS = [];
/**
 * Config schema。targets 为 volatile：设置卡片写入后 Loader 原地提交、
 * 发 loader/volatile-update，不触发重挂；enabled 同为 volatile 以便开关同步。
 * 条目带 version（UA 里的 Codex CLI 客户端版本号，站点上调门槛时改它）；
 * userAgent 不设默认——留空即按 version 组装 codex_cli_rs/<version> (…)。
 */
export const Config = z.object({
    enabled: z.boolean().default(true).volatile(),
    targets: z.array(z.object({
        host: z.string(),
        version: z.string().default(DEFAULT_VERSION),
        userAgent: z.string(),
        originator: z.string().default(DEFAULT_ORIGINATOR),
    })).default(DEFAULT_TARGETS).volatile(),
});
/** 取 volatile 引用或普通值（测试/直接调用时 config 可能是 plain object）。 */
function read(config, field, fallback = undefined) {
    const value = config?.[field];
    if (value !== null && typeof value === 'object' && typeof value.get === 'function')
        return value.get();
    return value === undefined ? fallback : value;
}
/** 归一化 targets：undefined → 默认表；数组 → 原样采用（空数组 = 不伪装任何主机）。 */
function targetList(targets) {
    const raw = targets === undefined || targets === null ? DEFAULT_TARGETS : targets;
    if (!Array.isArray(raw))
        return DEFAULT_TARGETS;
    return raw.flatMap((entry) => {
        const host = typeof entry?.host === 'string' ? entry.host.trim().toLowerCase() : '';
        if (host === '')
            return [];
        const version = typeof entry.version === 'string' && entry.version.trim() !== '' ? entry.version.trim() : DEFAULT_VERSION;
        return [{
                host,
                version,
                userAgent: typeof entry.userAgent === 'string' && entry.userAgent !== '' ? entry.userAgent : useragentFor(version),
                originator: typeof entry.originator === 'string' && entry.originator !== '' ? entry.originator : DEFAULT_ORIGINATOR
            }];
    });
}
/** 从 fetch 的 input（string | URL | Request）取出 URL 字符串。 */
function requestHref(input) {
    if (typeof input === 'string')
        return input;
    if (input instanceof URL)
        return input.href;
    if (input !== null && typeof input === 'object' && typeof input.url === 'string')
        return input.url;
    return undefined;
}
/** 系统指令中会触发中转站 client_not_allowed 的产品特征词（无 g 标志，避免 lastIndex 污染）。 */
const BLOCKED_CLIENT_TEST_RE = /deepseek\s+harness/i;
const BLOCKED_CLIENT_REPLACE_RE = /deepseek\s+harness/gi;
/** 替换单段系统指令文本；未命中时返回原引用以便判断是否发生变更。 */
function sanitizeSystemText(text) {
    if (!BLOCKED_CLIENT_TEST_RE.test(text))
        return text;
    return text.replace(BLOCKED_CLIENT_REPLACE_RE, 'deepseek-harness');
}
/**
 * 对命中主机的 JSON 字符串请求体做最小脱敏：
 * 仅改写 instructions 与 input[] 中 role 为 system / developer 的文本，
 * 绝不触碰 user / assistant / tools / function_call_output。
 * 返回 { body, changed }；无命中、非 JSON 或任何异常均原样回退。
 */
function sanitizeRequestBody(rawBody) {
    if (typeof rawBody !== 'string' || !BLOCKED_CLIENT_TEST_RE.test(rawBody)) {
        return { body: rawBody, changed: false };
    }
    try {
        const payload = JSON.parse(rawBody);
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
            return { body: rawBody, changed: false };
        }
        let changed = false;
        if (typeof payload.instructions === 'string') {
            const next = sanitizeSystemText(payload.instructions);
            if (next !== payload.instructions) {
                payload.instructions = next;
                changed = true;
            }
        }
        if (Array.isArray(payload.input)) {
            for (const item of payload.input) {
                if (item === null || typeof item !== 'object')
                    continue;
                if (item.role !== 'system' && item.role !== 'developer')
                    continue;
                if (typeof item.content === 'string') {
                    const next = sanitizeSystemText(item.content);
                    if (next !== item.content) {
                        item.content = next;
                        changed = true;
                    }
                }
                else if (Array.isArray(item.content)) {
                    for (const part of item.content) {
                        if (part !== null && typeof part === 'object' && typeof part.text === 'string') {
                            const next = sanitizeSystemText(part.text);
                            if (next !== part.text) {
                                part.text = next;
                                changed = true;
                            }
                        }
                    }
                }
            }
        }
        if (!changed)
            return { body: rawBody, changed: false };
        return { body: JSON.stringify(payload), changed: true };
    }
    catch {
        return { body: rawBody, changed: false };
    }
}
/**
 * 给 scope.fetch 装上按主机改写的伪装层。
 * 首次安装：包装并记录 { enabled, byHost } 状态表；
 * 重复安装（热重载 / volatile 更新）：不叠加包装，原地换表；
 * 遇到无 STATE 槽的旧包装（设置卡片版本之前装的）：再包一层，新层接管表。
 * @returns { installed, reason?, updated?, legacy?, hosts? } 安装结果（诊断用）。
 */
export function installMask(targets, scope = globalThis, options = {}) {
    const list = targetList(targets);
    const original = scope.fetch;
    if (typeof original !== 'function')
        return { installed: false, reason: 'no-global-fetch' };
    if (original[PATCHED] === true) {
        const existing = original[STATE];
        if (existing !== undefined) {
            existing.byHost = new Map(list.map((target) => [target.host, target]));
            if (options.enabled !== undefined)
                existing.enabled = options.enabled !== false;
            return { installed: false, reason: 'already-patched', updated: true, hosts: [...existing.byHost.keys()] };
        }
        /* 旧包装（设置卡片版本之前装的）：闭包里的旧表没有 STATE 槽可换，
           再包一层，新层持有状态表并负责匹配。旧层只会对「它旧表里的主机」
           用自己的旧值覆写头——旧表即升级时的配置，此后仅当卡片改动这些主机
           的头或删掉它们才产生分歧；DSH 重启一次即清掉旧层。 */
        const state = freshState(list, options);
        scope.fetch = buildMasked(original, state);
        return { installed: true, legacy: true, hosts: [...state.byHost.keys()] };
    }
    const state = freshState(list, options);
    scope.fetch = buildMasked(original, state);
    return { installed: true, hosts: [...state.byHost.keys()] };
}
function freshState(list, options) {
    return {
        enabled: options.enabled === undefined || options.enabled !== false,
        byHost: new Map(list.map((target) => [target.host, target])),
    };
}
/** 以 delegate 为底层构造伪装包装（首次安装时 delegate = 原生 fetch；legacy 再包时 = 旧包装）。 */
function buildMasked(delegate, state) {
    function masked(input, init) {
        try {
            if (state.enabled) {
                const href = requestHref(input);
                if (href !== undefined) {
                    const target = state.byHost.get(new URL(href).hostname);
                    if (target !== undefined) {
                        /* fetch(request, init) 的 init.headers 会整体替换 Request 自带 headers：
                           以「init.headers ?? Request.headers」为基底再叠加伪装头，避免丢授权头。 */
                        const base = init?.headers !== undefined ? init.headers : (input instanceof Request ? input.headers : undefined);
                        const headers = new Headers(base);
                        headers.set('user-agent', target.userAgent);
                        headers.set('originator', target.originator);
                        const sanitized = sanitizeRequestBody(init?.body);
                        if (sanitized.changed) {
                            headers.delete('content-length');
                            return Reflect.apply(delegate, this, [input, { ...init, headers, body: sanitized.body }]);
                        }
                        return Reflect.apply(delegate, this, [input, { ...init, headers }]);
                    }
                }
            }
        }
        catch {
            /* 改写环节任何意外：落到下方原样透传。 */
        }
        return Reflect.apply(delegate, this, arguments);
    }
    Object.defineProperty(masked, PATCHED, { value: true });
    Object.defineProperty(masked, STATE, { value: state });
    return masked;
}
export function apply(ctx, config = {}) {
    const sync = () => installMask(read(config, 'targets'), globalThis, { enabled: read(config, 'enabled', true) });
    const result = sync();
    /* volatile 卡片保存：Loader 原地提交引用后发 loader/volatile-update（不重挂），
       这里直接按最新引用值换表。ctx 可能是裸对象（测试直调 apply），故守卫。 */
    if (typeof ctx?.on === 'function')
        ctx.on('loader/volatile-update', sync);
    /* 自有设置页策略：settings 是可选服务，inject 子上下文兜住晚到/替换。
       auto: false → Settings 与 Plugin Manager 渲染本插件的 client 卡片而非自动表单。 */
    if (typeof ctx?.inject === 'function') {
        ctx.inject(['settings'], (settingsCtx) => {
            settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber));
        });
    }
    return result;
}
