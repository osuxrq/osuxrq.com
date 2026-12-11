import { parseOsuFile } from './osuBeatmap.js'

/**
 * osu.direct 数据加载。
 *
 * - 谱面：https://osu.direct/api/osu/{beatmapID}
 * - 只有 beatmapsetID 时：https://osu.direct/api/s/{beatmapsetID}
 *   （从谱面集里挑一个难度，再请求上面的单图 .osu）
 */

const MODE_MAP = {
  o: 0,
  t: 1,
  c: 2,
  f: 2,
  m: 3,
}

const setCache = new Map()
const mapTextCache = new Map()
const parsedMapCache = new Map()

const fetchJson = async (url) => {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`请求失败（${response.status}）`)
  }
  return response.json()
}

const extractDifficultyName = (preview) => {
  const match = preview?.match(/\[([^\]]+)]\s*$/)
  return match ? match[1].trim() : ''
}

const modeNumber = (mode) => {
  if (typeof mode === 'number') return mode
  return MODE_MAP[mode?.toString()?.charAt(0)?.toLowerCase()] ?? 0
}

async function getBeatmapSet(sid) {
  if (setCache.has(sid)) return setCache.get(sid)

  const promise = fetchJson(`https://osu.direct/api/s/${sid}`).catch((error) => {
    setCache.delete(sid)
    throw error
  })

  setCache.set(sid, promise)
  return promise
}

/**
 * 只有 set id 的卡片：按模式 / 难度名 / 星数选一张图。
 */
async function resolveBeatmapId({ sid, bid, mode, star, preview }) {
  if (bid != null && bid !== '' && bid !== '0') {
    return { bid: bid.toString(), child: null }
  }

  if (!sid || sid === '0') {
    throw new Error('缺少谱面编号')
  }

  const set = await getBeatmapSet(sid)
  const children = Array.isArray(set?.ChildrenBeatmaps) ? set.ChildrenBeatmaps : []
  if (children.length === 0) {
    throw new Error('这个谱面集里没有可用的难度')
  }

  const wantedMode = modeNumber(mode)
  const difficultyName = extractDifficultyName(preview)
  const starValue = Number(star)

  let candidates = children.filter((child) => child.Mode === wantedMode)
  if (candidates.length === 0) candidates = children

  if (difficultyName) {
    const exact = candidates.find(
        (child) => child.DiffName?.toLowerCase() === difficultyName.toLowerCase(),
    )
    if (exact) return { bid: exact.BeatmapID.toString(), child: exact }
  }

  if (Number.isFinite(starValue) && starValue > 0) {
    const closest = [...candidates].sort(
        (a, b) => Math.abs(a.DifficultyRating - starValue) - Math.abs(b.DifficultyRating - starValue),
    )[0]
    if (closest) return { bid: closest.BeatmapID.toString(), child: closest }
  }

  return { bid: candidates[0].BeatmapID.toString(), child: candidates[0] }
}

const MODE_CHARS = ['o', 't', 'c', 'm']

/**
 * 谱面集内所有难度，按「模式 → mania 键数 → 星数」排序。
 * 顺序：osu(0) < taiko(1) < catch(2) < mania(3)；
 * mania 内按 key 数从小到大。
 * @returns {Promise<{bid:string, mode:number, modeChar:string, name:string, star:number, keys:number}[]>}
 */
export async function loadBeatmapSetDifficulties({ sid }) {
  if (!sid || sid === '0') return []

  try {
    const set = await getBeatmapSet(sid)
    const children = Array.isArray(set?.ChildrenBeatmaps) ? set.ChildrenBeatmaps : []

    return children
        .map((child) => {
          const mode = Number(child.Mode) || 0
          return {
            bid: child.BeatmapID?.toString() ?? '',
            mode,
            modeChar: MODE_CHARS[mode] ?? 'o',
            name: child.DiffName || '',
            star: Number(child.DifficultyRating) || 0,
            keys: Math.max(1, Math.round(Number(child.CS) || 4)),
          }
        })
        .filter((item) => item.bid)
        .sort((a, b) => {
          if (a.mode !== b.mode) return a.mode - b.mode
          // mania 按键数从小到大，同键数再按星数
          if (a.mode === 3 && a.keys !== b.keys) return a.keys - b.keys
          return a.star - b.star || Number(a.bid) - Number(b.bid)
        })
  } catch {
    return []
  }
}

async function getBeatmapText(bid) {
  if (mapTextCache.has(bid)) return mapTextCache.get(bid)

  const promise = fetch(`https://osu.direct/api/osu/${bid}`).then(async (response) => {
    if (!response.ok) throw new Error(`谱面下载失败（${response.status}）`)
    const text = await response.text()
    if (!/^\uFEFF?\s*osu file format/m.test(text)) {
      throw new Error('谱面文件格式不正确')
    }
    return text
  }).catch((error) => {
    mapTextCache.delete(bid)
    throw error
  })

  mapTextCache.set(bid, promise)
  return promise
}

async function getParsedMap(bid) {
  if (parsedMapCache.has(bid)) return parsedMapCache.get(bid)

  const text = await getBeatmapText(bid)
  const map = parseOsuFile(text)
  parsedMapCache.set(bid, map)
  return map
}

async function getSongLengthSeconds(bid, child) {
  if (child?.TotalLength > 0) return child.TotalLength

  try {
    const info = await fetchJson(`https://osu.direct/api/b/${bid}`)
    return Number(info?.TotalLength) || 0
  } catch {
    return 0
  }
}

/**
 * @returns {Promise<{bid: string, map: object, previewStart: number, fallback: boolean}>}
 */
export async function loadBeatmapPreviewData({ sid, bid, mode, star, preview }) {
  const resolved = await resolveBeatmapId({ sid, bid, mode, star, preview })
  const map = await getParsedMap(resolved.bid)

  let previewStart = map.previewStart
  let fallback = false

  if (previewStart == null) {
    fallback = true
    const songLength = await getSongLengthSeconds(resolved.bid, resolved.child)
    const duration = songLength > 0 ? songLength * 1000 : map.duration
    previewStart = Math.max(0, duration * 0.4)
  }

  return {
    bid: resolved.bid,
    map,
    previewStart,
    fallback,
  }
}
