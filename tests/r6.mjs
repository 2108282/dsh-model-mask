/**
 * R6：pi-ai 精确 wire 形状重建回放（openai-responses-shared.js prepareResponsesPrompt 对照）。
 * 与 R5 的差异：
 * - function_call：管道 id 拆分 {id: fc_*, call_id: call_*, status:"completed", arguments}
 * - function_call_output：call_id 取管道前段
 * - text：{id: msg_*(来自 textSignature, ≤64), phase, status:"completed", annotations:[]}
 * - reasoning：thinkingSignature 原样解析推送（wire item）
 * - 连续 user/message 记录合并为单条用户消息
 */
import { readFileSync, writeFileSync } from 'node:fs'

const KEY = process.env.DSHA_XC_API_KEY
const SESSION_ID = 'session-76200a26-e57c-497a-a2e7-9d403c91fe08'
const TOOLS = JSON.parse(readFileSync('/tmp/run-code-tool.json', 'utf8')).map((t) => ({ type: 'function', ...t }))
const UA = 'codex_cli_rs/1.0.0 (Linux 6.6.0; x86_64)'

const lines = readFileSync('/tmp/76200a26.jsonl', 'utf8').split('\n')
let instructions = []
const items = []
let pendingUser = null
const flushUser = () => { if (pendingUser?.length) items.push({ type: 'message', role: 'user', content: pendingUser }); pendingUser = null }

for (const l of lines) {
	if (!l) continue
	let o
	try { o = JSON.parse(l) } catch { continue }
	if ((o.seq ?? 0) >= 948) break
	const t = o.type
	if (t === 'system/message') {
		for (const b of o.data.message.content || []) if (b.type === 'text') instructions.push(b.text)
	} else if (t === 'user/message') {
		for (const b of o.data.content || o.data.message?.content || []) if (b.type === 'text') (pendingUser ??= []).push({ type: 'input_text', text: b.text })
	} else if (t === 'assistant/message') {
		flushUser()
		const blocks = o.data.message.content || []
		const rsReasoning = (o.data.message.source?.replayState?.blocks || []).filter((b) => b.type === 'reasoning')
		let rsIdx = 0
		for (const b of blocks) {
			if (b.type === 'reasoning') {
				const rsb = rsReasoning[rsIdx++]
				try { items.push(JSON.parse(rsb?.thinkingSignature || b.thinkingSignature)) } // wire item 原样
				catch { items.push({ type: 'reasoning', id: 'rs_' + items.length, summary: [] }) }
			} else if (b.type === 'text' && b.text) {
				let sig = {}
				try { sig = JSON.parse(b.textSignature || '{}') } catch { }
				let msgId = sig.id || ('msg_pi_r6_' + items.length)
				if (msgId.length > 64) msgId = 'msg_' + msgId.slice(-16)
				items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: b.text, annotations: [] }], status: 'completed', id: msgId, ...(sig.phase ? { phase: sig.phase } : {}) })
			} else if (b.type === 'tool-call') {
				const [callId, itemIdRaw] = String(b.id || '').split('|')
				const itemId = itemIdRaw?.startsWith('fc_') ? itemIdRaw : undefined
				items.push({ type: 'function_call', id: itemId, call_id: callId, name: b.name, status: 'completed', arguments: b.arguments || '{}' })
			}
		}
	} else if (t === 'tool/result') {
		flushUser()
		const d = o.data
		const [callId] = String(d.message?.toolCallId ?? d.message?.source?.callId ?? '').split('|')
		const out = (d.message?.content || []).map((b) => b.text || '').join('\n')
		items.push({ type: 'function_call_output', call_id: callId, output: out })
	}
}
flushUser()

const blobCount = items.filter((i) => i.type === 'reasoning' && i.encrypted_content).length
const callIds = items.filter((i) => i.type === 'function_call').map((i) => i.call_id)
const outIds = new Set(items.filter((i) => i.type === 'function_call_output').map((i) => i.call_id))
console.log(`R6 重建：items=${items.length} blobs=${blobCount} calls=${callIds.length}/${outIds.size} 配对缺口=${callIds.filter((c) => !outIds.has(c)).length}`)
writeFileSync('/tmp/r6-items.json', JSON.stringify({ instructions: instructions.join('\n\n'), items }))

// ---------- 回放 ----------
async function probe(label, input, extraHeaders = {}) {
	const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'text/event-stream', 'user-agent': UA, originator: 'codex_cli_rs', ...extraHeaders }
	const body = { model: 'gpt-6.3-astra', stream: true, store: false, reasoning: { effort: 'high', summary: 'auto' }, include: ['reasoning.encrypted_content'], parallel_tool_calls: true, truncation: 'auto', prompt_cache_key: SESSION_ID, tools: TOOLS, tool_choice: 'auto', max_output_tokens: 8000, instructions: instructions.join('\n\n'), input }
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
				try { const d = JSON.parse(raw.match(/^data: (.*)$/m)[1]); console.log(`  t+${Date.now() - t0}ms ${et} status=${d?.response?.status} err=${JSON.stringify(d?.response?.error || null).slice(0, 300)}`) } catch { console.log(`  t+${Date.now() - t0}ms ${et}`) }
			}
		}
		if (Date.now() - t0 > 110000) { console.log('  [110s cap]'); try { await reader.cancel() } catch { } break }
	}
	console.log(`  => events=${events} lastItem=${lastItem} terminal=${terminal || '(无终止事件)'}`)
}

const sessHeaders = { 'session-id': SESSION_ID, 'x-client-request-id': SESSION_ID }
await probe('R6 精确wire形状', items, sessHeaders)
console.log('\nR6 完成')