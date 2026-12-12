/**
 * osu! 打击音效加载与播放。
 *
 * 资源来自用户提供的 OWC skin remake，放在 .vuepress/public/skin/owc/。
 * 这里只负责：预加载 -> 按 note 的 sample set / hitsound 标记播放。
 */

export const SAMPLE_SET_NAMES = {
  1: 'normal',
  2: 'soft',
  3: 'drum',
}

const SOUND_TYPES = [
  'hitnormal',
  'hitclap',
  'hitfinish',
  'hitwhistle',
  'slidertick',
]

const EXTRA_SOUNDS = [
  'spinnerspin',
  'spinnerbonus',
]

export const DEFAULT_SKIN_BASE = '/skin/owc/'

// 整个站点共用一个 AudioContext。
// 必须在真实用户点击事件里创建 / resume，否则普通浏览器会一直 suspended，
// 音效节点虽然 start 了但完全没声音。
let sharedAudioContext = null

// 正在播放的 BGM 之外的音效节点。暂停 / seek / 关闭时需要立刻全部掐断。
const activeSources = new Set()

export function getHitsoundAudioContext() {
  if (typeof window === 'undefined') return null
  if (sharedAudioContext) return sharedAudioContext

  const AudioContextClass = window.AudioContext || window.webkitAudioContext
  if (!AudioContextClass) return null

  try {
    sharedAudioContext = new AudioContextClass()
  } catch {
    sharedAudioContext = null
  }
  return sharedAudioContext
}

/**
 * 在点击事件里同步调用，确保 AudioContext 从 suspended 变成 running。
 */
export function unlockHitsoundAudio() {
  const context = getHitsoundAudioContext()
  if (!context) return null
  if (context.state === 'suspended') {
    context.resume().catch(() => {})
  }
  return context
}

/**
 * @param {AudioContext} context
 * @param {string} base
 * @returns {Promise<Record<string, AudioBuffer>>}
 */
export async function loadHitsounds(context, base = DEFAULT_SKIN_BASE) {
  const entries = []

  for (const setName of Object.values(SAMPLE_SET_NAMES)) {
    for (const type of SOUND_TYPES) {
      const key = `${setName}-${type}`
      entries.push([key, `${base}${key}.ogg`])
    }
  }
  for (const type of EXTRA_SOUNDS) {
    entries.push([type, `${base}${type}.ogg`])
  }

  const buffers = {}

  await Promise.all(entries.map(async ([key, url]) => {
    try {
      const response = await fetch(url)
      if (!response.ok) return
      const data = await response.arrayBuffer()
      buffers[key] = await context.decodeAudioData(data)
    } catch {
      // 单个音效缺失不应该影响整个预览
    }
  }))

  return buffers
}

const sampleSetName = (number) => SAMPLE_SET_NAMES[number] || 'normal'

const collectHitSounds = (hitSound, normalSet, additionSet) => {
  const sounds = []

  if (hitSound & 2) sounds.push([additionSet, 'hitwhistle'])
  if (hitSound & 4) sounds.push([additionSet, 'hitfinish'])
  if (hitSound & 8) sounds.push([additionSet, 'hitclap'])

  if (sounds.length === 0) {
    sounds.push([normalSet, 'hitnormal'])
  }

  return sounds
}

/**
 * 一个 note 实际要播放的命中音效。
 * 与 osu! 默认行为一致：有 whistle/clap/finish 时不再额外叠 hitnormal。
 */
export function getObjectHitSounds(object) {
  return collectHitSounds(
      object.hitSound,
      sampleSetName(object.normalSampleSet),
      sampleSetName(object.additionSampleSet),
  )
}

/**
 * 滑条某个边缘（0 = 头部，1..slides-1 = 折返，slides = 尾部）的命中音效。
 *
 * edgeSounds / edgeSets 缺省时，所有边缘都沿用滑条自身的 hitSound 与采样组，
 * 和 osu! 的 legacy 解析行为一致。
 */
export function getSliderEdgeHitSounds(object, edgeIndex = 0) {
  const edgeSound = object.edgeSounds?.[edgeIndex]
  const hitSound = Number.isFinite(edgeSound) ? edgeSound : object.hitSound
  const edgeSet = object.edgeSets?.[edgeIndex]

  const normalSet = edgeSet?.normalSet || object.normalSampleSet
  // additionSet 为 0 时跟随该边缘的 normalSet（而不是沿用物件头部的 additionSet）
  const additionSet = edgeSet
      ? (edgeSet.additionSet || normalSet)
      : object.additionSampleSet

  return collectHitSounds(
      hitSound,
      sampleSetName(normalSet),
      sampleSetName(additionSet),
  )
}

/**
 * 滑条折返点与滑条尾的绝对时间（毫秒）。
 * 返回的 edgeIndex 可直接传给 getSliderEdgeHitSounds。
 */
export function getSliderEdgeTimes(object) {
  if (!object.isSlider || !(object.duration > 0)) return []

  const slides = Math.max(1, object.slides)
  const edges = []

  // 头部（edge 0）由物件本身的击打音效负责，这里只补折返和尾部
  for (let edgeIndex = 1; edgeIndex <= slides; edgeIndex++) {
    edges.push({
      time: object.time + object.duration * edgeIndex,
      edgeIndex,
    })
  }

  return edges
}

/**
 * 滑条 tick 的绝对时间（毫秒）。
 */
export function getSliderTickTimes(object) {
  if (!object.isSlider || !(object.duration > 0) || !(object.beatLength > 0)) {
    return []
  }

  const tickRate = object.sliderTickRate > 0 ? object.sliderTickRate : 1
  const step = object.beatLength / tickRate
  if (!(step > 0)) return []

  const slides = Math.max(1, object.slides)
  const times = []
  const endPadding = step * 0.25

  for (let slide = 0; slide < slides; slide++) {
    const slideStart = object.time + slide * object.duration
    for (let offset = step; offset < object.duration - endPadding; offset += step) {
      times.push(slideStart + offset)
    }
  }

  return times
}

export function playHitsound(context, buffers, setName, type, volume = 0.4, when = 0) {
  if (!context || !buffers) return null
  const buffer = buffers[`${setName}-${type}`]
  if (!buffer) return null

  try {
    const source = context.createBufferSource()
    const gain = context.createGain()
    gain.gain.value = Math.max(0, Math.min(1, volume))
    source.buffer = buffer
    source.connect(gain)
    gain.connect(context.destination)

    activeSources.add(source)
    source.onended = () => {
      activeSources.delete(source)
    }

    // when 是 AudioContext 时间轴上的绝对时间；0 表示立即播放
    source.start(Math.max(when || 0, context.currentTime))
    return source
  } catch {
    return null
  }
}

/**
 * 立刻停止所有正在播放的打击音效。
 * 暂停、拖动进度条、关闭预览时调用。
 */
export function stopAllHitsounds() {
  for (const source of activeSources) {
    try {
      source.onended = null
      source.stop()
    } catch {
      // 已经停止的节点忽略
    }
    try {
      source.disconnect()
    } catch {
      // 忽略
    }
  }
  activeSources.clear()
}
