/**
 * 端到端验证：补丁后的 fetch 模拟 DSH 真实请求形状（attribution UA、无 originator），
 * 直连中转站 /v1/responses 流式通道，应收到 response.created 而非 client_not_allowed。
 * 另验证：幂等（重复 install 不叠加）、非命中主机透传、Request 对象入参。
 * 运行：MASK_E2E_HOST=api.your-relay.com DSHA_XC_API_KEY=sk-... node tests/mask-e2e.mjs
 */
import { apply, installMask } from '../lib/index.js'

const KEY = process.env.DSHA_XC_API_KEY
if (!KEY) { console.error('需要 DSHA_XC_API_KEY'); process.exit(2) }
const HOST = process.env.MASK_E2E_HOST
if (!HOST) { console.error('需要 MASK_E2E_HOST（中转站域名）'); process.exit(2) }
const DSH_UA = 'deepseek-harness/0.3.0-rc.1 (+https://github.com/deepseek-ai/deepseek-harness)'

// 1. 与 cordis.patch.yml 相同的 apply 路径（targets 由用户层提供；基线表为空）
apply({}, { targets: [{ host: HOST }] })
console.log('[1] apply 完成')

// 2. 幂等：重复安装不叠加
const second = installMask([{ host: HOST }])
console.log('[2] 重复 installMask =>', JSON.stringify(second))
if (second.reason !== 'already-patched') { console.error('幂等失败'); process.exit(1) }

// 3. 非命中主机透传（本地 HTTP 服务，127.0.0.1 不在 targets 内）
const { createServer } = await import('node:http')
const local = createServer((req, res) => { res.end(`ua=${req.headers['user-agent'] ?? ''}|originator=${req.headers['originator'] ?? ''}`) })
await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve))
const localPort = local.address().port
const pass = await fetch(`http://127.0.0.1:${localPort}/ping`, { headers: { 'user-agent': DSH_UA } })
const passBody = await pass.text()
console.log('[3] 透传本地 =>', pass.status, '|', passBody)
local.close()
if (pass.status !== 200 || !passBody.startsWith('ua=deepseek-harness') || !passBody.includes('originator=')) {
	console.error('[3] 透传失败：非命中主机的 UA 被改写了'); process.exit(1)
}

// 4. 真实门禁请求：DSH attribution UA、无 originator、流式
const res = await fetch(`https://${HOST}/v1/responses`, {
	method: 'POST',
	headers: {
		authorization: `Bearer ${KEY}`,
		'content-type': 'application/json',
		accept: 'text/event-stream',
		'user-agent': DSH_UA
	},
	body: JSON.stringify({
		model: 'gpt-6.3-astra',
		instructions: 'You are a coding agent.',
		input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'reply with exactly: mask-ok' }] }],
		stream: true,
		store: false,
		prompt_cache_key: 'codex',
		reasoning: { effort: 'medium', summary: 'auto' },
		parallel_tool_calls: true,
		truncation: 'auto'
	})
})
console.log('[4] status:', res.status, '| ua-seen-by-station 见下方事件')
const reader = res.body.getReader()
const dec = new TextDecoder()
let text = ''
const t0 = Date.now()
while (Date.now() - t0 < 30000) {
	const { value, done } = await reader.read()
	if (done) break
	text += dec.decode(value, { stream: true })
	if (text.includes('response.completed') || text.includes('response.failed')) break
}
const head = text.slice(0, 240).replace(/\n/g, '⏎')
console.log('[4] first:', head)
if (res.status === 200 && text.includes('response.created')) {
	const deltas = [...text.matchAll(/"delta":"([^"]*)"/g)].map((m) => m[1]).join('')
	console.log('[5] ✅ 门禁通过，流式正常。模型输出片段:', deltas.slice(0, 120) || '(无 delta)')
} else {
	console.log('[5] ❌ 未通过：', text.slice(0, 300))
	process.exit(1)
}

// 6. Request 对象入参路径。上游只认流式，stream:false 预期 400 upstream_error；
//    关键断言：不再是 401 —— 伪装层没有弄丢 Request 自带的 Authorization。
const req = new Request(`https://${HOST}/v1/responses`, {
	method: 'POST',
	headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'user-agent': DSH_UA },
	body: JSON.stringify({ model: 'gpt-6.3-astra', input: 'hi', stream: false })
})
const res2 = await fetch(req)
const body2 = await res2.text()
console.log('[6] Request 入参 =>', res2.status, body2.slice(0, 120))
if (res2.status === 401) { console.error('[6] ❌ Request 路径丢 Authorization'); process.exit(1) }
console.log('全部通过 ✅')
