/**
 * client.js 假渲染冒烟（无浏览器）：伪造 window.__ModuleLoader__ / React /
 * locale / configForms / slots，跑通 factory → apply → whileServed →
 * settings.section 注册 → MaskCard 渲染（含 useState 播种的再渲染循环），
 * 抓 ReferenceError 一类低级错误。
 * 运行：node tests/client-smoke.mjs
 */
import assert from 'node:assert/strict'

/* ---------- 迷你 React（hooks + 再渲染循环） ---------- */
let slots = { values: {}, cursor: 0 }
let rerender = false
let pendingEffects = []

const React = {
	createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
	useState(init) {
		const i = slots.cursor++
		if (!(i in slots.values)) slots.values[i] = typeof init === 'function' ? init() : init
		return [slots.values[i], (v) => {
			const next = typeof v === 'function' ? v(slots.values[i]) : v
			if (next !== slots.values[i]) { slots.values[i] = next; rerender = true }
		}]
	},
	useEffect(fn) { pendingEffects.push(fn) },
	useRef(value) {
		const i = slots.cursor++
		if (!(i in slots.values)) slots.values[i] = { current: value }
		return slots.values[i]
	},
}

function renderComponent(component, props) {
	slots = { values: {}, cursor: 0 }
	let tree
	let passes = 0
	do {
		rerender = false
		slots.cursor = 0
		pendingEffects = []
		tree = component(props)
		for (const fn of pendingEffects) fn()
	} while (rerender && ++passes < 10)
	return tree
}

/* ---------- 假 locale ---------- */
const locale = {
	register(ns, d) { assert.equal(ns, 'modelMask'); locale.dict = d; return () => {} },
	bind() { return (key) => locale.dict.zh[key] ?? key },
}

/* ---------- 假 configForms / slots ---------- */
let snapshot = { status: 'ready', value: { targets: [{ host: 'api.relay-site.com', version: '1.0.0', userAgent: 'codex_cli_rs/1.0.0 (Linux 6.6.0; x86_64)', originator: 'codex_cli_rs' }] }, writable: true, revision: 1 }
const configForms = {
	get(ns) {
		assert.equal(ns, 'model-mask', 'ns = Loader 条目声明 id')
		return { getSnapshot: () => snapshot, subscribe: () => () => {} }
	},
	whileServed(namespaces, register) {
		assert.ok(namespaces.includes('model-mask'))
		return register(new Set(namespaces))
	},
}
let registered = null
const slotsApi = {
	inject(name, fn) { assert.equal(name, 'settings.section'); return fn() },
	register(opts, component) { registered = { opts, component }; return () => {} },
}
const ctx = {
	locale, configForms, slots: slotsApi,
	effect(fn) { fn() },
}

/* ---------- 加载 client.js 并执行 factory ---------- */
globalThis.window = { __ModuleLoader__: { load(def) { globalThis.__clientDef = def } } }
await import('../client.js')
const def = globalThis.__clientDef
assert.equal(def.id, '@local/dsh-model-mask', '模块 id')
const half = def.factory((id) => {
	assert.equal(id, 'react', '只允许 require react')
	return React
})
assert.deepEqual(half.inject, ['slots', 'locale', 'configForms'], 'client inject')
half.apply(ctx)

assert.ok(registered, 'settings.section 应已注册')
assert.equal(registered.opts.id, 'model-mask', 'section id')
assert.equal(registered.opts.order, 40, 'section order')
assert.equal(registered.opts.label(), 'Codex 门禁伪装', '导航 label（zh）')

/* ---------- 渲染 MaskCard（有域名） ---------- */
const stringify = (tree) => JSON.stringify(tree, (key, value) => (typeof value === 'function' ? '[fn]' : value))
const tree = renderComponent(registered.component, { close: () => {} })
assert.ok(tree && tree.type === 'div', '根节点')
const json = stringify(tree)
assert.ok(json.includes('api.relay-site.com'), '已存域名应出现在卡片里')
assert.ok(json.includes('对命中主机'), '描述文案')
assert.ok(json.includes('如 1.2.0'), '版本输入框')
assert.ok(json.includes('UA 里的 codex_cli_rs 客户端版本号'), '版本提示文案')

/* ---------- 渲染 MaskCard（空列表） ---------- */
snapshot = { status: 'ready', value: { targets: [] }, writable: true, revision: 2 }
const empty = stringify(renderComponent(registered.component, { close: () => {} }))
assert.ok(empty.includes('列表为空'), '空列表提示')

/* ---------- 渲染 MaskCard（不可写） ---------- */
snapshot = { status: 'ready', value: { targets: [] }, writable: false, revision: 3 }
assert.ok(stringify(renderComponent(registered.component, { close: () => {} })).includes('不可写'), '不可写提示')

/* ---------- 渲染 MaskCard（非法版本号） ---------- */
snapshot = { status: 'ready', value: { targets: [{ host: 'a.test', version: 'x.y' }] }, writable: true, revision: 4 }
assert.ok(stringify(renderComponent(registered.component, { close: () => {} })).includes('版本号格式不对'), '非法版本号提示')

console.log('client 假渲染通过 ✅')
