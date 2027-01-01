window.__ModuleLoader__.load({ id: "dsh-model-mask", factory: (require) => {
var __modules = {};
__modules["index.js"] = function (require, module, exports) {
"use strict";
/**
 * dsh-model-mask 的浏览器半：伪装域名设置卡片。
 *
 * ModuleLoader 包装由 scripts/build-client.mjs 生成：本模块只导出 inject/apply，
 * factory 里的 react 等外部依赖经 bundle 的 __localRequire 委托外层 require 解析。
 *
 * - 读写 Host 条目 `model-mask` 的 volatile `targets` 字段：
 *   settings 命名空间 = Loader 条目声明 id（settings 服务取 entry.options.id）；
 *   保存走 revision 围栏的 mutate，Host 校验完整 Config 后落盘。
 * - 注册 `settings.section`：Settings 导航出现本页；Plugin Manager 里注册包名
 *   等于 bundle 自身包名，该 bundle 行自动得到 Configure 按钮打开本卡片。
 * - whileServed 门控：Host 开始提供该命名空间之前，页面不留任何痕迹。
 * - 组件本地 staging：草稿只留在 React state，保存才写；保存被 Host 采纳后
 *   以 Host 回显为准重新播种（schema 会补齐每条目默认 UA/originator）。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.inject = void 0;
exports.apply = apply;
const React = require('react');
const { useState, useEffect, useRef } = React;
const h = React.createElement;
/** Settings 命名空间 = Loader 条目声明 id。 */
const NS = 'model-mask';
const LOCALE = 'modelMask';
const DEFAULT_ORG = 'codex_cli_rs';
const DEFAULT_VERSION = '1.0.0';
/** 与 src/index.ts 的 useragentFor 保持一致：UA 组装模板。 */
const uaFor = (version) => `codex_cli_rs/${version} (Linux 6.6.0; x86_64)`;
const DICT = {
    zh: {
        title: 'Codex 门禁伪装',
        description: '对命中主机的出口请求改写 user-agent 并补 originator，让 Codex 客户端门禁放行 DSH 的请求。按主机名精确匹配，不含子域名通配。',
        domains: '伪装域名',
        domainsHint: '列表为空时不伪装任何主机。',
        hostPlaceholder: 'api.example.com',
        add: '添加',
        remove: '移除',
        custom: '自定义伪装头',
        customHide: '收起',
        version: '版本',
        versionPlaceholder: '如 1.2.0',
        versionHint: 'UA 里的 codex_cli_rs 客户端版本号；站点上调门槛时改这里，留空按 1.0.0',
        invalidVersion: '版本号格式不对（如 1.2.0）',
        uaPlaceholder: '留空 = 按版本号组装',
        orgPlaceholder: '默认 codex_cli_rs',
        save: '保存',
        discard: '放弃修改',
        saved: '已保存，立即生效',
        failed: '保存失败，草稿已保留',
        notWritable: '当前配置不可写',
        loading: '读取配置…',
        invalidHost: '存在空的域名，请补全或移除',
        duplicate: '存在重复的域名',
    },
    en: {
        title: 'Codex client mask',
        description: 'Rewrites user-agent and adds originator on exit requests to matched hosts so Codex client gates let DSH through. Exact hostname match, no subdomain wildcard.',
        domains: 'Masked domains',
        domainsHint: 'An empty list masks no host.',
        hostPlaceholder: 'api.example.com',
        add: 'Add',
        remove: 'Remove',
        custom: 'Custom headers',
        customHide: 'Collapse',
        version: 'Version',
        versionPlaceholder: 'e.g. 1.2.0',
        versionHint: 'The codex_cli_rs client version in the UA; bump it when the station raises its gate. Empty falls back to 1.0.0',
        invalidVersion: 'Bad version format (e.g. 1.2.0)',
        uaPlaceholder: 'Empty = assembled from the version',
        orgPlaceholder: 'Default codex_cli_rs',
        save: 'Save',
        discard: 'Discard',
        saved: 'Saved — effective immediately',
        failed: 'Save failed; drafts kept',
        notWritable: 'Configuration is not writable',
        loading: 'Reading configuration…',
        invalidHost: 'A domain is empty — complete or remove it',
        duplicate: 'Duplicate domains',
    },
};
const CSS = `
.xcm-input{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;color:var(--dsw-alias-label-primary);padding:6px 10px;font-size:13px;outline:none;min-width:0;width:100%;box-sizing:border-box}
.xcm-input:focus{border-color:var(--dsw-alias-brand-primary)}
.xcm-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:.7}
.xcm-btn{background:transparent;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;color:var(--dsw-alias-label-secondary);padding:6px 10px;font-size:12px;cursor:pointer;white-space:nowrap}
.xcm-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.xcm-btn:disabled{opacity:.45;cursor:default}
.xcm-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
`;
const S = {
    wrap: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680, color: 'var(--dsw-alias-label-primary)', fontSize: 13 },
    hint: { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: 1.6 },
    head: { display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 4 },
    headLabel: { fontSize: 13, fontWeight: 600 },
    count: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
    list: { display: 'flex', flexDirection: 'column', gap: 8 },
    row: { border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 },
    rowMain: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
    sub: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
    grow: { flex: 1 },
    addRow: { display: 'flex', gap: 8, alignItems: 'center' },
    footer: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 },
    error: { margin: 0, color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 },
    success: { margin: 0, color: 'var(--dsw-alias-state-success-primary)', fontSize: 12 },
};
/** 归一化 Host 回显 / 草稿行：host 去空白小写，空 host 丢弃。 */
function norm(list) {
    return (Array.isArray(list) ? list : []).flatMap((entry) => {
        const host = typeof entry?.host === 'string' ? entry.host.trim().toLowerCase() : '';
        if (host === '')
            return [];
        const version = typeof entry.version === 'string' && entry.version.trim() !== '' ? entry.version.trim() : DEFAULT_VERSION;
        /* 回显置空：UA/originator 等于版本号组装值或默认值时留空（占位符即默认），
           避免 bump 版本号后被回显里残留的旧 UA 串钉死。 */
        const userAgent = typeof entry.userAgent === 'string' && entry.userAgent !== '' && entry.userAgent !== uaFor(version) ? entry.userAgent : '';
        const originator = typeof entry.originator === 'string' && entry.originator !== '' && entry.originator !== DEFAULT_ORG ? entry.originator : '';
        return [{ host, version, userAgent, originator }];
    });
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
exports.inject = ['slots', 'locale', 'configForms'];
function apply(ctx) {
    ctx.effect(() => ctx.locale.register(LOCALE, DICT), 'model-mask: dictionaries');
    const t = ctx.locale.bind(LOCALE);
    const scope = ctx.configForms.get(NS);
    function MaskCard() {
        const [snap, setSnap] = useState(() => scope.getSnapshot());
        const [draft, setDraft] = useState(null);
        const [expanded, setExpanded] = useState(() => new Set());
        const [newHost, setNewHost] = useState('');
        const [saving, setSaving] = useState(false);
        const [failed, setFailed] = useState(false);
        const [savedFlag, setSavedFlag] = useState(false);
        const adopting = useRef(false);
        useEffect(() => scope.subscribe(() => setSnap(scope.getSnapshot())), []);
        useEffect(() => {
            if (snap.status !== 'ready')
                return;
            const accepted = norm(snap.value?.targets);
            if (adopting.current) {
                /* 我方保存被 Host 采纳：以回显为准播种（schema 补齐默认头）。 */
                adopting.current = false;
                setFailed(false);
                setSavedFlag(true);
                setDraft(accepted);
                return;
            }
            setDraft((current) => (current === null ? accepted : current));
        }, [snap]);
        const targets = draft ?? [];
        const accepted = norm(snap.value?.targets);
        const dirty = draft !== null && !same(targets, accepted);
        const problems = [];
        {
            const seen = new Set();
            for (const row of targets) {
                const host = row.host.trim().toLowerCase();
                if (host === '') {
                    if (!problems.includes('invalidHost'))
                        problems.push('invalidHost');
                }
                else if (seen.has(host)) {
                    if (!problems.includes('duplicate'))
                        problems.push('duplicate');
                }
                else
                    seen.add(host);
                const version = row.version.trim();
                if (version !== '' && !/^\d+(\.\d+)*$/.test(version) && !problems.includes('invalidVersion'))
                    problems.push('invalidVersion');
            }
        }
        const edited = (patch) => { setSavedFlag(false); setFailed(false); patch(); };
        const patchRow = (index, fields) => edited(() => setDraft(targets.map((row, i) => (i === index ? { ...row, ...fields } : row))));
        const removeRow = (index) => edited(() => setDraft(targets.filter((_, i) => i !== index)));
        const toggleRow = (index) => setExpanded((set) => {
            const next = new Set(set);
            if (next.has(index))
                next.delete(index);
            else
                next.add(index);
            return next;
        });
        const addRow = () => {
            const host = newHost.trim().toLowerCase();
            if (host === '' || targets.some((row) => row.host === host))
                return;
            edited(() => setDraft([...targets, { host, version: '', userAgent: '', originator: '' }]));
            setNewHost('');
        };
        const discard = () => edited(() => setDraft(accepted));
        const save = async () => {
            if (saving || !dirty || problems.length > 0 || snap.status !== 'ready')
                return;
            setSaving(true);
            adopting.current = true;
            const value = targets.map((row) => {
                const entry = { host: row.host.trim().toLowerCase() };
                const version = row.version.trim();
                if (version !== '')
                    entry.version = version;
                if (row.userAgent !== '')
                    entry.userAgent = row.userAgent;
                if (row.originator !== '')
                    entry.originator = row.originator;
                return entry;
            });
            const ok = await scope.mutate([{ op: 'set', path: ['targets'], value }], snap.revision);
            setSaving(false);
            if (!ok) {
                adopting.current = false;
                setFailed(true);
            }
        };
        if (snap.status !== 'ready') {
            return h('div', { style: S.wrap }, h('style', null, CSS), h('p', { style: S.hint }, snap.status === 'unavailable' ? t('notWritable') : t('loading')));
        }
        return h('div', { style: S.wrap }, h('style', null, CSS), h('p', { style: S.hint }, t('description')), h('div', { style: S.head }, h('span', { style: S.headLabel }, t('domains')), h('span', { style: S.count }, String(targets.length))), targets.length === 0
            ? h('p', { style: S.hint }, t('domainsHint'))
            : h('div', { style: S.list }, targets.map((row, index) => h('div', { key: `${index}:${row.host}`, style: S.row }, h('div', { style: S.rowMain }, h('input', {
                className: 'xcm-input', style: { flex: '1 1 160px', minWidth: 0 }, value: row.host, placeholder: t('hostPlaceholder'),
                spellCheck: false, autoComplete: 'off', 'aria-label': t('domains'),
                onChange: (e) => patchRow(index, { host: e.target.value }),
            }), h('button', { className: 'xcm-btn', type: 'button', title: t('custom'), onClick: () => toggleRow(index) }, expanded.has(index) ? t('customHide') : t('custom')), h('button', { className: 'xcm-btn', type: 'button', onClick: () => removeRow(index) }, t('remove'))), h('div', { style: S.sub }, h('input', {
                className: 'xcm-input', style: { flex: '0 0 120px', minWidth: 120 }, value: row.version, placeholder: t('versionPlaceholder'),
                spellCheck: false, autoComplete: 'off', 'aria-label': t('version'),
                onChange: (e) => patchRow(index, { version: e.target.value }),
            }), h('span', { style: { ...S.hint, flex: '1 1 220px', minWidth: 0 } }, t('versionHint'))), expanded.has(index)
                ? h('div', { style: S.sub }, h('input', {
                    className: 'xcm-input', style: { flex: '1 1 180px', minWidth: 0 }, value: row.userAgent, placeholder: t('uaPlaceholder'),
                    spellCheck: false, autoComplete: 'off',
                    onChange: (e) => patchRow(index, { userAgent: e.target.value }),
                }), h('input', {
                    className: 'xcm-input', style: { flex: '1 1 180px', minWidth: 0 }, value: row.originator, placeholder: t('orgPlaceholder'),
                    spellCheck: false, autoComplete: 'off',
                    onChange: (e) => patchRow(index, { originator: e.target.value }),
                }))
                : null))), h('div', { style: S.addRow }, h('input', {
            className: 'xcm-input', style: S.grow, value: newHost, placeholder: t('hostPlaceholder'),
            spellCheck: false, autoComplete: 'off', 'aria-label': t('add'),
            onChange: (e) => setNewHost(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') {
                e.preventDefault();
                addRow();
            } },
        }), h('button', { className: 'xcm-btn', type: 'button', onClick: addRow }, t('add'))), problems.length > 0 ? h('p', { style: S.error }, t(problems[0])) : null, h('div', { style: S.footer }, savedFlag && !dirty && !failed ? h('span', { style: S.success }, t('saved')) : null, failed ? h('span', { style: S.error }, t('failed')) : null, h('span', { style: S.grow }), !snap.writable ? h('span', { style: S.hint }, t('notWritable')) : null, dirty ? h('button', { className: 'xcm-btn', type: 'button', onClick: discard }, t('discard')) : null, h('button', {
            className: 'xcm-btn xcm-btn-primary', type: 'button',
            disabled: !dirty || saving || problems.length > 0 || !snap.writable,
            onClick: save,
        }, t('save'))));
    }
    ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'model-mask',
        order: 40,
        label: () => t('title'),
        locale: LOCALE,
    }, MaskCard))), 'model-mask: settings page');
}

};
var __cache = {};
function __localRequire(id) {
  if (id.charCodeAt(0) !== 46) return require(id);
  id = id.slice(2);
  var cached = __cache[id];
  if (cached) return cached.exports;
  var module = { exports: {} };
  __cache[id] = module;
  __modules[id](__localRequire, module, module.exports);
  return module.exports;
}
var module = { exports: {} };
__modules["index.js"](__localRequire, module, module.exports);
return module.exports; } });
