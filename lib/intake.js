/**
 * intake.js —— 外部工具读到的东西，进她的账本（1.3.2）
 *
 * 为什么要有这一页：素材契约（`lib/contract.js`）从 1.0.0 起就在，`lib/sources.js`
 * 也把「来源 → 素材」的适配写好了，但**全仓没有一个调用点**——第三方工具返回的东西
 * 当轮她看得见，散了就没了：不进 `events.jsonl`、不能引原话、不算成长、`her_recall`
 * 翻不到。这一页补的就是那个缺口：工具交回的值 → 契约校验 → 一行素材索引。
 *
 * 三条边界：
 *   1. **只认设置里登记过的来源**。哪个工具算来源、算哪一类（事实/观点/虚构），
 *      由 `tools.sources` 说，**不由工具自己说**。没登记的工具，返回什么都不进来——
 *      这也是「不把具体工具名写死进代码」的那条线：仓库里一个字都不提谁家的 CLI。
 *   2. **只在她自己的会话里收**。你在别的工作区用同一个工具做的事，不该长进她身上。
 *   3. **不合规就什么都不发生**。不是素材形状、缺来源缺 key、命中凭据，一律当没看见，
 *      这次工具调用本身不受影响（不抛错、不改返回值）。
 *
 * 不做的事：不改写原话（契约那三条由 `sources.js` 把关）、不推进成长、不替她形成判断。
 *
 * 进不进身份文档：**跟 B 站同一条路**（2026-12-10 用户定的「同一层级」）。
 * B 站那条路是 `voice` 事件——评论区里别人的一句话，被 derive 挑成 `freshVoice`，
 * 进身份文档「## 你读到的一句话」（**不看 anchor 开关**，只看 `browse.voices`）。
 * 所以这里除了落素材索引，也从原话里按同一套规则挑一条落 `voice`。
 * 素材索引（`mat:`）那条路跟 B 站一样只在 anchor 打开时才进身份段——两边口径一致。
 */

import { appendEvent, readEvents } from './store.js'
import { loadConfig, dateKey } from './settings.js'
import { normalizeSources, sourceMaterial } from './sources.js'
import { materialLineKey, materialLineOf } from './material.js'
import { looksLikeSecret } from './guard.js'
import { recordVoice } from './voices.js'
import { envelopeOf } from './derive.js'

/**
 * 账本里是不是已经有这条素材了。
 *
 * 按 `来源:key` 比，不只看 key——两家来源可能碰巧用了同一个 id，只看 key 会把
 * 后来那条当成重复吞掉。B 站的老行 `mat:bili:BV…` 也走这条，判据一样。
 */
function alreadyIndexed(events, source, key) {
  const want = `${source}:${key}`
  for (const e of events ?? []) {
    if (e?.type !== 'meta') continue
    const k = materialLineKey(e.text)
    if (k && `${k.source}:${k.key}` === want) return true
  }
  return false
}

/** 工具名 → 登记过的来源；没登记返回 null。 */
export function sourceForTool(sources, toolName) {
  const want = String(toolName ?? '').trim()
  if (!want) return null
  return (Array.isArray(sources) ? sources : []).find((s) => s && s.tool === want) ?? null
}

/**
 * 这条素材里有没有像凭据/门牌的句子。有就整条不进账——宁可少记一条，
 * 也不把一串 key 抄进事件流（事件流只追加，写进去撤不回来）。
 */
export function hasSecretMaterial(m) {
  const texts = []
  if (m?.title) texts.push(String(m.title))
  for (const q of m?.quotes ?? []) texts.push(String(q?.text ?? ''))
  for (const f of m?.facts ?? []) texts.push(`${f?.label ?? ''} ${f?.value ?? ''}`)
  return texts.some((t) => t && looksLikeSecret(t).hit)
}

function sessionOf(exec) {
  const s = exec?.agent?.session
  if (typeof s === 'string') return s
  return String(s?.id ?? exec?.agent?.sessionId ?? exec?.session?.id ?? exec?.sessionId ?? '')
}

