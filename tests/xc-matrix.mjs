import { readFileSync } from 'node:fs'
const KEY = process.env.DSHA_XC_API_KEY
// 会话日志存的是 DSH 内部格式（无 type 字段）；线上格式需补 type:"function"
const TOOLS = JSON.parse(readFileSync('/tmp/run-code-tool.json', 'utf8')).map((t) => ({ type: 'function', ...t }))
const HEADERS = {
	authorization: `Bearer ${KEY}`,
	'content-type': 'application/json',
	accept: 'text/event-stream',
	'user-agent': 'codex_cli_rs/1.0.0 (Linux 6.6.0; x86_64)',
	originator: 'codex_cli_rs'
}
const base = {
	model: 'gpt-6.3-astra', stream: true, store: false,
	reasoning: { effort: 'high', summary: 'auto' },
	include: ['reasoning.encrypted_content'],
	parallel_tool_calls: true, truncation: 'auto',
	prompt_cache_key: 'matrix-probe-' + Date.now()
}
async function probe(label, body) {
	let res
	const t0 = Date.now()
	const bytes = JSON.stringify(body).length
	for (let attempt = 1; ; attempt++) {
		try {
			res = await fetch('https://api.relay-site.com/v1/responses', { method: 'POST', headers: HEADERS, body: JSON.stringify(body) })
			break
		} catch (e) {
			if (attempt >= 3) throw e
			console.log(`  [retry ${attempt}: ${e.cause?.code || e.message}]`)
			await new Promise((r) => setTimeout(r, 4000))
		}
	}
	console.log(`\n=== ${label} | status=${res.status} req=${(bytes / 1024) | 0}KB ===`)
	if (res.status !== 200) { console.log('  body:', (await res.text()).slice(0, 500)); return }
	if (!res.body) { console.log((await res.text()).slice(0, 300)); return }
	const reader = res.body.getReader(); const dec = new TextDecoder()
	let buf = '', events = 0, terminal = ''
	while (true) {
		const { value, done } = await reader.read()
		if (done) break
		buf += dec.decode(value, { stream: true })
		let idx
		while ((idx = buf.indexOf('\n\n')) >= 0) {
			const raw = buf.slice(0, idx); buf = buf.slice(idx + 2)
			const m = raw.match(/^event: (.+)$/m); const et = m ? m[1].trim() : '?'
			events++
			if (et === 'response.created') console.log(`  t+${Date.now() - t0}ms created`)
			else if (et === 'response.output_item.added') {
				try { const d = JSON.parse(raw.match(/^data: (.*)$/m)[1]); console.log(`  t+${Date.now() - t0}ms item.added ${d?.item?.type}${d?.item?.name ? ':' + d.item.name : ''}`) } catch { }
			}
			else if (et === 'response.completed' || et === 'response.failed' || et === 'response.incomplete') {
				terminal = et
				try { const d = JSON.parse(raw.match(/^data: (.*)$/m)[1]); console.log(`  t+${Date.now() - t0}ms ${et} status=${d?.response?.status} err=${JSON.stringify(d?.response?.error || null).slice(0, 160)}`) } catch { console.log(`  t+${Date.now() - t0}ms ${et}`) }
			}
		}
		if (Date.now() - t0 > 100000) { console.log('  [100s cap]'); try { await reader.cancel() } catch { } break }
	}
	console.log(`  => events=${events} terminal=${terminal || '(无终止事件，流直接结束)'}`)
}

await probe('R2 对照: 小请求无工具', {
	...base, instructions: 'You are a coding agent.',
	input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with exactly: matrix-ok' }] }],
	max_output_tokens: 2000
})

await probe('R1: 小请求+工具+强制调用', {
	...base, instructions: 'You are a coding agent. Use tools when useful.',
	input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run the run_code tool with code that prints hello-matrix. Exactly one tool call.' }] }],
	tools: TOOLS, tool_choice: 'auto', max_output_tokens: 8000
})

await probe('R4: turn-2 回声形态 (function_call+output)', {
	...base, instructions: 'You are a coding agent. Use tools when useful.',
	input: [
		{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run run_code to print hello, then confirm.' }] },
		{ type: 'function_call', call_id: 'call_matrix_001', name: 'run_code', arguments: JSON.stringify({ code: 'echo hello' }) },
		{ type: 'function_call_output', call_id: 'call_matrix_001', output: 'hello' }
	],
	tools: TOOLS, tool_choice: 'auto', max_output_tokens: 4000
})

const para = 'dsh-magisk 推送云端构建维护笔记：rootfs 叠加层、挂载脚本校验、插件预编译 lib、github 云端编译流程与常见失败排查。'
const pad = para.repeat(Math.ceil(1500 * 1024 / (para.length * 3)))
await probe('R3: 1.5MB 大体积+工具', {
	...base, instructions: 'You are a coding agent. Use tools when useful.',
	input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: pad + '\n\n现在：用 run_code 执行 echo hello-matrix。只调一次工具。' }] }],
	tools: TOOLS, tool_choice: 'auto', max_output_tokens: 8000
})
console.log('\n矩阵完成')
