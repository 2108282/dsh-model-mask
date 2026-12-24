/**
 * R5：从 76200a26 会话日志重建 turn-3 的真实线上请求并回放。
 * R5a 完整（含 encrypted_content blob + session-id 头）
 * R5b 去 blob（reasoning 项只留 summary）
 * R5c 截断（前 15 个 item，小体积对照）
 */
import { readFileSync, writeFileSync } from 'node:fs'

const KEY = process.env.DSHA_XC_API_KEY
const SESSION_ID = 'session-76200a26-e57c-497a-a2e7-9d403c91fe08'
const TOOLS = JSON.parse(readFileSync('/tmp/run-code-tool.json', 'utf8')).map((t) => ({ type: 'function', ...t }))
const UA = 'codex_cli_rs/1.0.0 (Linux 6.6.0; x86_64)'

// ---------- 重建 ----------
const lines = readFileSync('/tmp/76200a26.jsonl', 'utf8').split('\n')
let instructions = []
const items = []
for (const l of lines) {
	if (!l) continue
	let o
	try { o = JSON.parse(l) } catch { continue }
	if ((o.seq ?? 0) >= 948) break // turn-3 的 REQ-HDR 起不再收
	const t = o.type
	if (t === 'system/message') {
		for (const b of o.data.message.content || []) if (b.type === 'text') instructions.push(b.text)
	} else if (t === 'user/message') {
		const content = []
		for (const b of o.data.content || o.data.message?.content || []) {
			if (b.type === 'text') content.push({ type: 'input_text', text: b.text })
		}
		if (content.length) items.push({ type: 'message', role: 'user', content })
	} else if (t === 'assistant/message') {
		const blocks = o.data.message.content || []
		// wire 形状 reasoning 项在 replayState.blocks[].thinkingSignature（JSON 字符串，
		// 含 {id, summary, content, encrypted_content}）；content 块按序配对
		const rsReasoning = (o.data.message.source?.replayState?.blocks || []).filter((b) => b.type === 'reasoning')
		let rsIdx = 0
		for (const b of blocks) {
			if (b.type === 'reasoning') {
				const rsb = rsReasoning[rsIdx++]
				let sig = {}
				try { sig = JSON.parse(rsb?.thinkingSignature || b.thinkingSignature || '{}') } catch { }
				const item = { type: 'reasoning', id: sig.id || ('rs_' + items.length), summary: sig.summary || (b.text ? [{ type: 'summary_text', text: b.text }] : []) }
				if (sig.encrypted_content) item.encrypted_content = sig.encrypted_content
				items.push(item)
			} else if (b.type === 'text' && b.text) {
				items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: b.text }] })
			} else if (b.type === 'tool-call') {
				items.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: b.arguments || '{}' })
			}
		}
	} else if (t === 'tool/result') {
		const d = o.data
		const out = (d.message?.content || []).map((b) => b.text || '').join('\n')
		items.push({ type: 'function_call_output', call_id: d.message?.toolCallId ?? d.message?.source?.callId, output: out })
	}
}
writeFileSync('/tmp/r5-items.json', JSON.stringify({ instructions: instructions.join('\n\n'), items }))
const blobCount = items.filter((i) => i.encrypted_content).length
const bodyBytes = JSON.stringify({ instructions: instructions.join('\n\n'), items }).length
console.log(`重建：items=${items.length}（reasoning blob ${blobCount} 个） instructions=${(instructions.join('').length / 1024) | 0}KB body≈${(bodyBytes / 1024) | 0}KB`)
// 本地配对校验：每个 function_call 必须有对应 output
const callIds = items.filter((i) => i.type === 'function_call').map((i) => i.call_id)
const outIds = new Set(items.filter((i) => i.type === 'function_call_output').map((i) => i.call_id))
const orphans = callIds.filter((c) => !outIds.has(c))
const dangling = [...outIds].filter((c) => !callIds.includes(c))
console.log(`配对校验：calls=${callIds.length} outputs=${outIds.size} 孤儿call=${orphans.length} 悬空output=${dangling.length}`)
if (orphans.length) console.log('  孤儿示例:', orphans.slice(0, 3))
if (dangling.length) console.log('  悬空示例:', dangling.slice(0, 3))

// ---------- 回放 ----------
const base = {
	model: 'gpt-6.3-astra', stream: true, store: false,
	reasoning: { effort: 'high', summary: 'auto' },
	include: ['reasoning.encrypted_content'],
	parallel_tool_calls: true, truncation: 'auto',
	prompt_cache_key: SESSION_ID,
	tools: TOOLS, tool_choice: 'auto', max_output_tokens: 8000
}
async function probe(label, input, extraHeaders = {}) {
	const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'text/event-stream', 'user-agent': UA, originator: 'codex_cli_rs', ...extraHeaders }
	const body = { ...base, instructions: instructions.join('\n\n'), input }
	const bytes = JSON.stringify(body).length
	let res
	for (let attempt = 1; ; attempt++) {
		try { res = await fetch('https://api.relay-site.com/v1/responses', { method: 'POST', headers, body: JSON.stringify(body) }); break }
		catch (e) { if (attempt >= 3) throw e; console.log(`  [retry ${attempt}: ${e.cause?.code || e.message}]`); await new Promise((r) => setTimeout(r, 4000)) }
	}
	console.log(`\n=== ${label} | status=${res.status} req=${(bytes / 1024) | 0}KB ===`)
	if (res.status !== 200) { console.log('  body:', (await res.text()).slice(0, 400)); return }
	const reader = res.body.getReader(); const dec = new TextDecoder()
	let buf = '', events = 0, terminal = '', lastItem = ''
	const t0 = Date.now()
	while (true) {
		const { value, done } = await reader.read()
		if (done) break
		buf += dec.decode(value, { stream: true })
		let idx
		while ((idx = buf.indexOf('\n\n')) >= 0) {
			const raw = buf.slice(0, idx); buf = buf.slice(idx + 2)
			const m = raw.match(/^event: (.+)$/m); const et = m ? m[1].trim() : '?'
			events++
			if (et === 'response.output_item.added') { try { const d = JSON.parse(raw.match(/^data: (.*)$/m)[1]); lastItem = `${d?.item?.type}${d?.item?.name ? ':' + d.item.name : ''}`; console.log(`  t+${Date.now() - t0}ms item.added ${lastItem}`) } catch { } }
			else if (et === 'response.completed' || et === 'response.failed' || et === 'response.incomplete') {
				terminal = et
				try { const d = JSON.parse(raw.match(/^data: (.*)$/m)[1]); console.log(`  t+${Date.now() - t0}ms ${et} status=${d?.response?.status} err=${JSON.stringify(d?.response?.error || null).slice(0, 200)}`) } catch { console.log(`  t+${Date.now() - t0}ms ${et}`) }
			}
		}
		if (Date.now() - t0 > 110000) { console.log('  [110s cap]'); try { await reader.cancel() } catch { } break }
	}
	console.log(`  => events=${events} lastItem=${lastItem} terminal=${terminal || '(无终止事件)'}`)
}

const noblob = items.map((i) => { if (i.type !== 'reasoning') return i; const { encrypted_content, ...rest } = i; return rest })
const sessHeaders = { 'session-id': SESSION_ID, 'x-client-request-id': SESSION_ID }

await probe('R5a 完整重建(含blob+session头)', items, sessHeaders)
await probe('R5b 去blob', noblob, sessHeaders)
await probe('R5c 截断前15项', items.slice(0, 15), sessHeaders)
console.log('\nR5 完成')
