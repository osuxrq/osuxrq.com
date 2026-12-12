import { reactive, readonly } from 'vue'

/**
 * 谱面预览弹框的全局状态。
 *
 * 整站可能同时存在上千个 Beatmap 卡片，预览面板本身只挂载一次
 *（BeatmapPreview 被注册成 rootComponent），卡片只负责把数据写进这里。
 */
const state = reactive({
  open: false,
  key: '',
  sid: '',
  bid: '',
  preview: '',
  title: '',
  artist: '',
  creator: '',
  difficulty: '',
  mode: 'o',
  star: 0,
  rate: 1,
  targetUrl: '',
  audioUrl: '',
  /**
   * 预览音频的容器格式。
   *
   * b.ppy.sh 的预览已经改版为 Ogg Vorbis：URL 后缀虽然还是 .mp3，
   * 但响应头是 audio/ogg。这里记录容器格式；时序 offset 不按容器取，
   * 而是按转码前的源音频格式（.osu 的 AudioFilename）取。
   */
  previewAudioFormat: 'ogg',
  anchor: null,
  playing: false,
  /**
   * 卡片按钮在 0.5s 内被再次点击时递增：
   * 预览面板收到后立即放弃试听音频，切换到完整谱面模式。
   */
  fullRequest: 0,
})

// DOM 元素不放进 reactive，避免 Vue 去代理整个节点
let anchorElement = null

export const previewState = readonly(state)

const toRect = (element) => {
  if (!element || typeof element.getBoundingClientRect !== 'function') return null

  // 用 offset 链取布局位置，而不是 getBoundingClientRect：
  // 按钮 hover/active 的 transform（以及卡片按压的 scale）会让点击瞬间的
  // 边界框偏移。锚点必须基于按钮默认状态下的中心和尺寸。
  let left = 0
  let top = 0
  let node = element
  while (node) {
    left += node.offsetLeft || 0
    top += node.offsetTop || 0
    node = node.offsetParent
  }

  const fallbackRect = element.getBoundingClientRect()
  const width = element.offsetWidth || fallbackRect.width
  const height = element.offsetHeight || fallbackRect.height

  left -= window.scrollX
  top -= window.scrollY

  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  }
}

const buildKey = (payload) => {
  if (payload?.key) return payload.key
  if (payload?.bid != null && payload.bid !== '') return `b${payload.bid}`
  return `s${payload?.sid ?? ''}`
}

const buildAudioUrl = (sid) => {
  const value = sid?.toString() ?? ''
  return value && value !== '0' ? `https://b.ppy.sh/preview/${value}.mp3` : ''
}

// b.ppy.sh 预览现在返回 Ogg Vorbis（后缀仍是 .mp3），内部按 ogg 处理
const PREVIEW_AUDIO_FORMAT = 'ogg'

export function setPreviewPlaying(playing) {
  state.playing = !!playing
}

export function openBeatmapPreview(payload, element) {
  const sid = payload?.sid?.toString() ?? ''
  const bid = payload?.bid?.toString() ?? ''

  state.key = buildKey(payload)
  state.sid = sid
  state.bid = bid
  state.preview = payload?.preview ?? ''
  state.title = payload?.title ?? ''
  state.artist = payload?.artist ?? ''
  state.creator = payload?.creator ?? ''
  state.difficulty = payload?.difficulty ?? ''
  state.mode = payload?.mode ?? 'o'
  state.star = payload?.star ?? 0
  state.rate = Number(payload?.rate) > 0 ? Number(payload.rate) : 1
  state.targetUrl = payload?.targetUrl ?? (bid ? `https://osu.ppy.sh/b/${bid}` : `https://osu.ppy.sh/s/${sid}`)
  state.audioUrl = buildAudioUrl(sid)
  state.previewAudioFormat = PREVIEW_AUDIO_FORMAT
  state.anchor = toRect(element)
  state.playing = false
  state.fullRequest = 0
  state.open = true

  anchorElement = element ?? null
}

/**
 * 请求当前预览面板立即切换到完整谱面模式。
 * 只递增请求计数，真正的切换由 BeatmapPreview 在数据就绪后处理。
 */
export function requestBeatmapPreviewFullMode() {
  if (!state.open) return false
  state.fullRequest += 1
  return true
}

export function closeBeatmapPreview() {
  state.open = false
  state.playing = false
  state.fullRequest = 0
  anchorElement = null
}

/**
 * 在弹窗内部切换谱面（同一 beatmapset 的难度 / 模式切换）。
 * 保留打开状态、触发按钮位置、音量与播放倍率。
 */
export function updateBeatmapPreview(payload) {
  if (!state.open) return

  const sid = payload?.sid?.toString() ?? state.sid
  const bid = payload?.bid?.toString() ?? state.bid

  // key 保持为打开弹窗时的那张卡片，锚点高亮和再次点击关闭的行为都不变
  state.sid = sid
  state.bid = bid
  state.preview = payload?.preview ?? state.preview
  state.title = payload?.title ?? state.title
  state.artist = payload?.artist ?? state.artist
  state.creator = payload?.creator ?? state.creator
  state.difficulty = payload?.difficulty ?? state.difficulty
  state.mode = payload?.mode ?? state.mode
  state.star = payload?.star ?? state.star
  state.rate = Number(payload?.rate) > 0 ? Number(payload.rate) : state.rate
  state.targetUrl = payload?.targetUrl ?? (bid ? `https://osu.ppy.sh/b/${bid}` : `https://osu.ppy.sh/s/${sid}`)
  state.audioUrl = buildAudioUrl(sid)
  state.previewAudioFormat = PREVIEW_AUDIO_FORMAT
  state.playing = false
  // 难度切换是一次新的加载，清掉之前已经消费过的双击请求
  state.fullRequest = 0
}

/**
 * 点击同一个按钮时收起，点击别的按钮时切换。
 * @returns {boolean} 打开后为 true
 */
export function toggleBeatmapPreview(payload, element) {
  const key = buildKey(payload)
  if (state.open && state.key === key) {
    closeBeatmapPreview()
    return false
  }
  openBeatmapPreview(payload, element)
  return true
}

/** 页面滚动 / 窗口缩放后重新读取按钮位置 */
export function refreshPreviewAnchor() {
  if (!state.open) return
  if (!anchorElement || !anchorElement.isConnected) {
    closeBeatmapPreview()
    return
  }
  state.anchor = toRect(anchorElement)
}

/** 当前触发按钮的实时位置（用于滚动时让弹窗跟随按钮） */
export function getPreviewAnchorRect() {
  if (!anchorElement || !anchorElement.isConnected) return null
  return toRect(anchorElement)
}

/** 判断某个节点是不是当前触发按钮（避免点击按钮时被「点击外部关闭」误伤） */
export function isPreviewAnchorTarget(node) {
  return !!anchorElement && !!node && anchorElement.contains(node)
}

export const useBeatmapPreview = () => ({
  state: previewState,
  openBeatmapPreview,
  closeBeatmapPreview,
  toggleBeatmapPreview,
  refreshPreviewAnchor,
  setPreviewPlaying,
})
