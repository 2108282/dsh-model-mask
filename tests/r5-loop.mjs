/**
 * R5a 重复回放：测失败率（池子抖动判定）。读 /tmp/r5-items.json。
 * 用法：node r5-loop.mjs [次数，默认8]
 */
import { readFileSync } from 'node:fs'

const KEY = process.env.DSHA_XC_API_KEY
const SESSION_ID = 'session-76200a26-e57c-497a-a2e7-9d403c91fe08'
const TOOLS = JSON.parse(readFileSync('/tmp/run-code-tool.json', 'utf8')).map((t) => ({ type: 'function', ...t }))
const UA = 'codex_cli_rs/1.0.0 (Linux 6.6.0; x86_64)'
const { instructions, items } = JSON.parse(readFileSync('/tmp/r5-items.json', 'utf8'))
const N = Number(process.argv[2] || 8)

const base = {
	model: 'gpt-6.3-astra', stream: true, store: false,
	reasoning: { effort: 'high', summary: 'auto' },
	include: ['reasoning.encrypted_content'],
	parallel_tool_calls: true, truncation: 'auto',
	prompt_cache_key: SESSION_ID,
	tools: TOOLS, tool_choice: 'auto', max_output_tokens: 8000
}
const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'text/event-stream', 'user-agent': UA, originator: 'codex_cli_rs', 'session-id': SESSION_ID, 'x-client-request-id': SESSION_ID }

let pass = 0, fail = 0
for (let i = 1; i <= N; i++) {
	const body = { ...base, instructions, input: items }
	const t0 = Date.now()
	let res
	try { res = await fetch('https://api.relay-site.com/v1/responses', { method: 'POST', headers, body: JSON.stringify(body) }) }
	catch (e) { console.log(`#${i} FETCH-ERR ${e.cause?.code || e.message}`); fail++; continue }
	if (res.status !== 200) { console.log(`#${i} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`); fail++; continue }
	const reader = res.body.getReader(); const dec = new TextDecoder()
	let buf = '', terminal = '', err = ''
	while (true) {
		const { value, done } = await reader.read()
		if (done) break
		buf += dec.decode(value, { stream: true })
		let idx
		while ((idx = buf.indexOf('\n\n')) >= 0) {
			const raw = buf.slice(0, idx); buf = buf.slice(idx + 2)
			const m = raw.match(/^event: (.+)$/m); const et = m ? m[1].trim() : '?'
			if (et === 'response.completed' || et === 'response.failed' || et === 'response.incomplete') {
				terminal = et
				try { err = JSON.stringify(JSON.parse(raw.match(/^data: (.*)$/m)[1])?.response?.error || null).slice(0, 160) } catch { }
			}
		}
	}
	const dt = Date.now() - t0
	if (terminal === 'response.completed') { pass++; console.log(`#${i} ✅ completed ${dt}ms`) }
	else { fail++; console.log(`#${i} ❌ ${terminal || '(无终止)'} ${dt}ms err=${err}`) }
	await new Promise((r) => setTimeout(r, 2500))
}
console.log(`\n结果：${pass}/${N} 通过，${fail} 失败`)