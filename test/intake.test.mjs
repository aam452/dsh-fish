// 外部来源进账本（1.3.2）
//
// 为什么单开一页：素材契约（1.0.0）与来源适配（sources.js）都在，但全仓没有调用点，
// 别家工具返回的内容当轮可见、散了就没了。intake.js 补的就是这一口。
//
// 验六件事：
//   1. 没登记的工具，返回什么都不进来——仓库里不写任何具体工具名；
//   2. 登记过、又按契约返回的，落一行 `mat:<来源>:<key>`；
//   3. 普通文本不硬凑（只记原话，正文不进事件流）；
//   4. 看着像凭据的整条不收；
//   5. 不在她的会话里不收；
//   6. 同一个 key 只记一次。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerIntakeHooks, sourceForTool, hasSecretMaterial } from '../lib/intake.js'
import { readEvents } from '../lib/store.js'
import { deriveSelf } from '../lib/derive.js'

const TOOL = 'demo_read'

function withRoot(fn) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'fish-intake-'))
    try {
      writeFileSync(join(root, 'config.json'), JSON.stringify({
        tools: { sources: [{ name: 'demo', kind: 'opinion', tool: TOOL }] },
      }))
      const handlers = new Map()
      const ctx = { on: (name, fn) => { handlers.set(name, fn); return () => {} } }
      registerIntakeHooks(ctx, { root, isHer: (sid) => sid === 'her' })
      const fire = (value, { name = TOOL, isError = false, session = 'her' } = {}) =>
        handlers.get('tools/result')({ name, callId: 'c1', agent: { session } }, { isError, value })
      await fn({ root, fire })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}

const contract = (key = 'a-1') => JSON.stringify({
  dshFishMaterial: 1,
  source: 'demo',
  key,
  at: '2026-12-09',
  title: '一件看得见的东西',
  facts: [{ label: '作者', value: '某人' }],
  quotes: [{ text: '这句话是原话，一个字都不改。', by: '某人' }],
})

test('登记表：工具名对得上才算来源', () => {
  const sources = [{ name: 'demo', kind: 'opinion', tool: TOOL }]
  assert.equal(sourceForTool(sources, TOOL)?.name, 'demo')
  assert.equal(sourceForTool(sources, 'other_tool'), null)
  assert.equal(sourceForTool([], TOOL), null)
})

test('凭据检测：标题、原话、事实项任一处像凭据都算', () => {
  assert.equal(hasSecretMaterial({ title: 'x', quotes: [{ text: '普通一句' }] }), false)
  assert.equal(hasSecretMaterial({ quotes: [{ text: 'sk-abcdefghijklmnopqrstuvwx' }] }), true)
})

test('按契约返回的工具 → 落一行 mat:<来源>:<key>', withRoot(async ({ root, fire }) => {
  await fire(contract('a-1'))
  const { events } = await readEvents(root)
  const line = events.map((e) => String(e.text ?? '')).find((t) => t.startsWith('mat:'))
  assert.ok(line, '要有一行素材索引')
  assert.ok(line.startsWith('mat:demo:a-1 '), `实际是：${line}`)
  const payload = JSON.parse(line.slice(line.indexOf(' ') + 1))
  assert.equal(payload.t, '一件看得见的东西')
  assert.equal(payload.q.length, 1)
  assert.equal(payload.q[0].x, '这句话是原话，一个字都不改。')
}))

test('没登记的工具：一个字都不写', withRoot(async ({ root, fire }) => {
  await fire(contract('a-2'), { name: 'unregistered_tool' })
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => String(e.text ?? '').startsWith('mat:')).length, 0)
}))

test('普通文本不硬凑：没有原话就不落索引', withRoot(async ({ root, fire }) => {
  await fire('这里只是一段没按形状返回的话。')
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => String(e.text ?? '').startsWith('mat:')).length, 0)
}))

test('看着像凭据的素材：整条不收', withRoot(async ({ root, fire }) => {
  await fire(JSON.stringify({
    source: 'demo',
    key: 'b-1',
    quotes: [{ text: 'SESSDATA=abcdefghijklmnop' }],
  }))
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => String(e.text ?? '').startsWith('mat:')).length, 0)
}))

test('不在她的会话里：不收', withRoot(async ({ root, fire }) => {
  await fire(contract('c-1'), { session: 'someone-else' })
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => String(e.text ?? '').startsWith('mat:')).length, 0)
}))

test('同一个 key 只记一次', withRoot(async ({ root, fire }) => {
  await fire(contract('d-1'))
  await fire(contract('d-1'))
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => String(e.text ?? '').startsWith('mat:')).length, 1)
}))

test('落进来的素材能被派生层认出来（带 source，key 仍是原样的 id）', withRoot(async ({ root, fire }) => {
  await fire(contract('e-1'))
  const { events } = await readEvents(root)
  const model = deriveSelf(events)
  const hit = (model.materials ?? []).find((m) => m.key === 'e-1')
  assert.ok(hit, '派生层要收得到这条')
  assert.equal(hit.source, 'demo')
  assert.equal(hit.title, '一件看得见的东西')
}))
