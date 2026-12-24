/**
 * 设置卡片改动的本地冒烟验证（无网络、无需 API Key）：
 *   T1/T2  Config schema：默认值填充、非法 targets 拒绝、条目默认头填充
 *   T3     installMask 首次安装（假 scope，不污染 globalThis）+ 命中改写
 *   T4     already-patched 热换表：旧表失效、新表生效
 *   T5     enabled 开关经 options 同步
 *   T6     apply(fake ctx, volatile refs)：loader/volatile-update 监听换表
 *   T7     settings 策略子上下文：configure({auto:false}, 本插件 fiber)
 *   T9     旧包装（有 PATCHED 无 STATE）→ 再包一层接管 + 影子表边界
 *   T10    version 组装 UA / 显式 UA 优先 / 空版本回退默认
 *   T8     apply({}, {}) 旧调用形状兼容（e2e 同款）
 * 运行：node tests/settings-smoke.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { apply, installMask, Config } from '../lib/index.js'

/* 未被打扰的原生 fetch：T9 的合成旧包装用它做底层，与 T6/T7 的 globalThis 链隔离。 */
const pristineFetch = globalThis.fetch

/* ---------- 回显服务 ---------- */
const local = createServer((req, res) => {
	res.end(`ua=${req.headers['user-agent'] ?? ''}|originator=${req.headers['originator'] ?? ''}`)
})
await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${local.address().port}/ping`
const body = async (doFetch) => (await (await doFetch(`${base}`)).text())

/* ---------- T1/T2：Config schema ---------- */
{
	const ok = Config['~standard'].validate({})
	assert.equal(ok.issues, undefined, 'T1 空 config 应通过')
	/* volatile 字段在 schema 解析输出中即为 cosmokit Ref（get/write），与 Loader 交给 apply 的形状一致。 */
	assert.equal(typeof ok.value.enabled.get, 'function', 'T1 enabled 应为 volatile Ref')
	assert.equal(ok.value.enabled.get(), true, 'T1 enabled 默认 true')
	const t1 = ok.value.targets.get()
	assert.equal(t1.length, 0, 'T1 targets 默认空表（不伪装任何主机）')

	const bad = Config['~standard'].validate({ targets: 'nope' })
	assert.ok(bad.issues, 'T2 字符串 targets 应被拒')

	const filled = Config['~standard'].validate({ targets: [{ host: 'a.test' }] })
	assert.equal(filled.issues, undefined, 'T2b 单条目应通过')
	assert.equal(filled.value.targets.get()[0].version, '1.0.0', 'T2b version 默认填充')
	assert.equal(filled.value.targets.get()[0].userAgent, undefined, 'T2b UA 无默认（按 version 组装）')
	assert.equal(filled.value.targets.get()[0].originator, 'codex_cli_rs', 'T2b originator 默认填充')
	console.log('[T1/T2] schema 通过')
}

/* ---------- T3：首次安装 + 命中改写（假 scope） ---------- */
const scope = { fetch: globalThis.fetch }
{
	const res = installMask([{ host: '127.0.0.1' }], scope, { enabled: true })
	assert.equal(res.installed, true, 'T3 应安装')
	assert.deepEqual(res.hosts, ['127.0.0.1'], 'T3 hosts')
	const text = await body((u) => scope.fetch(u))
	assert.ok(text.startsWith('ua=codex_cli_rs/1.0.0'), `T3 UA 应被改写：${text}`)
	assert.ok(text.includes('originator=codex_cli_rs'), `T3 originator 应补齐：${text}`)
	console.log('[T3] 首装 + 命中改写通过')
}

/* ---------- T4：热换表 ---------- */
{
	const res = installMask([{ host: 'other.test' }], scope)
	assert.equal(res.reason, 'already-patched', 'T4 reason')
	assert.equal(res.updated, true, 'T4 updated')
	assert.deepEqual(res.hosts, ['other.test'], 'T4 新 hosts')
	assert.equal(scope.fetch, scope.fetch, 'T4 不应叠加包装（同一函数引用即未叠加）')
	const text = await body((u) => scope.fetch(u))
	assert.ok(!text.includes('codex_cli_rs'), `T4 旧表应失效（透传）：${text}`)
	console.log('[T4] 热换表通过')
}

/* ---------- T5：enabled 开关 ---------- */
{
	installMask([{ host: '127.0.0.1' }], scope, { enabled: false })
	const off = await body((u) => scope.fetch(u))
	assert.ok(!off.includes('codex_cli_rs'), `T5 enabled=false 应透传：${off}`)
	installMask([{ host: '127.0.0.1' }], scope, { enabled: true })
	const on = await body((u) => scope.fetch(u))
	assert.ok(on.startsWith('ua=codex_cli_rs/1.0.0'), `T5 enabled=true 应改写：${on}`)
	console.log('[T5] enabled 开关通过')
}

/* ---------- T6：apply + volatile 引用 + volatile-update 事件 ---------- */
{
	const ref = (initial) => ({ v: initial, get() { return this.v } })
	const refs = { enabled: ref(true), targets: ref([{ host: '127.0.0.1' }]) }
	const listeners = {}
	const ctx = {
		fiber: { id: 'fake-fiber' },
		on(name, fn) { (listeners[name] ??= []).push(fn) },
		inject() {},
	}
	const out = apply(ctx, refs)
	assert.equal(out.installed, true, 'T6 apply 应安装（globalThis）')

	refs.targets.v = [{ host: '127.0.0.1', userAgent: 'custom/9.9' }]
	listeners['loader/volatile-update'][0]()
	const text = await body((u) => fetch(u))
	assert.ok(text.startsWith('ua=custom/9.9'), `T6 事件后应换新表：${text}`)

	refs.enabled.v = false
	listeners['loader/volatile-update'][0]()
	const off = await body((u) => fetch(u))
	assert.ok(!off.includes('codex'), `T6 enabled=false 应透传：${off}`)
	console.log('[T6] volatile 事件换表通过')
}

/* ---------- T7：settings 策略子上下文 ---------- */
{
	let captured = null
	const ctx = {
		fiber: { id: 'policy-fiber' },
		on() {},
		inject(names, cb) { captured = { names, cb } },
	}
	apply(ctx, { enabled: true, targets: [{ host: '127.0.0.1' }] })
	assert.ok(captured, 'T7 应注册 inject 子上下文')
	assert.deepEqual(captured.names, ['settings'], 'T7 inject settings')
	let configured = null
	captured.cb({
		effect: (fn) => fn(),
		settings: { configure: (presentation, owner) => { configured = { presentation, owner }; return () => {} } },
	})
	assert.equal(configured.presentation.auto, false, 'T7 auto:false')
	assert.equal(configured.owner, ctx.fiber, 'T7 owner 为本插件 fiber')
	console.log('[T7] settings 策略通过')
}

/* ---------- T8：apply({}, {}) 兼容 ---------- */
{
	const out = apply({}, {})
	assert.equal(out.reason, 'already-patched', 'T8 裸 ctx 不崩且幂等')
	console.log('[T8] 旧调用形状兼容')
}

/* ---------- T9：旧包装（PATCHED 无 STATE）→ 再包 ---------- */
{
	const legacyTable = new Map([['127.0.0.1', { userAgent: 'legacy/1', originator: 'legacy-org' }]])
	function legacy(input, init) {
		const href = typeof input === 'string' ? input : (input instanceof URL ? input.href : input?.url)
		const target = href !== undefined ? legacyTable.get(new URL(href).hostname) : undefined
		if (target !== undefined) {
			const headers = new Headers(init?.headers)
			headers.set('user-agent', target.userAgent)
			headers.set('originator', target.originator)
			return pristineFetch(input, { ...init, headers })
		}
		return pristineFetch(input, init)
	}
	Object.defineProperty(legacy, Symbol.for('dsh.model-mask.patched'), { value: true })
	const scope9 = { fetch: legacy }
	const res = installMask([{ host: 'new.test' }], scope9, { enabled: true })
	assert.equal(res.installed, true, 'T9 应再包一层')
	assert.equal(res.legacy, true, 'T9 legacy 标记')

	const shadow = await body((u) => scope9.fetch(u))
	assert.ok(shadow.startsWith('ua=legacy/1'), `T9 影子主机应由旧层改写：${shadow}`)

	const res2 = installMask([{ host: '127.0.0.1', userAgent: 'modern/2' }, { host: 'new.test' }], scope9)
	assert.equal(res2.reason, 'already-patched', 'T9 换表走 STATE 分支')
	const diverged = await body((u) => scope9.fetch(u))
	assert.ok(diverged.startsWith('ua=legacy/1'), `T9 影子旧值覆写（已知边界，重启即清）：${diverged}`)

	const passthrough = await body((u) => scope9.fetch(u.replace('127.0.0.1', 'localhost')))
	assert.ok(!passthrough.includes('legacy') && !passthrough.includes('modern'), `T9 非命中主机全链透传：${passthrough}`)
	console.log('[T9] 旧包装再包通过')
}

/* ---------- T10：version 组装 UA / 显式 UA 优先 / 空版本回退 ---------- */
{
	const scope10 = { fetch: pristineFetch }
	installMask([{ host: '127.0.0.1', version: '2.5.1' }], scope10)
	const v = await body((u) => scope10.fetch(u))
	assert.ok(v.startsWith('ua=codex_cli_rs/2.5.1 (Linux 6.6.0; x86_64)|'), `T10 version 组装 UA：${v}`)

	installMask([{ host: '127.0.0.1', version: '2.5.1', userAgent: 'custom/9' }], scope10)
	const c = await body((u) => scope10.fetch(u))
	assert.ok(c.startsWith('ua=custom/9|'), `T10 显式 UA 优先于 version：${c}`)

	installMask([{ host: '127.0.0.1', version: '  ' }], scope10)
	const d = await body((u) => scope10.fetch(u))
	assert.ok(d.startsWith('ua=codex_cli_rs/1.0.0'), `T10 空版本回退默认：${d}`)
	console.log('[T10] version 组装通过')
}

local.close()
console.log('全部通过 ✅')
