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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerIntakeHooks, sourceForTool, hasSecretMaterial } from '../lib/intake.js'
import { readEvents } from '../lib/store.js'
import { deriveSelf } from '../lib/derive.js'
import { personaLine } from '../lib/persona.js'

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

// ---------------------------------------------------------------------------
// 2026-12-10：跟 B 站同一层级（用户定的口径）
//
// B 站进身份文档靠的是 `voice` 事件（评论区里别人的一句话 → 「你读到的一句话」），
// 那条路**不看 anchor 开关**；`mat:` / `looked:` 两条只在 anchor 打开时才进身份段。
// 抖音原来只落了 `mat:`，等于比 B 站少一条路——这一条把它钉住。
// ---------------------------------------------------------------------------

const voiced = (key = 'v-1') => JSON.stringify({
  dshFishMaterial: 1,
  source: 'demo',
  key,
  title: '一件看得见的东西',
  // 赞数过 VOICE_MIN_LIKE（800）才走 'liked' 那条确定分支；
  // 没有赞数是 25% 随机，测试会飘。
  quotes: [{ text: '这句话是原话，一个字都不改。', by: '某人', like: 1200 }],
})

test('外部来源也留一句「读到的话」：进身份文档，不看 anchor', withRoot(async ({ root, fire }) => {
  await fire(voiced('v-1'))
  const { events } = await readEvents(root)
  const voice = events.find((e) => e.type === 'voice')
  assert.ok(voice, '要落一条 voice 事件（跟 B 站同一条路）')
  assert.equal(voice.text, '这句话是原话，一个字都不改。')
  assert.equal(String(voice.refs?.[0] ?? ''), 'v-1', 'refs 指向那条素材，星图靠它连回来')

  const model = deriveSelf(events)
  assert.ok(model.freshVoice, '派生层要挑得出「这次摆在眼前的那一句」')

  const doc = personaLine(model, { anchor: false })
  assert.match(doc, /## 你读到的一句话/, 'anchor 关着也要有这一段')
  assert.match(doc, /这句话是原话，一个字都不改。/)
  assert.match(doc, /陌生人在评论区写的/, '要说清这是别人说的，不是她说的')
}))

test('出身的开关跟 B 站共用同一个：关掉就不再留', withRoot(async ({ root, fire }) => {
  const cfgPath = join(root, 'config.json')
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'))
  cfg.browse = { voices: false }
  writeFileSync(cfgPath, JSON.stringify(cfg))
  await fire(voiced('v-2'))
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => e.type === 'voice').length, 0, 'browse.voices 关着就不留')
  assert.ok(events.some((e) => String(e.text ?? '').startsWith('mat:')), '素材索引仍然照记')
}))

test('同一条素材只留一句：重跑不会把她眼前那句换掉', withRoot(async ({ root, fire }) => {
  await fire(voiced('v-3'))
  await fire(voiced('v-3'))
  const { events } = await readEvents(root)
  assert.equal(events.filter((e) => e.type === 'voice').length, 1)
}))
