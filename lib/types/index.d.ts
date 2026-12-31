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
export declare const name = "model-mask";
/**
 * Config schema。targets 为 volatile：设置卡片写入后 Loader 原地提交、
 * 发 loader/volatile-update，不触发重挂；enabled 同为 volatile 以便开关同步。
 * 条目带 version（UA 里的 Codex CLI 客户端版本号，站点上调门槛时改它）；
 * userAgent 不设默认——留空即按 version 组装 codex_cli_rs/<version> (…)。
 */
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    targets: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        host: z<string, string, "plain">;
        version: z<string, string, "defined">;
        userAgent: z<string, string, "plain">;
        originator: z<string, string, "defined">;
    }>>[]>, NoInfer<Schemastery.ObjectT<NoInfer<{
        host: z<string, string, "plain">;
        version: z<string, string, "defined">;
        userAgent: z<string, string, "plain">;
        originator: z<string, string, "defined">;
    }>>[]>, "volatile-defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "volatile-defined">;
    targets: z<NoInfer<Schemastery.ObjectS<NoInfer<{
        host: z<string, string, "plain">;
        version: z<string, string, "defined">;
        userAgent: z<string, string, "plain">;
        originator: z<string, string, "defined">;
    }>>[]>, NoInfer<Schemastery.ObjectT<NoInfer<{
        host: z<string, string, "plain">;
        version: z<string, string, "defined">;
        userAgent: z<string, string, "plain">;
        originator: z<string, string, "defined">;
    }>>[]>, "volatile-defined">;
}>>, "plain">;
/**
 * 给 scope.fetch 装上按主机改写的伪装层。
 * 首次安装：包装并记录 { enabled, byHost } 状态表；
 * 重复安装（热重载 / volatile 更新）：不叠加包装，原地换表；
 * 遇到无 STATE 槽的旧包装（设置卡片版本之前装的）：再包一层，新层接管表。
 * @returns { installed, reason?, updated?, legacy?, hosts? } 安装结果（诊断用）。
 */
export declare function installMask(targets: any, scope?: any, options?: any): {
    installed: boolean;
    reason: string;
    updated?: undefined;
    hosts?: undefined;
    legacy?: undefined;
} | {
    installed: boolean;
    reason: string;
    updated: boolean;
    hosts: any[];
    legacy?: undefined;
} | {
    installed: boolean;
    legacy: boolean;
    hosts: any[];
    reason?: undefined;
    updated?: undefined;
} | {
    installed: boolean;
    hosts: any[];
    reason?: undefined;
    updated?: undefined;
    legacy?: undefined;
};
export declare function apply(ctx: any, config?: any): {
    installed: boolean;
    reason: string;
    updated?: undefined;
    hosts?: undefined;
    legacy?: undefined;
} | {
    installed: boolean;
    reason: string;
    updated: boolean;
    hosts: any[];
    legacy?: undefined;
} | {
    installed: boolean;
    legacy: boolean;
    hosts: any[];
    reason?: undefined;
    updated?: undefined;
} | {
    installed: boolean;
    hosts: any[];
    reason?: undefined;
    updated?: undefined;
    legacy?: undefined;
};