/**
 * 把素材里的原话交给 `recordVoice`：跟 B 站同一套规则（一天最多一条、
 * 同一句 30 天不重复、优先跨视频重复 / 高赞短句 / 25% 随机、`browse.voices` 总开关）。
 *
 * 为什么要绕成 packs 那个形状：不另写一套挑句规则。两边一旦分叉，
 * 就会出现「B 站留得下、抖音留不下」这种说不清哪个对的问题。
 */
async function recordMaterialVoice({ material, events, cfg, root, sessionId, log }) {
  const quotes = (material?.quotes ?? []).filter((q) => q && String(q.text ?? '').trim())
  if (!quotes.length) return null
  const packs = [{
    // `bvid` 这个字段名是 B 站留下的叫法，这里装的是「这一条素材的 id」；
    // 星图按它把这句话连回那条素材（memorymap 用 material.key 索引）。
    video: { bvid: String(material.key ?? '') },
    comments: quotes.map((q) => ({ text: q.text, like: q.like, user: q.by })),
  }]
  // day/stage 用信封现算：传 0 会让「7 天内读到的那句」永远算不出新鲜度。
  const { day, stage } = envelopeOf(events, { growthDays: cfg?.growthDays })
  try {
    return await recordVoice({ packs, events, model: { day, stage }, root, cfg, sessionId })
  } catch (err) {
    log('intake', `voice 没记成：${String(err?.message ?? err).slice(0, 120)}`)
    return null
  }
}

/**
 * 挂一个观察点：工具交回的值里，登记过的来源按素材契约进来的，落一行索引。
 *
 * 拿不到会话、不在她的会话里、开关没登记，一律直接返回——这里不是权限层，
 * 只是记账层；失败就当作没发生过。
 *
 * @param {any} ctx 宿主上下文
 * @param {{ root: string, isHer?: (sessionId: string) => boolean, log?: (...a: any[]) => void }} o
 */
export function registerIntakeHooks(ctx, { root, isHer = () => true, log = () => {} } = {}) {
  if (!ctx?.on) return () => {}
  return ctx.on('tools/result', async (exec, result) => {
    try {
      if (result?.isError === true) return
      const name = String(exec?.name ?? '')
      if (!name) return
      const sid = sessionOf(exec)
      if (sid && !isHer(sid)) return

      const { config } = await loadConfig(root)
      const sources = normalizeSources(config?.tools?.sources)
      if (!sources.length) return
      const src = sourceForTool(sources, name)
      if (!src) return

      const value = result?.value
      if (value === undefined || value === null) return
      const material = sourceMaterial(value, { name: src.name, kind: src.kind })
      if (!material) return
      if (hasSecretMaterial(material)) {
        log('intake', `跳过 ${src.name} 的一条素材：看着带凭据`)
        return
      }

      const line = materialLineOf(material, { date: dateKey() })
      if (!line) return

      const { events } = await readEvents(root)
      const deduped = alreadyIndexed(events, material.source, String(material.key))
      if (!deduped) {
        await appendEvent({ type: 'meta', text: line }, { day: 0, stage: 1, source: 'system' }, root)
        log('intake', `记下 ${src.name} 的一条素材`)
      }

      // 「你读到的一句话」（2026-12-10）：跟 B 站同一条路。只在**这条素材是新的**时候
      // 才挑一句，否则同一次工具调用重跑会把 30 天去重表刷掉、不断替换掉她眼前那一句。
      if (!deduped) {
        const voice = await recordMaterialVoice({ material, events, cfg: config, root, sessionId: sid, log })
        if (voice) log('intake', `留了一句读到的话（${voice.why ?? '?'}）`)
      }
    } catch (err) {
      // 记账失败不影响这次工具调用，也不往她的上下文里塞半句。
      log('intake', `没记成：${String(err?.message ?? err).slice(0, 120)}`)
    }
  })
}
