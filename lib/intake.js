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
 * 不做的事：不改写原话（契约那三条由 `sources.js` 把关）、不推进成长、不进身份文档、
 * 不替她形成判断——这里只负责「她读过的这一句，以后翻得到」。
 */

import { appendEvent, readEvents } from './store.js'
import { loadConfig, dateKey } from './settings.js'
import { normalizeSources, sourceMaterial } from './sources.js'
import { materialLineKey, materialLineOf } from './material.js'
import { looksLikeSecret } from './guard.js'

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
      if (alreadyIndexed(events, material.source, String(material.key))) return

      await appendEvent({ type: 'meta', text: line }, { day: 0, stage: 1, source: 'system' }, root)
      log('intake', `记下 ${src.name} 的一条素材`)
    } catch (err) {
      // 记账失败不影响这次工具调用，也不往她的上下文里塞半句。
      log('intake', `没记成：${String(err?.message ?? err).slice(0, 120)}`)
    }
  })
}
