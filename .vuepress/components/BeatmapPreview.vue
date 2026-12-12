<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import {
  closeBeatmapPreview,
  getPreviewAnchorRect,
  isPreviewAnchorTarget,
  previewState,
  setPreviewPlaying,
  updateBeatmapPreview,
} from '../constants/beatmapPreview.js'
import { loadBeatmapPreviewData, loadBeatmapSetDifficulties } from '../constants/osuDirect.js'
import {
  downloadFullBeatmapAudio,
  getAudioFormatFromFilename,
  getAudioFormatOffsetMs,
} from '../constants/osuAudio.js'
import cursorInlineUrl from '../assets/cursor/cursor-2x.png?inline'
import cursorMiddleInlineUrl from '../assets/cursor/cursormiddle-2x.png?inline'
import cursorTrailInlineUrl from '../assets/cursor/cursortrail.png?inline'
import {
  DEFAULT_SKIN_BASE,
  getHitsoundAudioContext,
  getObjectHitSounds,
  getSliderEdgeHitSounds,
  getSliderEdgeTimes,
  getSliderTickTimes,
  loadHitsounds,
  playHitsound,
  stopAllHitsounds,
  unlockHitsoundAudio,
} from '../constants/osuHitsounds.js'
import {
  buildSliderPath,
  clamp,
  getSliderBallPosition,
  MODE_LABELS,
  COMBO_COLORS,
} from '../constants/osuBeatmap.js'

const panelRef = ref(null)
const canvasRef = ref(null)
const audioRef = ref(null)

const mapData = ref(null)
const loading = ref(false)
const errorMessage = ref('')
const previewStart = ref(0)
const isFallbackStart = ref(false)
const audioTime = ref(0)
const audioDuration = ref(0)
const audioError = ref(false)
const isPlaying = ref(false)
const hasEnded = ref(false)
const backgroundImage = ref(null)
// fullsize 完整图加载完成前先用 cover 兜底，之后淡入完整图
const backgroundFullImage = ref(null)

const audioSrc = ref('')
// 完整谱面模式（不是全屏）：换用完整歌曲，并从当前试听对应的位置继续播放
const fullMode = ref(false)
const fullLoading = ref(false)
const fullProgress = ref(0)
const fullPhase = ref('')
const fullMirror = ref('')
const fullError = ref('')
// 完整歌曲的真实音频格式（mp3 / ogg / wav），决定使用哪一档时序 offset
const fullAudioFormat = ref('')

const panelStyle = ref({})
const isBelow = ref(false)
const volumePercent = ref(50)
const hitsoundVolumePercent = ref(50)
const sevenPlusOne = ref(false)
const difficultyList = ref([])
const difficultyIndex = ref(-1)
const previewVolume = computed(() => clamp(0, 1, volumePercent.value / 100))

// 谱面卡片的 rate 来自 mod（例如 DT 为 1.5）。这里允许临时关掉倍速回原速，
// 只影响本次预览，不改动卡片/谱面本身的 mod 信息。
const rateDisabled = ref(false)
const effectiveRate = computed(() => (
    rateDisabled.value ? 1 : (previewState.rate || 1)
))

const fullButtonTitle = computed(() => (
    fullMode.value ? '回到预览模式' : '进入完整模式'
))

const footStatusText = computed(() => {
  if (audioError.value) return '音频不可用'
  if (isPlaying.value) return fullMode.value ? '完整播放中' : '试听中'
  return '已暂停'
})

const playOverlayText = computed(() => (
    fullMode.value ? '继续完整谱面' : '继续预览谱面'
))

const progressLabel = computed(() => (fullMode.value ? '播放进度' : '试听进度'))

// 完整谱面时，在时间轴上标出 10 秒试听片段开始的位置
const previewMarkerPercent = computed(() => {
  if (!fullMode.value || !(previewStart.value > 0) || !(audioDuration.value > 0)) return null

  const percent = (previewStart.value / (audioDuration.value * 1000)) * 100
  if (!Number.isFinite(percent) || percent <= 0 || percent >= 100) return null
  return clamp(0, 100, percent)
})

const fullPhaseText = computed(() => {
  if (fullPhase.value === 'decode') return '正在解码完整音频…'
  if (fullPhase.value === 'extract') {
    return fullMirror.value ? `正在解压完整音频（${fullMirror.value}）…` : '正在解压完整音频…'
  }
  const percent = Math.round(fullProgress.value * 100)
  return `正在下载完整音频… ${percent}%`
})

const FULL_AUDIO_CACHE_LIMIT = 3
const fullAudioCache = new Map()
let fullRequestId = 0
let fullAbortController = null
// 同一 beatmapset 内切换难度时，完整谱面模式需要保持
let carryFullMode = false
let carryFullPlaying = false

let difficultySid = null

let ctx = null
let sessionToken = 0
let requestFrame = 0
let backgroundToken = 0
let backgroundFadeStart = 0

// 完整背景图的淡入时长
const BACKGROUND_FADE_MS = 500
let anchorBaseRect = null
let panelSideLocked = false
let positionedKey = ''
let panelSyncFrame = 0

// 画布坐标：背景铺满 canvas，谱面只画在 inset 后的游玩区域内。
// 对应 osu! 的 640x480 画面里 512x384 游玩区并不贴边的处理。
const playfield = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  scaleX: 1,
  scaleY: 1,
}

// 皮肤贴图（非响应式：rAF 每帧都会重绘，图片加载完成后自然生效）
const skinImages = {
  hitcircleOverlay: null,
  approachCircle: null,
  repeatArrow: null,
  cursor: null,
  cursorMiddle: null,
  cursorTrail: null,
  spinnerMiddle: null,
  spinnerMiddle2: null,
  spinnerSpin: null,
  spinnerClear: null,
  spinnerApproachCircle: null,
}
let skinImagesLoading = false

const MANIA_WHITE = '#ffffff'
const MANIA_PINK = '#ff66aa'
const MANIA_YELLOW = '#ffe066'

// osu!mania 下落速度：物件从出现到被击打的时间差（410ms ≈ 28 速）
const MANIA_PREEMPT_MS = 410

// 偶数：左右两块从外往内 白-粉-白 交替
// 奇数：中间黄，左右同偶数规则
// 8K 且 tag 含 7+1 / beatmania：最左黄，剩余 7 轨按奇数规则
// 若 skin.ini 里确实提供了 [Mania] ColourN，则优先使用它；
// 这份 OWC skin.ini 没有 [Mania] 段，因此走下面的白/粉/黄规则。
let maniaSkinColours = []
let skinCursorExpand = true
let skinConfigLoaded = false

const parseManiaColours = (text) => {
  let section = ''
  const colours = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    const sectionMatch = line.match(/^\[([^\]]+)]$/)
    if (sectionMatch) {
      section = sectionMatch[1].toLowerCase()
      continue
    }
    if (section !== 'mania') continue
    const match = line.match(/^(?:Colour|KeyColour)(\d+)\s*:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
    if (match) {
      colours[Number(match[1]) - 1] = `rgb(${match[2]}, ${match[3]}, ${match[4]})`
    }
  }
  return colours.filter(Boolean)
}

// osu! 的 CursorExpand 默认开启，只有显式写 0 才关闭
const parseCursorExpand = (text) => {
  const match = text.match(/^\s*CursorExpand\s*:\s*(.+)$/im)
  return match ? !/^0$/.test(match[1].trim()) : true
}

const loadSkinConfig = async () => {
  if (skinConfigLoaded) return
  skinConfigLoaded = true
  try {
    const text = await fetch(`${DEFAULT_SKIN_BASE}skin.ini`).then((response) => {
      if (!response.ok) throw new Error('skin.ini not found')
      return response.text()
    })
    maniaSkinColours = parseManiaColours(text)
    skinCursorExpand = parseCursorExpand(text)
  } catch {
    maniaSkinColours = []
  }
}

const getManiaLaneColors = (columns, specialStyle = false) => {
  const colors = new Array(columns).fill(MANIA_WHITE)

  if (columns % 2 === 0) {
    if (columns === 8 && specialStyle) {
      colors[0] = MANIA_YELLOW
      const rest = getManiaLaneColors(7, false)
      for (let i = 0; i < 7; i++) colors[i + 1] = rest[i]
      return colors
    }

    for (let i = 0; i < columns / 2; i++) {
      const color = i % 2 === 0 ? MANIA_WHITE : MANIA_PINK
      colors[i] = color
      colors[columns - 1 - i] = color
    }
    return colors
  }

  const middle = (columns - 1) / 2
  for (let i = 0; i < middle; i++) {
    const color = i % 2 === 0 ? MANIA_WHITE : MANIA_PINK
    colors[i] = color
    colors[columns - 1 - i] = color
  }
  colors[middle] = MANIA_YELLOW
  return colors
}

const parseColorChannels = (color) => {
  if (typeof color !== 'string') return null

  if (color.startsWith('#')) {
    const hex = color.slice(1)
    const expanded = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
    if (expanded.length !== 6) return null
    const value = Number.parseInt(expanded, 16)
    if (!Number.isFinite(value)) return null
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  }

  const match = color.match(/rgba?\(([^)]+)\)/)
  if (!match) return null
  const channels = match[1].split(',').slice(0, 3).map((v) => Number.parseFloat(v.trim()))
  if (channels.length < 3 || channels.some((v) => !Number.isFinite(v))) return null
  return channels.map((v) => clamp(0, 255, v))
}

const colorWithAlpha = (color, alpha) => {
  if (!color) return `rgba(255, 255, 255, ${alpha})`
  const channels = parseColorChannels(color)
  if (!channels) return color
  return `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`
}

// 滑条轨道样式（近似 osu! 默认皮肤的 SliderBody）：
// 轨道使用连击色本身，边缘不透明度 0.8，向中心线性降到 0.3，
// 在深色游玩区上自然形成“中心偏暗、边界为目标色”的径向渐变。
// 外圈白色描边单独保持 1.0 不透明度；轨道主体再整体乘 0.6。
// 把 SLIDER_TRACK_OPACITY 改成 1 即可恢复不透明轨道主体。
const SLIDER_TRACK_OPACITY = 0.6
const SLIDER_TRACK_STEPS = 64
const SLIDER_TRACK_EDGE_OPACITY = 0.8
const SLIDER_TRACK_CENTRE_OPACITY = 0.3
const SLIDER_TRACK_MIN_WIDTH_SCALE = 0.02
const SLIDER_TRACK_WIDTH_RATIO = 1.6
const SLIDER_TRACK_OUTLINE_RATIO = 1.84
const SLIDER_TRACK_MAX_SPRITE_PIXELS = 1_200_000

// 打击音效
let audioContext = null
let songLatencyMs = 0
let hitsoundBuffers = null
let hitsoundLoadingPromise = null
let lastHitsoundTime = null

const displayTitle = computed(() => {
  const map = mapData.value?.map
  return map?.titleUnicode || map?.title || previewState.title || '谱面预览'
})

const displaySub = computed(() => {
  const map = mapData.value?.map
  const artist = map?.artistUnicode || map?.artist || previewState.artist || ''
  const creator = map?.creator || previewState.creator || ''
  const version = map?.version || previewState.difficulty || ''
  const parts = [artist, creator].filter(Boolean).join(' // ')
  return [parts, version ? `[${version}]` : ''].filter(Boolean).join(' ')
})

const modeLabel = computed(() => {
  const mode = mapData.value?.map?.mode
  return MODE_LABELS[mode] ?? ''
})

const maniaColumns = computed(() => {
  const map = mapData.value?.map
  if (map?.mode !== 3) return 0
  return clamp(1, 10, Math.round(map.difficulty.CircleSize || 4))
})

const showSevenPlusOneToggle = computed(() => maniaColumns.value === 8)

const progress = computed(() => {
  if (!(audioDuration.value > 0)) return 0
  return clamp(0, 100, (audioTime.value / audioDuration.value) * 100)
})

const showPausedOverlay = computed(() => (
    !loading.value
    && !errorMessage.value
    && !!mapData.value
    && !isPlaying.value
    && !audioError.value
    && !hasEnded.value
))

const showEndedOverlay = computed(() => (
    hasEnded.value
    && !loading.value
    && !errorMessage.value
    && !!mapData.value
))

const formatTime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  return `${minutes}:${rest.toString().padStart(2, '0')}`
}

/* ------------------------------------------------------------------ */
/* 弹框定位                                                            */
/* ------------------------------------------------------------------ */

const positionPanel = () => {
  if (!previewState.open) return

  const anchor = getPreviewAnchorRect()
  if (!anchor) return

  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const width = clamp(280, 390, viewportWidth - 24)

  // 先应用最终宽度再测量高度：第一次打开时面板还没有宽度，
  // 直接量 offsetHeight 会得到错误高度，容易把面板放到错误的一侧。
  const widthStyle = `${Math.round(width)}px`
  if (panelRef.value && panelStyle.value.width !== widthStyle) {
    panelRef.value.style.width = widthStyle
  }
  const measuredHeight = panelRef.value?.offsetHeight
  const estimatedHeight = width * 0.75 + 126
  const height = measuredHeight > 0 ? measuredHeight : estimatedHeight

  // 上下方向只在打开时根据锚点在屏幕上半/下半决定，之后不再改变。
  // 锚点在下半屏 -> 面板在上半；锚点在上半屏 -> 面板在下半。
  const anchorCenter = anchor.top + anchor.height / 2
  const below = panelSideLocked
      ? isBelow.value
      : anchorCenter < viewportHeight / 2

  // 顶栏 z-index 是 20，弹窗是 15；定位时避开顶栏，底部也留 10px
  const navbarBottom = document.querySelector('.vp-navbar')?.getBoundingClientRect().bottom || 0
  const minTop = Math.max(10, navbarBottom + 10)
  const maxTop = viewportHeight - height - 10
  const gap = 12

  const idealTop = below ? anchor.bottom + gap : anchor.top - height - gap
  const top = clamp(minTop, Math.max(minTop, maxTop), idealTop)

  let left = anchor.left + anchor.width / 2 - width / 2
  left = clamp(12, Math.max(12, viewportWidth - width - 12), left)
  const arrowLeft = clamp(18, Math.max(18, width - 18), anchor.left + anchor.width / 2 - left)

  isBelow.value = below
  panelSideLocked = true
  anchorBaseRect = { ...anchor }
  panelStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    width: widthStyle,
    '--bp-arrow-left': `${Math.round(arrowLeft)}px`,
  }
}

// 滚动时：上下方向保持打开时的选择，并且只有相对计算后的位置
// 完全落在「顶栏 + 10px」到「显示区域底部 - 10px」之间时才严格跟随；
// 不合法就停住不动，等锚点回到合法范围再继续跟随。
const syncPanelToAnchor = () => {
  if (!previewState.open || !anchorBaseRect) return
  const anchor = getPreviewAnchorRect()
  if (!anchor) {
    closeBeatmapPreview()
    return
  }

  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const width = clamp(280, 390, viewportWidth - 24)
  const measuredHeight = panelRef.value?.offsetHeight
  const estimatedHeight = width * 0.75 + 126
  const height = measuredHeight > 0 ? measuredHeight : estimatedHeight

  const navbarBottom = document.querySelector('.vp-navbar')?.getBoundingClientRect().bottom || 0
  const minTop = Math.max(10, navbarBottom + 10)
  const maxTop = viewportHeight - height - 10
  const gap = 12

  const idealTop = isBelow.value ? anchor.bottom + gap : anchor.top - height - gap
  if (idealTop < minTop || idealTop > maxTop) return

  const top = idealTop

  let left = anchor.left + anchor.width / 2 - width / 2
  left = clamp(12, Math.max(12, viewportWidth - width - 12), left)
  const arrowLeft = clamp(18, Math.max(18, width - 18), anchor.left + anchor.width / 2 - left)

  anchorBaseRect = { ...anchor }
  panelStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    width: `${Math.round(width)}px`,
    '--bp-arrow-left': `${Math.round(arrowLeft)}px`,
  }
}

const schedulePanelSync = () => {
  if (panelSyncFrame) return
  panelSyncFrame = requestAnimationFrame(() => {
    panelSyncFrame = 0
    syncPanelToAnchor()
  })
}

/* ------------------------------------------------------------------ */
/* Canvas                                                              */
/* ------------------------------------------------------------------ */

const resizeCanvas = () => {
  const canvas = canvasRef.value
  if (!canvas) return

  const rect = canvas.getBoundingClientRect()
  if (rect.width < 2 || rect.height < 2) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const width = Math.round(rect.width * dpr)
  const height = Math.round(rect.height * dpr)

  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }

  ctx = canvas.getContext('2d')
  if (!ctx) return

  // 游玩区域不贴边：保留 20 CSS px 的边距，保持 512:384 比例。
  // osu! 的 512x384 游玩区在画面里本来就不是贴边的。
  const margin = 20 * dpr
  if (width / height > 512 / 384) {
    playfield.height = height - margin * 2
    playfield.width = (playfield.height / 384) * 512
    playfield.x = (width - playfield.width) / 2
    playfield.y = margin
  } else {
    playfield.width = width - margin * 2
    playfield.height = (playfield.width / 512) * 384
    playfield.x = margin
    playfield.y = (height - playfield.height) / 2
  }
  playfield.scaleX = playfield.width / 512
  playfield.scaleY = playfield.height / 384
}

const loadBackground = (sid) => {
  const token = ++backgroundToken
  backgroundImage.value = null
  backgroundFullImage.value = null
  backgroundFadeStart = 0
  if (!sid || sid === '0') return

  // 预览模式只需要 cover：它通常已被谱面卡片的背景缓存，可以立即显示。
  // 完整模式的真实背景图会从 .osz 里解压，见 applyFullBackground。
  const image = new Image()
  image.decoding = 'async'
  image.onload = () => {
    if (token === backgroundToken) backgroundImage.value = image
  }
  image.src = `https://assets.ppy.sh/beatmaps/${sid}/covers/cover.jpg`
}

/**
 * 完整模式使用 .osz 里 [Events] 引用的真实背景图。
 * 图片解码完成后从 cover 淡入；预览模式不会绘制它。
 */
const applyFullBackground = (url) => {
  if (!url) return

  if (backgroundFullImage.value) {
    backgroundFadeStart = performance.now()
    return
  }

  const token = backgroundToken
  const image = new Image()
  image.decoding = 'async'
  image.onload = () => {
    if (token !== backgroundToken) return
    backgroundFullImage.value = image
    if (fullMode.value) backgroundFadeStart = performance.now()
  }
  image.src = url
}

/** .osz 里没有可用背景图时，完整模式退回 assets 上的 fullsize 封面 */
const applyFullsizeCoverFallback = (sid) => {
  if (!sid) return
  applyFullBackground(`https://assets.ppy.sh/beatmaps/${sid}/covers/fullsize.jpg`)
}

const loadSkinImages = () => {
  if (skinImagesLoading) return
  skinImagesLoading = true

  const load = (name, file) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      skinImages[name] = image
    }
    image.onerror = () => {
      skinImages[name] = null
    }
    image.src = `${DEFAULT_SKIN_BASE}${file}`
  }

  load('hitcircleOverlay', 'hitcircleoverlay@2x.png')
  load('approachCircle', 'approachcircle@2x.png')
  load('repeatArrow', 'reversearrow@2x.png')
  load('spinnerMiddle', 'spinner-middle@2x.png')
  load('spinnerMiddle2', 'spinner-middle2@2x.png')
  load('spinnerSpin', 'spinner-spin@2x.png')
  load('spinnerClear', 'spinner-clear@2x.png')
  load('spinnerApproachCircle', 'spinner-approachcircle@2x.png')
}

const drawCenteredImage = (image, x, y, size, alpha = 1, rotation = 0) => {
  if (!image || !image.complete || !image.naturalWidth) return false

  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(x, y)
  if (rotation) ctx.rotate(rotation)
  ctx.drawImage(image, -size / 2, -size / 2, size, size)
  ctx.restore()
  return true
}

// 光标贴图直接由 Vite 内联成 data URL，避免站点资源不可用时退化成后备圆环。
const loadInlineSkinImages = () => {
  const load = (name, url) => {
    if (!url) return
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      skinImages[name] = image
    }
    image.src = url
  }

  load('cursor', cursorInlineUrl)
  load('cursorMiddle', cursorMiddleInlineUrl)
  load('cursorTrail', cursorTrailInlineUrl)
}

const drawCenteredImageRect = (image, x, y, width, height, alpha = 1) => {
  if (!image || !image.complete || !image.naturalWidth) return false

  ctx.save()
  ctx.globalAlpha = alpha
  ctx.drawImage(image, x - width / 2, y - height / 2, width, height)
  ctx.restore()
  return true
}

/* ------------------------------------------------------------------ */
/* 打击音效                                                            */
/* ------------------------------------------------------------------ */

// 浏览器上报的 outputLatency 往往偏小，额外补偿一点。
// 数值越大，谱面/音效越晚（越“等”歌曲）；两者仍然一起移动。
const SONG_EXTRA_LATENCY_MS = 50

const refreshSongLatency = () => {
  if (!audioContext) {
    songLatencyMs = SONG_EXTRA_LATENCY_MS
    return
  }
  try {
    const latency = Number(audioContext.outputLatency)
    const reported = Number.isFinite(latency) && latency > 0 ? latency * 1000 : 0
    songLatencyMs = clamp(0, 180, reported + SONG_EXTRA_LATENCY_MS)
  } catch {
    songLatencyMs = SONG_EXTRA_LATENCY_MS
  }
}

const ensureAudioContext = () => {
  audioContext = unlockHitsoundAudio() || getHitsoundAudioContext() || audioContext
  refreshSongLatency()
  return audioContext
}

// 完整谱面的画面时间偏移。参考 osu-preview：完整音频的画面直接跟随
// audio.currentTime，不做试听片段那套输出延迟补偿。
// 音频格式带来的固定偏移单独处理，见 constants/osuAudio.js 的
// AUDIO_FORMAT_OFFSET_MS：完整歌曲可能是 mp3 / ogg / wav，
// 按探测到的真实格式取 offset（b.ppy.sh 的预览按 ogg 处理）。

/** 完整音频格式偏移（毫秒）；正数让歌曲提前，用来补偿「音乐比画面晚」 */
const fullFormatOffsetMs = () => getAudioFormatOffsetMs(fullAudioFormat.value)

/**
 * 预览音频格式偏移（毫秒）。
 *
 * b.ppy.sh 的预览文件本身是 Ogg（URL 后缀也是 .mp3），但内容是从完整版
 * 转码来的，会继承完整版源音频的固有延迟。因此这里按 .osu 里
 * AudioFilename 的格式取 offset，而不是按预览文件的容器格式（ogg）。
 */
const previewFormatOffsetMs = () => {
  const sourceFormat = getAudioFormatFromFilename(mapData.value?.map?.general?.AudioFilename)
  return getAudioFormatOffsetMs(sourceFormat || previewState.previewAudioFormat)
}

/* ------------------------------------------------------------------ */
/* 完整歌曲播放（WebAudio）                                             */
/* ------------------------------------------------------------------ */

// 参考 osu-preview：完整歌曲解码成 AudioBuffer，用 BufferSource 在
// 和打击音效同一个 AudioContext 里播放。歌曲和音效共享同一个时钟，
// 不再需要处理 <audio> 元素的输出延迟 / outputTimestamp 偏差。
let fullSource = null
let fullGain = null
let fullBuffer = null
let fullBufferSid = ''
let fullStartCtxTime = 0
let fullPauseOffset = 0
let fullSourcePlaying = false
let fullSourceToken = 0
let fullDecodeToken = 0

const FULL_SOURCE_END_EPSILON = 0.05

const stopFullSource = () => {
  if (!fullSource) return
  const source = fullSource
  fullSource = null
  fullSourcePlaying = false
  try {
    source.onended = null
    source.stop()
    source.disconnect()
  } catch {
    // 已经停止
  }
}

const clearFullBuffer = () => {
  stopFullSource()
  fullDecodeToken++
  fullBuffer = null
  fullBufferSid = ''
  fullPauseOffset = 0
  fullStartCtxTime = 0
  if (fullGain) {
    try {
      fullGain.disconnect()
    } catch {
      // 忽略
    }
    fullGain = null
  }
}

/** 完整歌曲当前播放到的秒数（AudioContext 时钟） */
const getFullBufferPosition = () => {
  if (!fullBuffer || !audioContext) return 0
  const duration = fullBuffer.duration || 0
  if (!fullSourcePlaying) return clamp(0, duration, fullPauseOffset)
  return clamp(
      0,
      duration,
      fullPauseOffset + (audioContext.currentTime - fullStartCtxTime) * effectiveRate.value,
  )
}

const handleFullSourceEnded = () => {
  if (!fullBuffer) return
  fullPauseOffset = fullBuffer.duration || 0
  fullSource = null
  fullSourcePlaying = false
  hasEnded.value = true
  isPlaying.value = false
  setPreviewPlaying(false)
  lastHitsoundTime = null
  stopAllHitsounds()
}

/** 从指定秒数开始（或暂停在指定秒数）播放完整歌曲 */
const startFullSource = (offsetSeconds, shouldPlay = true) => {
  const context = ensureAudioContext()
  if (!context || !fullBuffer) return false

  stopFullSource()
  const duration = fullBuffer.duration || 0
  fullPauseOffset = clamp(0, duration, Number.isFinite(offsetSeconds) ? offsetSeconds : 0)
  fullStartCtxTime = context.currentTime
  hasEnded.value = false

  if (!shouldPlay) {
    isPlaying.value = false
    setPreviewPlaying(false)
    return true
  }

  if (!fullGain) {
    fullGain = context.createGain()
    fullGain.connect(context.destination)
  }
  fullGain.gain.value = previewVolume.value

  const source = context.createBufferSource()
  source.buffer = fullBuffer
  source.playbackRate.value = effectiveRate.value
  source.connect(fullGain)

  const token = ++fullSourceToken
  source.onended = () => {
    if (token !== fullSourceToken) return
    handleFullSourceEnded()
  }

  try {
    source.start(0, fullPauseOffset)
  } catch {
    return false
  }

  fullSource = source
  fullSourcePlaying = true
  isPlaying.value = true
  setPreviewPlaying(true)
  context.resume?.()
  lastHitsoundTime = getCurrentMapTime()
  return true
}

const pauseFullSource = () => {
  if (!fullBuffer) return
  if (fullSourcePlaying) fullPauseOffset = getFullBufferPosition()
  stopFullSource()
  isPlaying.value = false
  setPreviewPlaying(false)
  lastHitsoundTime = null
  stopAllHitsounds()
}

const ensureFullBuffer = async (blob, sid) => {
  if (fullBuffer && fullBufferSid === sid) return fullBuffer

  const context = ensureAudioContext()
  if (!context) throw new Error('浏览器不支持完整音频解码')

  clearFullBuffer()
  const token = ++fullDecodeToken
  const data = await blob.arrayBuffer()
  const buffer = await context.decodeAudioData(data)
  if (!buffer || !(buffer.duration > 0)) throw new Error('完整音频解码失败')

  // 解码期间可能已经退出完整模式 / 换了谱面，丢弃过期的结果
  if (token !== fullDecodeToken) return fullBuffer

  fullBuffer = buffer
  fullBufferSid = sid
  fullPauseOffset = 0
  return buffer
}

/** 解码并开始播放完整歌曲；返回 false 表示需要退回 <audio> 播放 */
const startFullBufferAudio = async (blob, sid, startSeconds) => {
  fullLoading.value = true
  fullProgress.value = 1
  fullPhase.value = 'decode'

  try {
    await ensureFullBuffer(blob, sid)
    if (!fullMode.value || !fullBuffer) return true

    audioDuration.value = fullBuffer.duration
    fullLoading.value = false
    fullPhase.value = ''
    audioError.value = false
    audioTime.value = clamp(0, audioDuration.value, startSeconds)
    startFullSource(startSeconds, true)
    return true
  } catch {
    fullLoading.value = false
    fullPhase.value = ''
    return false
  }
}

/** 谱面时间 -> 完整音频时间（秒） */
const mapTimeToFullAudioTime = (mapTime) => (
    (mapTime + fullFormatOffsetMs()) / 1000
)

/** 谱面时间 -> 10 秒试听片段内的时间（秒） */
const mapTimeToPreviewAudioTime = (mapTime) => (
    (mapTime - previewStart.value + songLatencyMs + previewFormatOffsetMs()) / 1000
)

/** audio 里当前装的是不是完整谱面音频（完整音频统一用 blob URL） */
const isFullAudioSource = () => audioSrc.value.startsWith('blob:')

/** 试听片段当前对应的谱面时间 */
const getPreviewMapTime = () => {
  const audio = audioRef.value
  if (!audio) return previewStart.value

  // 试听片段（b.ppy.sh，Ogg Vorbis）沿用原来的输出延迟补偿；
  // 这段补偿只影响 10 秒试听，不会影响完整谱面。
  return previewStart.value + (audio.currentTime || 0) * 1000
      - songLatencyMs - previewFormatOffsetMs()
}

/** 当前应显示/判定的谱面时间；试听和完整谱面使用两套独立偏移 */
const getCurrentMapTime = () => {
  // 完整歌曲走 WebAudio：时间直接来自 AudioContext 时钟
  if (fullMode.value && fullBuffer) {
    return getFullBufferPosition() * 1000 - fullFormatOffsetMs()
  }

  const audio = audioRef.value
  if (!audio) return fullMode.value ? 0 : previewStart.value

  // 不能只看 fullMode：完整音频还没下载完、下载失败后重试、以及切难度时
  // 完整音频尚未建立，audio 里仍然是试听片段。此时必须按试听片段换算，
  // 否则会把片段秒数当成谱面时间，导致接下来的续播点错误。
  if (fullMode.value && isFullAudioSource()) {
    return (audio.currentTime || 0) * 1000 - fullFormatOffsetMs()
  }

  return getPreviewMapTime()
}

const ensureHitsounds = () => {
  if (hitsoundBuffers) return Promise.resolve(hitsoundBuffers)
  if (hitsoundLoadingPromise) return hitsoundLoadingPromise

  const context = ensureAudioContext()
  if (!context) return Promise.resolve(null)

  hitsoundLoadingPromise = loadHitsounds(context, DEFAULT_SKIN_BASE)
      .then((buffers) => {
        hitsoundBuffers = buffers
        return buffers
      })
      .catch(() => null)
      .finally(() => {
        hitsoundLoadingPromise = null
      })

  return hitsoundLoadingPromise
}

// 试听片段最后 1 秒本身会渐弱，打击音效也按剩余时间线性渐弱，
// 并乘在用户设定的音效音量上。
const getPreviewFadeFactor = (time) => {
  // 完整谱面播放的是整首歌，不需要模拟试听片段的结尾渐弱
  if (fullMode.value || !(audioDuration.value > 0)) return 1
  const endMapTime = previewStart.value + audioDuration.value * 1000
  return clamp(0, 1, (endMapTime - time) / 1000)
}

const hitsoundVolume = (object, time = object.time) => {
  const volume = Number.isFinite(object.sampleVolume) ? object.sampleVolume : 100
  // 音效音量独立于主音量；同时尊重谱面 hitSample / timing 音量。
  return 0.9 * (hitsoundVolumePercent.value / 100) * (volume / 100) * getPreviewFadeFactor(time)
}

// 击打音效的额外偏移（秒）。
//
// 实测 Chrome：<audio>.currentTime 与 getOutputTimestamp().contextTime
// 基本相等（都表示“当前正在发声”的位置），而 AudioContext.currentTime
// 比它们超前一个 outputLatency。因此 outputTime + (object.time - mapTime)
// 已经就是音效应该发声的时刻。
//
// 格式带来的较大差异（mp3 约 60ms、ogg 0ms）放在
// AUDIO_FORMAT_OFFSET_MS 里；这里只留一个很小、所有模式共用的设备校准值。
// 实测 Green Greens 在试听和完整模式下音效都略微早于歌曲，最终取 10ms。
// 正数让音效更晚，负数更早；可按实际听感微调。
const HITSOUND_OUTPUT_OFFSET = 0.01

// 完整模式走 WebAudio，歌曲和音效本来就同钟；但实测音乐仍比音效快，
// 所以排程时把完整模式的音效整体提前 15ms。正数更晚，负数更早。
const FULL_HITSOUND_OFFSET = -0.015

const HITSOUND_LOOKAHEAD_MS = 250

// 完整歌曲走 WebAudio 时，画面是 rAF 采样后下一帧才显示，会比正在发声的
// 歌曲晚一点点；绘制时把谱面时间提前 10ms 来抵消（音效不受影响）。
const FULL_MAP_RENDER_LEAD_MS = 10

const getOutputContextTime = () => {
  if (!audioContext) return 0
  try {
    const timestamp = audioContext.getOutputTimestamp?.()
    if (timestamp && Number.isFinite(timestamp.contextTime) && timestamp.contextTime > 0) {
      return timestamp.contextTime
    }
  } catch {
    // 某些浏览器没有 getOutputTimestamp，退回渲染时钟
  }
  // 没有输出时间戳时，currentTime 是“已经送去渲染”的位置，
  // 减去 outputLatency 才能对齐到当前正在发声的位置。
  const latency = Number(audioContext.outputLatency)
  return audioContext.currentTime - (Number.isFinite(latency) && latency > 0 ? latency : 0)
}

const playObjectHitSound = (object, when) => {
  if (!audioContext || !hitsoundBuffers) return

  for (const [setName, type] of getObjectHitSounds(object)) {
    playHitsound(audioContext, hitsoundBuffers, setName, type, hitsoundVolume(object, object.time), when)
  }

  if (object.isSpinner) {
    playHitsound(
        audioContext,
        hitsoundBuffers,
        'normal',
        'spinnerspin',
        hitsoundVolume(object, object.time) * 0.6,
        when,
    )
  }
}

const sampleSetName = (number) => {
  if (number === 2) return 'soft'
  if (number === 3) return 'drum'
  return 'normal'
}

const playSliderTickSounds = (
    object,
    mapTime,
    playbackRate,
    outputTime,
    outputOffset = HITSOUND_OUTPUT_OFFSET,
) => {
  if (!audioContext || !hitsoundBuffers) return

  const setName = sampleSetName(object.normalSampleSet)
  for (const tickTime of getSliderTickTimes(object)) {
    const delay = (tickTime - mapTime) / 1000 / playbackRate
    const when = outputTime + delay + outputOffset
    playHitsound(
        audioContext,
        hitsoundBuffers,
        setName,
        'slidertick',
        hitsoundVolume(object, tickTime) * 0.7,
        when,
    )
  }
}

// 折返点和滑条尾同样有边缘打击音效（edgeSounds），
// 缺省时沿用滑条自身的 hitSound。滑条头由 playObjectHitSound 负责。
const playSliderEdgeSounds = (
    object,
    mapTime,
    playbackRate,
    outputTime,
    outputOffset = HITSOUND_OUTPUT_OFFSET,
) => {
  if (!audioContext || !hitsoundBuffers) return

  for (const { time, edgeIndex } of getSliderEdgeTimes(object)) {
    const delay = (time - mapTime) / 1000 / playbackRate
    const when = outputTime + delay + outputOffset
    for (const [setName, type] of getSliderEdgeHitSounds(object, edgeIndex)) {
      playHitsound(
          audioContext,
          hitsoundBuffers,
          setName,
          type,
          hitsoundVolume(object, time),
          when,
      )
    }
  }
}

const triggerHitsounds = (map, mapTime) => {
  if (!isPlaying.value || !hitsoundBuffers || !audioContext || hitsoundVolumePercent.value <= 0) {
    lastHitsoundTime = mapTime
    return
  }

  if (lastHitsoundTime == null) {
    lastHitsoundTime = mapTime
    return
  }

  // 跳转 / 切后台后时间大幅跳变：清掉已排程的音效，从当前位置重新排。
  // lastHitsoundTime 是“已排程到的未来时间”（mapTime + lookahead），
  // 所以后退判断要减去 lookahead，不能用它直接和 mapTime 比。
  const backwardThreshold = lastHitsoundTime - HITSOUND_LOOKAHEAD_MS - 100
  if (mapTime < backwardThreshold || mapTime - lastHitsoundTime > 400) {
    stopAllHitsounds()
    lastHitsoundTime = mapTime
  }

  const fromTime = lastHitsoundTime
  const toTime = mapTime + HITSOUND_LOOKAHEAD_MS
  if (toTime <= fromTime) return

  const playsInWebAudio = fullMode.value && fullBuffer
  const playbackRate = playsInWebAudio
      ? effectiveRate.value
      : (audioRef.value?.playbackRate || 1)
  // 完整歌曲和打击音效在同一个 AudioContext 里，直接用渲染时钟即可；
  // 试听片段是独立的 <audio> 元素，继续用输出时间戳对齐。
  const outputTime = playsInWebAudio ? audioContext.currentTime : getOutputContextTime()
  // 完整歌曲和音效在同一个 AudioContext 里，排程已经是精确的；
  // 试听片段是独立 <audio>，沿用调好的 10ms 校准值。
  const hitsoundOutputOffset = playsInWebAudio ? FULL_HITSOUND_OFFSET : HITSOUND_OUTPUT_OFFSET
  // 试听片段从 previewStart 开始，早于片段的物件不属于本次播放。
  // 不能只靠 mapTime 过滤：带 latency 补偿时 mapTime 会小于 previewStart，
  // 这些“片段之前”的物件会在歌曲真正开始前就触发音效。
  const previewFloor = fullMode.value ? 0 : previewStart.value

  for (const object of map.objects) {
    if (object.time > toTime) break
    if (object.time <= fromTime) continue
    if (object.time < previewFloor) continue

    // 用输出时间戳 + 相对时间排程，再叠加一个很小的设备校准偏移
    // （见 HITSOUND_OUTPUT_OFFSET 的说明）。
    const delay = (object.time - mapTime) / 1000 / playbackRate
    const when = outputTime + delay + hitsoundOutputOffset

    playObjectHitSound(object, when)
    if (object.isSlider) {
      playSliderTickSounds(object, mapTime, playbackRate, outputTime, hitsoundOutputOffset)
      playSliderEdgeSounds(object, mapTime, playbackRate, outputTime, hitsoundOutputOffset)
    }
  }

  lastHitsoundTime = toTime
}

let lastMusicVolume = 50
let lastHitsoundVolume = 50

const toggleMusicVolume = () => {
  if (volumePercent.value > 0) {
    lastMusicVolume = volumePercent.value
    volumePercent.value = 0
  } else {
    volumePercent.value = lastMusicVolume > 0 ? lastMusicVolume : 50
  }
}

const toggleHitsoundVolume = () => {
  if (hitsoundVolumePercent.value > 0) {
    lastHitsoundVolume = hitsoundVolumePercent.value
    hitsoundVolumePercent.value = 0
    stopAllHitsounds()
  } else {
    hitsoundVolumePercent.value = lastHitsoundVolume > 0 ? lastHitsoundVolume : 50
    ensureAudioContext()
    ensureHitsounds()
  }
}

/* ------------------------------------------------------------------ */
/* 音频                                                                */
/* ------------------------------------------------------------------ */

/** 把倍速同步到 <audio>；切倍速后排程中的打击音效会失效，需要重新从当前时间排 */
const applyPlaybackRate = () => {
  if (fullMode.value && fullBuffer) {
    // 完整歌曲换倍速：按当前播放位置重启 BufferSource
    const position = getFullBufferPosition()
    const wasPlaying = fullSourcePlaying
    stopAllHitsounds()
    startFullSource(position, wasPlaying)
    if (!wasPlaying) fullPauseOffset = position
    lastHitsoundTime = getCurrentMapTime()
    return
  }

  const audio = audioRef.value
  if (!audio) return
  audio.playbackRate = effectiveRate.value
  stopAllHitsounds()
  lastHitsoundTime = getCurrentMapTime()
}

const toggleRate = () => {
  rateDisabled.value = !rateDisabled.value
  applyPlaybackRate()
}

const togglePlayback = async () => {
  const audio = audioRef.value
  if (!mapData.value || fullLoading.value || fullError.value) return

  if (fullMode.value && fullBuffer) {
    if (fullSourcePlaying) {
      pauseFullSource()
      return
    }

    const duration = fullBuffer.duration || 0
    if (hasEnded.value || getFullBufferPosition() >= duration - FULL_SOURCE_END_EPSILON) {
      fullPauseOffset = 0
    }
    ensureAudioContext()
    refreshSongLatency()
    ensureHitsounds()
    startFullSource(fullPauseOffset, true)
    return
  }

  if (!audio) return

  if (audio.paused) {
    hasEnded.value = false
    if (audio.ended || (audio.duration > 0 && audio.currentTime >= audio.duration - 0.05)) {
      audio.currentTime = 0
    }
    ensureAudioContext()
    refreshSongLatency()
    lastHitsoundTime = getCurrentMapTime()
    ensureHitsounds()
    try {
      await audio.play()
    } catch {
      // 浏览器阻止自动播放时，保留画面并显示播放大按钮
    }
  } else {
    audio.pause()
    stopAllHitsounds()
  }
}

const seekAudio = (event) => {
  if (!(audioDuration.value > 0) || fullLoading.value) return

  const rect = event.currentTarget.getBoundingClientRect()
  const ratio = clamp(0, 1, (event.clientX - rect.left) / rect.width)

  if (fullMode.value && fullBuffer) {
    const wasPlaying = fullSourcePlaying
    const target = ratio * (fullBuffer.duration || 0)
    hasEnded.value = false
    startFullSource(target, wasPlaying)
    audioTime.value = target
    refreshSongLatency()
    lastHitsoundTime = getCurrentMapTime()
    stopAllHitsounds()
    return
  }

  const audio = audioRef.value
  if (!audio) return

  hasEnded.value = false
  audio.currentTime = ratio * audioDuration.value
  audioTime.value = audio.currentTime
  refreshSongLatency()
  lastHitsoundTime = getCurrentMapTime()
  stopAllHitsounds()
}

const onAudioLoadedMetadata = () => {
  if (fullMode.value && fullBuffer) return
  const audio = audioRef.value
  audioDuration.value = Number.isFinite(audio?.duration) ? audio.duration : 0
  if (audio) {
    audio.playbackRate = effectiveRate.value
    audio.volume = previewVolume.value
  }
}

const onAudioPlay = () => {
  if (fullMode.value && fullBuffer) return
  hasEnded.value = false
  isPlaying.value = true
  setPreviewPlaying(true)
  ensureAudioContext()
  if (audioRef.value) {
    audioRef.value.volume = previewVolume.value
    refreshSongLatency()
    lastHitsoundTime = getCurrentMapTime()
  }
}

const onAudioPause = () => {
  if (fullMode.value && fullBuffer) return
  // <audio> 在 load / 切 src 时可能异步派发一个“迟到的 pause”，
  // 此时元素实际上已经在播放，不能把它当成用户暂停。
  const audio = audioRef.value
  if (audio && !audio.paused) return

  isPlaying.value = false
  setPreviewPlaying(false)
  lastHitsoundTime = null
  stopAllHitsounds()
}

const onAudioEnded = () => {
  if (fullMode.value && fullBuffer) return
  hasEnded.value = true
  isPlaying.value = false
  setPreviewPlaying(false)
  lastHitsoundTime = null
  stopAllHitsounds()
}

const onAudioError = () => {
  if (fullMode.value && fullBuffer) return
  audioError.value = true
  isPlaying.value = false
  setPreviewPlaying(false)
  stopAllHitsounds()
}

const onAudioTimeUpdate = () => {
  if (fullMode.value && fullBuffer) return
  const audio = audioRef.value
  if (audio) audioTime.value = audio.currentTime || 0
}

/* ------------------------------------------------------------------ */
/* 打开 / 关闭                                                         */
/* ------------------------------------------------------------------ */

const resetPreview = ({keepFullMode = false} = {}) => {
  if (!keepFullMode) resetFullModeState()
  stopAllHitsounds()
  catchPlateX = 256
  catchMoveTarget = null
  catchMoveStartX = 256
  catchMoveStartTime = null
  catchLastFrameTime = null
  mapData.value = null
  loading.value = false
  errorMessage.value = ''
  previewStart.value = 0
  isFallbackStart.value = false
  if (!keepFullMode) {
    audioTime.value = 0
    audioDuration.value = 0
    audioError.value = false
    isPlaying.value = false
    hasEnded.value = false
    setPreviewPlaying(false)
  }
  backgroundImage.value = null
  backgroundFullImage.value = null
  backgroundFadeStart = 0
  lastHitsoundTime = null
}

const endPreview = () => {
  sessionToken++
  pendingFullMode = false
  stopRenderLoop()
  if (audioRef.value) {
    audioRef.value.pause()
  }
  rateDisabled.value = false
  panelSideLocked = false
  positionedKey = ''
  resetPreview()
}

const canPreviousDifficulty = computed(() => difficultyIndex.value > 0)
const canNextDifficulty = computed(() => (
    difficultyIndex.value >= 0 && difficultyIndex.value < difficultyList.value.length - 1
))

const refreshDifficultyIndex = async (currentBid, token) => {
  // 卡片有时只给 bid；这时从 .osu 的 Metadata 里取 BeatmapSetID
  const sid = previewState.sid
      || mapData.value?.map?.metadata?.BeatmapSetID
      || ''

  if (difficultySid !== sid) {
    difficultySid = sid
    difficultyList.value = []
    difficultyIndex.value = -1
  }

  if (!difficultyList.value.length) {
    const list = await loadBeatmapSetDifficulties({ sid })
    if (token !== sessionToken) return
    difficultyList.value = list
  }
  if (token !== sessionToken) return
  difficultyIndex.value = difficultyList.value.findIndex((item) => item.bid === currentBid)
}

const switchDifficulty = (delta) => {
  if (!previewState.open) return

  const targetIndex = difficultyIndex.value + delta
  const target = difficultyList.value[targetIndex]
  if (!target) return

  // 同一 beatmapset 的音频文件相同；完整谱面模式下切难度要保持模式与进度
  carryFullMode = fullMode.value
  carryFullPlaying = isPlaying.value

  // 先更新索引，按钮的可用状态立即跟着变
  difficultyIndex.value = targetIndex
  updateBeatmapPreview({
    sid: previewState.sid,
    bid: target.bid,
    preview: `${previewState.artist} - ${previewState.title} [${target.name}]`,
    difficulty: target.name,
    mode: target.modeChar,
    star: target.star,
    targetUrl: `https://osu.ppy.sh/b/${target.bid}`,
  })
}

const getBeatmapSetId = () => {
  const sid = previewState.sid?.toString() ?? ''
  if (sid && sid !== '0') return sid
  return mapData.value?.map?.metadata?.BeatmapSetID?.toString() ?? ''
}

const rememberFullAudio = (sid, entry) => {
  fullAudioCache.delete(sid)
  fullAudioCache.set(sid, entry)

  while (fullAudioCache.size > FULL_AUDIO_CACHE_LIMIT) {
    const [oldSid, oldEntry] = fullAudioCache.entries().next().value
    fullAudioCache.delete(oldSid)
    // 正在播放的 blob 不能提前 revoke
    if (oldEntry?.url && oldEntry.url !== audioRef.value?.src) {
      URL.revokeObjectURL(oldEntry.url)
    }
    if (oldEntry?.backgroundUrl) URL.revokeObjectURL(oldEntry.backgroundUrl)
  }
}

/** 只重置状态，不负责切换 audio.src；换谱 / 关面板时使用 */
const resetFullModeState = () => {
  fullRequestId++
  fullAbortController?.abort()
  fullAbortController = null
  fullMode.value = false
  fullLoading.value = false
  fullProgress.value = 0
  fullPhase.value = ''
  fullMirror.value = ''
  fullError.value = ''
  fullAudioFormat.value = ''
  clearFullBuffer()
}

const isAudioAtEnd = (audio, ended = false) => {
  if (ended) return true
  if (!audio || !Number.isFinite(audio.duration) || !(audio.duration > 0)) return false
  return audio.currentTime >= audio.duration - 0.05
}

const waitForAudioMetadata = (audio, timeout = 5000) => new Promise((resolve) => {
  if (!audio || audio.readyState >= 1) {
    resolve()
    return
  }

  let timer = 0
  const done = () => {
    if (timer) clearTimeout(timer)
    audio.removeEventListener('loadedmetadata', done)
    audio.removeEventListener('error', done)
    resolve()
  }

  audio.addEventListener('loadedmetadata', done, {once: true})
  audio.addEventListener('error', done, {once: true})
  timer = setTimeout(done, timeout)

  // 监听器挂上之前 metadata 可能刚好就绪
  if (audio.readyState >= 1) done()
})

/**
 * 把 audio 定位到目标秒数。
 *
 * - 试听片段只有 10 秒，目标落在片段之外时从头开始；
 * - 完整歌曲用 clampToDuration：目标超出时长时夹到结尾，而不是回到 0，
 *   保证从试听切过去时始终续在对应的位置。
 */
const seekAudioTo = async (audio, time, {clampToDuration = false} = {}) => {
  if (!audio) return 0

  await waitForAudioMetadata(audio)
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0
  let target = Number.isFinite(time) && time > 0 ? time : 0

  if (duration > 0) {
    target = clampToDuration ? clamp(0, duration, target) : (target >= duration ? 0 : target)
  } else if (!clampToDuration) {
    // 拿不到时长（试听片段）时没法判断目标是否越界，按原来的行为从头开始
    target = 0
  }

  try {
    audio.currentTime = target
  } catch {
    // 音源尚未就绪
  }
  return Number.isFinite(audio.currentTime) ? audio.currentTime : target
}

const restorePreviewAudio = async (startTime = 0, shouldPlay = false) => {
  const audio = audioRef.value
  stopAllHitsounds()
  lastHitsoundTime = null
  if (audio) {
    try {
      audio.pause()
    } catch {
      // 忽略
    }
  }

  audioSrc.value = previewState.audioUrl
  audioTime.value = Math.max(0, startTime || 0)
  audioDuration.value = 0
  audioError.value = false
  hasEnded.value = false
  isPlaying.value = false

  await nextTick()
  if (!audio) return

  try {
    audio.load()
    audio.playbackRate = effectiveRate.value
    audio.volume = previewVolume.value
  } catch {
    // 音源尚未就绪
  }

  audioTime.value = await seekAudioTo(audio, startTime)
  if (shouldPlay) {
    try {
      await audio.play()
    } catch {
      // 自动播放被阻止时保留暂停遮罩
    }
  } else {
    try {
      audio.pause()
    } catch {
      // 忽略
    }
  }
}

const playFullAudio = async (url, startTime = 0, shouldPlay = true) => {
  const audio = audioRef.value
  stopAllHitsounds()
  lastHitsoundTime = null
  audioSrc.value = url
  audioTime.value = Math.max(0, startTime || 0)
  audioDuration.value = 0
  audioError.value = false
  hasEnded.value = false
  isPlaying.value = false

  await nextTick()
  if (!audio) return

  try {
    audio.pause()
    audio.load()
    audio.playbackRate = effectiveRate.value
    audio.volume = previewVolume.value
  } catch {
    // 音源尚未就绪
  }

  audioTime.value = await seekAudioTo(audio, startTime, {clampToDuration: true})
  if (shouldPlay) {
    try {
      await audio.play()
    } catch {
      // 自动播放被浏览器阻止时保留暂停遮罩，用户点播放即可
    }
  } else {
    try {
      audio.pause()
    } catch {
      // 忽略
    }
  }
}

/**
 * @param {number|null} startMapTime 指定进入完整模式时的谱面时间；
 * 省略时从当前试听位置继续。卡片双击入口传 0，直接从歌曲开头播放。
 */
const enterFullMode = async (startMapTime = null) => {
  if (!mapData.value) return

  // 预览 -> 完整：始终按谱面绝对时间映射到完整音频。
  // 试听片段播完 / 暂停 / 重试时，audio.currentTime 仍停在片段的对应位置，
  // 所以照样能换算出完整歌曲里的续播点；不能因为片段结束就回到 0:00。
  // 完整音频的实际格式要等下载/解压完才知道，所以这里先记下谱面时间，
  // 等确定格式、能取到对应 offset 之后再换算成音频时间。
  const resumeMapTime = Number.isFinite(startMapTime) ? startMapTime : getCurrentMapTime()

  fullMode.value = true
  fullError.value = ''
  fullMirror.value = ''

  // 已经解压过的背景图直接重新淡入；没加载过则等 .osz 下载完成后处理
  if (backgroundFullImage.value) backgroundFadeStart = performance.now()

  const audio = audioRef.value
  if (audio) {
    try {
      audio.pause()
    } catch {
      // 忽略
    }
  }
  stopAllHitsounds()
  lastHitsoundTime = null
  isPlaying.value = false
  hasEnded.value = false

  const sid = getBeatmapSetId()
  if (!sid) {
    fullError.value = '缺少谱面集编号，无法下载完整音频'
    return
  }

  const startFullAudio = async (entry, format) => {
    fullAudioFormat.value = format || entry.format || ''
    const startTime = mapTimeToFullAudioTime(resumeMapTime)

    // 优先走 WebAudio：解码成 AudioBuffer 后和打击音效共用同一个时钟
    if (entry.blob) {
      const started = await startFullBufferAudio(entry.blob, sid, startTime)
      if (started) return
    }

    // 解码失败 / 旧缓存没有 blob 时退回 <audio> 播放
    const url = entry.url || (entry.blob ? URL.createObjectURL(entry.blob) : '')
    if (!url) {
      fullError.value = '完整音频不可用'
      return
    }
    await playFullAudio(url, startTime, true)
  }

  const cached = fullAudioCache.get(sid)
  if (cached) {
    fullMirror.value = cached.provider ?? ''
    fullLoading.value = false
    fullProgress.value = 1
    if (cached.backgroundUrl) applyFullBackground(cached.backgroundUrl)
    else applyFullsizeCoverFallback(sid)
    await startFullAudio(cached, cached.format)
    return
  }

  const requestId = ++fullRequestId
  fullAbortController?.abort()
  const controller = new AbortController()
  fullAbortController = controller

  fullLoading.value = true
  fullProgress.value = 0
  fullPhase.value = 'download'

  try {
    const result = await downloadFullBeatmapAudio({
      sid,
      audioFilename: mapData.value.map.general?.AudioFilename,
      backgroundFilename: mapData.value.map.backgroundFilename,
      signal: controller.signal,
      onProgress: (value) => {
        if (requestId === fullRequestId) fullProgress.value = value
      },
      onPhase: (phase, mirror) => {
        if (requestId !== fullRequestId) return
        fullPhase.value = phase
        fullMirror.value = mirror
      },
    })

    if (requestId !== fullRequestId) return

    const url = URL.createObjectURL(result.blob)
    const backgroundUrl = result.background?.blob
        ? URL.createObjectURL(result.background.blob)
        : ''
    rememberFullAudio(sid, {
      url,
      blob: result.blob,
      provider: result.provider,
      format: result.format,
      backgroundUrl,
    })
    fullMirror.value = result.provider ?? ''
    if (backgroundUrl) applyFullBackground(backgroundUrl)
    else applyFullsizeCoverFallback(sid)
    await startFullAudio({url, blob: result.blob}, result.format)
  } catch (error) {
    if (error?.name === 'AbortError' || requestId !== fullRequestId) return
    fullLoading.value = false
    fullError.value = error?.message || '完整音频加载失败'
  } finally {
    if (requestId === fullRequestId) fullAbortController = null
  }
}

const exitFullMode = async () => {
  fullRequestId++
  fullAbortController?.abort()
  fullAbortController = null

  fullLoading.value = false
  fullProgress.value = 0
  fullPhase.value = ''
  fullMirror.value = ''
  fullError.value = ''

  const wasFull = fullMode.value
  if (!wasFull) {
    fullMode.value = false
    return
  }

  // 完整 -> 预览：同样按谱面绝对时间换算，而不是直接用歌曲秒数；
  // 不在预览片段范围内或已经结束，则从头开始。
  const audio = audioRef.value
  const fullEnded = hasEnded.value || (fullBuffer
      ? getFullBufferPosition() >= (fullBuffer.duration || 0) - FULL_SOURCE_END_EPSILON
      : isAudioAtEnd(audio))
  const wasPlaying = isPlaying.value && !fullEnded
  const mapTime = getCurrentMapTime()
  const previewTime = fullEnded ? 0 : mapTimeToPreviewAudioTime(mapTime)

  stopFullSource()
  fullMode.value = false
  await restorePreviewAudio(previewTime, wasPlaying)
}

const toggleFullMode = () => {
  if (fullMode.value) {
    void exitFullMode()
  } else {
    void enterFullMode()
  }
}


const retryFullMode = () => {
  fullError.value = ''
  void enterFullMode()
}

const resumeFullPlaybackAfterSwitch = async (wasPlaying) => {
  if (!fullMode.value || fullLoading.value || fullError.value) return

  if (fullBuffer) {
    const position = getFullBufferPosition()
    const rateChanged = Math.abs(
        (fullSource?.playbackRate.value ?? effectiveRate.value) - effectiveRate.value,
    ) > 1e-6

    if (fullGain) fullGain.gain.value = previewVolume.value
    if (rateChanged) {
      startFullSource(position, wasPlaying)
    } else if (wasPlaying && !fullSourcePlaying) {
      startFullSource(position, true)
    } else if (!wasPlaying && fullSourcePlaying) {
      pauseFullSource()
    }
    return
  }

  const audio = audioRef.value
  if (!audio) return

  // 完整音频尚未建立（例如首次进入还没走完缓存流程）时重新进入完整谱面模式
  if (!audioSrc.value.startsWith('blob:')) {
    await enterFullMode()
    return
  }

  audio.playbackRate = effectiveRate.value
  audio.volume = previewVolume.value

  try {
    if (wasPlaying) {
      if (audio.paused) await audio.play()
    } else if (!audio.paused) {
      audio.pause()
    }
  } catch {
    // 自动播放被阻止时保留暂停遮罩
  }
}

// 双击入口的完整模式请求：如果谱面数据还在加载，先记下来，
// 数据就绪后跳过试听音频直接进入完整模式；否则立即放弃试听音频。
let pendingFullMode = false
let fullModeShortcutInFlight = false

/** 停止并释放试听音频，双击切完整模式时不再需要它 */
const abandonPreviewAudio = () => {
  const audio = audioRef.value
  if (audio) {
    try {
      audio.pause()
    } catch {
      // 忽略
    }
    try {
      audio.removeAttribute('src')
      audio.load()
    } catch {
      // 忽略
    }
  }

  audioSrc.value = ''
  stopAllHitsounds()
  lastHitsoundTime = null
  isPlaying.value = false
  hasEnded.value = false
  setPreviewPlaying(false)
}

const enterFullModeFromShortcut = async () => {
  if (!previewState.open || fullMode.value || fullLoading.value) return

  // 数据还没加载好时不能立刻切完整模式，等 beginPreview 完成后处理
  if (!mapData.value || loading.value) {
    pendingFullMode = true
    return
  }

  if (fullModeShortcutInFlight) return
  fullModeShortcutInFlight = true
  pendingFullMode = false

  try {
    abandonPreviewAudio()
    // 双击入口直接从歌曲开头播放，不再沿用试听片段的进度
    await enterFullMode(0)
  } finally {
    fullModeShortcutInFlight = false
  }
}

watch(() => previewState.fullRequest, (value, oldValue) => {
  // 打开 / 关闭面板时计数器会归零，只有真正递增才是新的完整模式请求
  if (!previewState.open || value <= oldValue || value <= 0) return
  void enterFullModeFromShortcut()
})

const beginPreview = async () => {
  const token = ++sessionToken
  const open = previewState.open
  const keepFullMode = carryFullMode && fullMode.value
  const fullWasPlaying = keepFullMode && carryFullPlaying

  pendingFullMode = false

  carryFullMode = false
  carryFullPlaying = false

  if (!open) return

  // 打开另一张卡片的预览时重新决定上下方向；同一面板内的难度切换保持方向。
  if (previewState.key !== positionedKey) {
    positionedKey = previewState.key
    panelSideLocked = false
    rateDisabled.value = false
  }

  // 换到另一个谱面集时重新拉取难度列表；同集内切换难度则保留。
  // 只有 sid 的卡片直接按 sid 判断；只有 bid 的卡片交给 refreshDifficultyIndex
  // 用 .osu Metadata 里的 BeatmapSetID 判断。
  if (previewState.sid && difficultySid !== previewState.sid) {
    difficultySid = previewState.sid
    difficultyList.value = []
    difficultyIndex.value = -1
  }

  anchorBaseRect = null

  await nextTick()
  if (token !== sessionToken || !previewState.open) return

  // 用 preventScroll，避免打开面板时浏览器自动滚动页面
  panelRef.value?.focus?.({ preventScroll: true })
  resizeCanvas()
  positionPanel()

  resetPreview({keepFullMode})
  loading.value = true
  loadSkinImages()
  ensureAudioContext()
  const hitsoundsPromise = ensureHitsounds()

  const audio = audioRef.value
  if (audio && !keepFullMode) {
    try {
      audio.pause()
      audio.currentTime = 0
      audio.playbackRate = effectiveRate.value
      audio.volume = previewVolume.value
    } catch {
      // 忽略：音源尚未就绪
    }
  }

  try {
    const [data] = await Promise.all([
      loadBeatmapPreviewData({
        sid: previewState.sid,
        bid: previewState.bid,
        mode: previewState.mode,
        star: previewState.star,
        preview: previewState.preview,
      }),
      hitsoundsPromise,
    ])

    if (token !== sessionToken || !previewState.open) return

    mapData.value = data
    prepareCatchMap(data.map)
    sevenPlusOne.value = !!data.map.specialStyle
    previewStart.value = data.previewStart
    isFallbackStart.value = data.fallback
    loading.value = false
    loadBackground(previewState.sid)
    // 同谱面集内切难度会保留完整模式：把已解压的完整背景重新挂上
    if (keepFullMode && fullMode.value) {
      const fullSid = getBeatmapSetId()
      const cachedFull = fullSid ? fullAudioCache.get(fullSid) : null
      if (cachedFull?.backgroundUrl) applyFullBackground(cachedFull.backgroundUrl)
      else if (cachedFull) applyFullsizeCoverFallback(fullSid)
    }
    void refreshDifficultyIndex(data.bid, token)

    await nextTick()
    if (token !== sessionToken) return
    resizeCanvas()
    syncPanelToAnchor()
    startRenderLoop()

    if (keepFullMode) {
      await resumeFullPlaybackAfterSwitch(fullWasPlaying)
    } else if (pendingFullMode || previewState.fullRequest > 0) {
      // 加载期间收到了双击请求：此时试听音频还没开始加载，直接进完整模式
      await enterFullModeFromShortcut()
    } else if (audio && previewState.audioUrl) {
      // 普通单击入口：到这里才开始加载试听音频，避免双击时产生无用的请求
      audioSrc.value = previewState.audioUrl
      await nextTick()
      if (token !== sessionToken) return
      audio.playbackRate = effectiveRate.value
      audio.volume = previewVolume.value
      try {
        audio.currentTime = 0
        await audio.play()
      } catch {
        // 等用户按播放键
      }
    }
  } catch (error) {
    if (token !== sessionToken) return
    loading.value = false
    errorMessage.value = error?.message || '谱面加载失败，请稍后重试'
  }
}

watch(
    () => [previewState.open, previewState.key, previewState.bid],
    () => {
      if (previewState.open) {
        void beginPreview()
      } else {
        endPreview()
      }
    },
    // pre：关闭时还能拿到 audio 元素并立即 pause，避免残留声音
    {flush: 'pre'},
)

// 播放结束后：文字「重新播放」+ 刷新箭头按钮，点击后从片段开头再播一次
const replayPreview = async () => {
  if (!mapData.value) return

  hasEnded.value = false
  stopAllHitsounds()
  lastHitsoundTime = null
  catchPlateX = 256
  catchMoveTarget = null
  catchMoveStartX = 256
  catchMoveStartTime = null
  catchLastFrameTime = null
  ensureAudioContext()
  refreshSongLatency()

  if (fullMode.value && fullBuffer) {
    ensureHitsounds()
    startFullSource(0, true)
    return
  }

  const audio = audioRef.value
  if (!audio) return
  audio.playbackRate = effectiveRate.value
  audio.volume = previewVolume.value

  try {
    audio.currentTime = 0
    await audio.play()
  } catch {
    // 浏览器阻止播放时保持播放按钮状态
  }
}



watch(volumePercent, (value) => {
  if (audioRef.value) {
    audioRef.value.volume = clamp(0, 1, value / 100)
  }
  if (fullGain) {
    fullGain.gain.value = clamp(0, 1, value / 100)
  }
})

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

const drawFrame = (mapTime) => {
  if (!ctx || !mapData.value) return

  const map = mapData.value.map

  // 背景直接在设备像素空间绘制；窗口宽高比变化时
  // 背景不会被非等比拉伸，和 osu! 的“cover”行为一致。
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  drawBackground()

  // 谱面绘制在 inset 的游玩区域内。
  // 注意：这里不能把绘制裁剪到 512x384。osu! 的物件中心可以正好在
  // 游玩区边缘，物件本身会伸到游玩区外的可视画面里；裁剪会把它们切掉。
  ctx.setTransform(
      playfield.scaleX, 0, 0, playfield.scaleY,
      playfield.x, playfield.y,
  )

  drawGuideGrid()

  if (map.mode === 1) drawTaiko(map, mapTime)
  else if (map.mode === 2) drawCatch(map, mapTime)
  else if (map.mode === 3) drawMania(map, mapTime)
  else drawStandard(map, mapTime)

  drawPlayfieldBorder()
  drawFrameCorners()
}

const drawPlayfieldBorder = () => {
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
  ctx.lineWidth = 1
  ctx.strokeRect(0.5, 0.5, 511, 383)
  ctx.restore()
}

const drawBackground = () => {
  const width = ctx.canvas.width
  const height = ctx.canvas.height
  const image = backgroundImage.value
  const fullImage = backgroundFullImage.value
  // 预览模式始终只画 cover；完整模式才叠加谱面文件夹里的真实背景
  const fullActive = fullMode.value && !!fullImage && fullImage.width > 0
  const progress = fullActive
      ? clamp(0, 1, (performance.now() - backgroundFadeStart) / BACKGROUND_FADE_MS)
      : 0

  if ((image && image.width > 0) || fullActive) {
    const drawCover = (source, alpha = 1) => {
      if (!source || source.width <= 0 || source.height <= 0) return
      const scale = Math.max(width / source.width, height / source.height)
      const drawWidth = source.width * scale
      const drawHeight = source.height * scale
      if (alpha < 1) {
        ctx.save()
        ctx.globalAlpha = alpha
      }
      ctx.drawImage(
          source,
          (width - drawWidth) / 2,
          (height - drawHeight) / 2,
          drawWidth,
          drawHeight,
      )
      if (alpha < 1) ctx.restore()
    }

    // 完整图完全淡入后就不再重复绘制底下的 cover
    if (image && (!fullActive || progress < 1)) drawCover(image)

    if (fullActive) {
      // smoothstep，让完整图的淡入更自然
      const eased = progress * progress * (3 - 2 * progress)
      drawCover(fullImage, eased)
    }
  } else {
    const gradient = ctx.createLinearGradient(0, 0, width, height)
    gradient.addColorStop(0, '#252638')
    gradient.addColorStop(0.55, '#161722')
    gradient.addColorStop(1, '#0d0e14')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
  }

  ctx.fillStyle = 'rgba(8, 10, 16, 0.68)'
  ctx.fillRect(0, 0, width, height)

  const centerX = width / 2
  const centerY = height / 2
  const vignette = ctx.createRadialGradient(
      centerX, centerY, Math.min(width, height) * 0.18,
      centerX, centerY, Math.hypot(width, height) * 0.6,
  )
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)')
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.55)')
  ctx.fillStyle = vignette
  ctx.fillRect(0, 0, width, height)
}

const drawGuideGrid = () => {
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)'
  ctx.lineWidth = 1
  for (let x = 64; x < 512; x += 64) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, 384)
    ctx.stroke()
  }
  for (let y = 48; y < 384; y += 48) {
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(512, y)
    ctx.stroke()
  }
  ctx.restore()
}

const drawFrameCorners = () => {
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)'
  ctx.lineWidth = 2
  const size = 14
  const inset = 8
  const corners = [
    [inset, inset, 1, 1],
    [512 - inset, inset, -1, 1],
    [inset, 384 - inset, 1, -1],
    [512 - inset, 384 - inset, -1, -1],
  ]
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath()
    ctx.moveTo(x + dx * size, y)
    ctx.lineTo(x, y)
    ctx.lineTo(x, y + dy * size)
    ctx.stroke()
  }
  ctx.restore()
}

const HIT_FADEOUT_MS = 233
const easeOut = (t) => (1.5 * t) / (0.5 + t)

// 命中后的放大 + 淡出：参考 osu-preview 的 circleScale / fadeout
const getHitAfterState = (object, mapTime) => {
  if (mapTime <= object.time) {
    return { progress: 0, scale: 1, numberAlpha: 1 }
  }
  const progress = clamp(0, 1, (mapTime - object.time) / HIT_FADEOUT_MS)
  return {
    progress,
    scale: 1 + easeOut(progress) * 0.35,
    numberAlpha: clamp(0, 1, 1 - (mapTime - object.time) / 60),
  }
}

const objectAlpha = (object, mapTime, preempt, fadeIn) => {
  const appear = object.time - preempt
  if (mapTime < appear) return 0

  let alpha = 1
  if (mapTime < appear + fadeIn && fadeIn > 0) {
    alpha = clamp(0, 1, (mapTime - appear) / fadeIn)
  }

  if (object.isCircle && mapTime > object.time) {
    const fadeOut = clamp(0, 1, 1 - (mapTime - object.time) / HIT_FADEOUT_MS)
    alpha = Math.min(alpha, fadeOut)
  }

  if (object.isSlider && mapTime > object.endTime) {
    // 滑条结束后的渐出：和 osu! 一样约 233ms，不能突然消失
    const fadeOut = clamp(0, 1, 1 - (mapTime - object.endTime) / 233)
    alpha = Math.min(alpha, fadeOut)
  }

  return alpha
}

/* ------------------------------------------------------------------ */
/* standard 光标                                                        */
/* ------------------------------------------------------------------ */

// @2x 贴图按一半尺寸绘制，和 osu! 的 skin 规则一致。
const CURSOR_SIZE = 76
const CURSOR_MIDDLE_SIZE = 30
const CURSOR_TRAIL_SIZE = 24
const CURSOR_TRAIL_STEP_MS = 18
const CURSOR_TRAIL_COUNT = 12

const smoothStep = (value) => value * value * (3 - 2 * value)

// 按下 / 松开的缩放参考 osu!lazer：
// OsuCursorContainer 在按键按下时 Expand()、松开时 Contract()，
// SkinnableCursor 因此把光标放大到 1.2；按下用 OutElasticHalf，
// 松开用 OutQuad，时长都是 400ms。slider 按住期间保持放大。
const CURSOR_PRESS_SCALE = 1.2
const CURSOR_SCALE_ANIM_MS = 400
const CIRCLE_PRESS_MS = 100
const CURSOR_PRESS_WINDOW_MS = 1000

const ELASTIC_CONST = (Math.PI * 2) / 0.3
const ELASTIC_CONST2 = 0.3 / 4
const ELASTIC_OFFSET_HALF = 2 ** -10 * Math.sin((0.5 - ELASTIC_CONST2) * ELASTIC_CONST)

const easeOutQuad = (value) => 1 - (1 - value) * (1 - value)
const easeOutElasticHalf = (value) => (
    2 ** (-10 * value) * Math.sin((0.5 * value - ELASTIC_CONST2) * ELASTIC_CONST)
    + 1 - ELASTIC_OFFSET_HALF * value
)

/** 圆圈短暂按下；滑条 / 转盘从开始一直按住到结束 */
const buildCursorPressTransitions = (map) => {
  if (map._cursorPressTransitions) return map._cursorPressTransitions

  const events = []
  for (const object of map.objects) {
    if (object.isSlider || object.isSpinner) {
      events.push({time: object.time, delta: 1})
      events.push({time: object.endTime, delta: -1})
    } else {
      events.push({time: object.time, delta: 1})
      events.push({time: object.time + CIRCLE_PRESS_MS, delta: -1})
    }
  }
  events.sort((a, b) => a.time - b.time || a.delta - b.delta)

  const transitions = []
  let downCount = 0
  let pressed = false
  for (const event of events) {
    downCount = Math.max(0, downCount + event.delta)
    const nextPressed = downCount > 0
    if (nextPressed !== pressed) {
      transitions.push({time: event.time, pressed: nextPressed})
      pressed = nextPressed
    }
  }

  map._cursorPressTransitions = transitions
  return transitions
}

/** 二分找到第一个时间严格大于 time 的转场 */
const findTransitionIndexAfter = (transitions, time) => {
  let low = 0
  let high = transitions.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (transitions[middle].time <= time) low = middle + 1
    else high = middle
  }
  return low
}

const animateCursorScale = (from, pressed, elapsed) => {
  const to = pressed ? CURSOR_PRESS_SCALE : 1
  if (!(elapsed > 0) || from === to) return from
  const progress = clamp(0, 1, elapsed / CURSOR_SCALE_ANIM_MS)
  if (progress >= 1) return to
  const eased = pressed ? easeOutElasticHalf(progress) : easeOutQuad(progress)
  return from + (to - from) * eased
}

/** 光标在 mapTime 的按下缩放；通过回放最近 1 秒的按下 / 松开事件保证 seek 后也一致 */
const getCursorPressScale = (map, mapTime) => {
  if (!skinCursorExpand) return 1

  const transitions = buildCursorPressTransitions(map)
  if (!transitions.length) return 1

  const windowStart = mapTime - CURSOR_PRESS_WINDOW_MS
  const startIndex = findTransitionIndexAfter(transitions, windowStart)
  let pressed = startIndex > 0 ? transitions[startIndex - 1].pressed : false

  // 窗口起点之前的状态已经播放完动画，可以直接按目标尺寸作为起点
  let scale = pressed ? CURSOR_PRESS_SCALE : 1
  let segmentStart = windowStart

  for (let i = startIndex; i < transitions.length; i++) {
    const transition = transitions[i]
    if (transition.time > mapTime) break
    scale = animateCursorScale(scale, pressed, transition.time - segmentStart)
    pressed = transition.pressed
    segmentStart = transition.time
  }

  return animateCursorScale(scale, pressed, mapTime - segmentStart)
}

const findObjectIndexAt = (objects, time) => {
  let low = 0
  let high = objects.length - 1
  let result = -1

  while (low <= high) {
    const middle = (low + high) >> 1
    if (objects[middle].time <= time) {
      result = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return result
}

// 转盘期间光标绕中心旋转，模拟 Auto 的打转
const spinnerCursorPosition = (object, mapTime) => {
  const radius = 64
  const angle = ((mapTime - object.time) / 260) * Math.PI * 2
  return {
    x: object.x + Math.cos(angle) * radius,
    y: object.y + Math.sin(angle) * radius,
  }
}

const objectEndPosition = (object) => {
  if (object.isSlider) return getSliderBallPosition(object, object.endTime)
  if (object.isSpinner) return spinnerCursorPosition(object, object.endTime)
  return {x: object.x, y: object.y}
}

/**
 * 光标在 mapTime 的位置：
 * - 物件持续时间内：圆圈停在物件上；滑条沿滑条路径移动（含折返）；转盘绕中心旋转
 * - 物件结束后：按与下一个物件的间距，平滑移动到下一个物件
 */
const getCursorPosition = (map, mapTime) => {
  const objects = map.objects
  if (!objects.length) return null

  const index = findObjectIndexAt(objects, mapTime)
  if (index < 0) {
    const first = objects[0]
    return {x: first.x, y: first.y}
  }

  const current = objects[index]
  if (mapTime <= current.endTime) {
    if (current.isSlider) return getSliderBallPosition(current, mapTime)
    if (current.isSpinner) return spinnerCursorPosition(current, mapTime)
    return {x: current.x, y: current.y}
  }

  const from = objectEndPosition(current)
  const next = objects[index + 1]
  if (!next) return from
  // 物件时间重叠时没有移动空间，直接落到下一个物件
  if (next.time <= current.endTime) return {x: next.x, y: next.y}

  const progress = clamp(0, 1, (mapTime - current.endTime) / (next.time - current.endTime))
  const eased = smoothStep(progress)
  return {
    x: from.x + (next.x - from.x) * eased,
    y: from.y + (next.y - from.y) * eased,
  }
}

const drawCursorTrail = (map, mapTime) => {
  const image = skinImages.cursorTrail
  if (!image || !image.complete || !image.naturalWidth) return

  // 从远到近绘制，保证靠近光标的点压在上层
  let lastPosition = null
  for (let i = CURSOR_TRAIL_COUNT; i >= 1; i--) {
    const sampleTime = mapTime - i * CURSOR_TRAIL_STEP_MS
    const position = getCursorPosition(map, sampleTime)
    if (!position) continue
    // 光标静止时轨迹点会完全重叠，跳过避免叠出一块亮斑
    if (lastPosition && Math.hypot(position.x - lastPosition.x, position.y - lastPosition.y) < 0.5) {
      continue
    }
    const alpha = (1 - i / (CURSOR_TRAIL_COUNT + 1)) * 0.55
    // 轨迹点保留生成时的光标尺寸（lazer 的 NewPartScale 同样如此）
    const size = CURSOR_TRAIL_SIZE * getCursorPressScale(map, sampleTime)
    drawCenteredImage(image, position.x, position.y, size, alpha)
    lastPosition = position
  }
}

const drawStandardCursor = (map, mapTime) => {
  const objects = map.objects
  if (!objects.length) return

  const first = objects[0]
  const last = objects[objects.length - 1]
  if (mapTime < first.time - map.preempt) return
  if (mapTime > last.endTime + 400) return

  const position = getCursorPosition(map, mapTime)
  if (!position) return

  drawCursorTrail(map, mapTime)

  const pressScale = getCursorPressScale(map, mapTime)
  // 只放大 cursor 本体；cursormiddle 在 osu! 里不参与 Expand
  if (!drawCenteredImage(skinImages.cursor, position.x, position.y, CURSOR_SIZE * pressScale, 1)) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(position.x, position.y, (CURSOR_SIZE / 2) * pressScale, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(position.x, position.y, 2, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'
    ctx.fill()
    ctx.restore()
  }

  drawCenteredImage(skinImages.cursorMiddle, position.x, position.y, CURSOR_MIDDLE_SIZE, 1)
}

const drawStandard = (map, mapTime) => {
  const {radius, preempt, fadeIn} = map

  // osu! 的绘制顺序是从最后一个物件倒着画到第一个：
  // 先出现的物件后画，因此会盖在后出现的物件上方。
  for (let i = map.objects.length - 1; i >= 0; i--) {
    const object = map.objects[i]

    if (object.time - preempt > mapTime) continue
    if (object.endTime + 250 < mapTime) continue

    if (object.isSpinner) {
      drawSpinner(object, mapTime, preempt, fadeIn)
      continue
    }

    if (object.isSlider) {
      drawSliderPath(object, mapTime, radius, preempt, fadeIn)
      drawSliderHeadAndBall(object, mapTime, radius, preempt, fadeIn)
      continue
    }

    const alpha = objectAlpha(object, mapTime, preempt, fadeIn)
    if (alpha <= 0) continue

    if (mapTime < object.time) {
      drawApproachCircle(object, mapTime, radius, preempt, alpha)
    }

    const after = getHitAfterState(object, mapTime)
    drawHitCircle(object, radius, alpha, after.scale, after.numberAlpha)
  }

  drawStandardCursor(map, mapTime)
}

const drawApproachCircle = (object, mapTime, radius, preempt, alpha) => {
  const appear = object.time - preempt
  if (preempt <= 0 || mapTime < appear) return

  const progress = clamp(0, 1, (mapTime - appear) / preempt)
  const scale = 2.45 - 1.45 * progress
  const image = skinImages.approachCircle

  if (image && drawCenteredImage(image, object.x, object.y, radius * 2 * scale, alpha * 0.9)) {
    return
  }

  ctx.save()
  ctx.globalAlpha = alpha * 0.88
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
  ctx.lineWidth = Math.max(1.2, radius * 0.075)
  ctx.beginPath()
  ctx.arc(object.x, object.y, radius * scale, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()
}

const comboColor = (object) => COMBO_COLORS[object.comboIndex % COMBO_COLORS.length]

const traceSliderTrack = (context, points) => {
  context.beginPath()
  context.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) context.lineTo(points[i].x, points[i].y)
}

/**
 * 把一条滑条轨道渲染成离屏贴图并缓存。
 *
 * 参考 osu! 默认皮肤的 SliderBody：轨道由边缘到中心的不透明度渐变组成，
 * 而不是一条纯色带。这里用同心描边逐层“擦除 + 重画”来控制每一环的最终
 * 不透明度，避免半透明描边层层叠加后中心越来越不透明。
 * 烘成贴图后每帧只需要 drawImage，窗口尺寸变化时会自动重建。
 */
const getSliderTrackSprite = (object, radius) => {
  const path = buildSliderPath(object)
  const points = path.points
  if (points.length < 2) return null

  const mapScale = Math.min(playfield.scaleX, playfield.scaleY)
  if (!(mapScale > 0)) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }

  const padding = radius * SLIDER_TRACK_OUTLINE_RATIO * 0.5 + 2
  minX -= padding
  minY -= padding
  maxX += padding
  maxY += padding

  const spriteWidth = maxX - minX
  const spriteHeight = maxY - minY
  if (!(spriteWidth > 0) || !(spriteHeight > 0)) return null

  // 分辨率跟随游玩区缩放，同时限制单张贴图的总像素数：
  // 全屏时一条斜穿整个游玩区的长滑条很容易占用过多显存。
  const areaLimit = Math.sqrt(SLIDER_TRACK_MAX_SPRITE_PIXELS / (spriteWidth * spriteHeight))
  const renderScale = clamp(0.5, Math.min(2.5, areaLimit), mapScale)

  const cached = object._sliderTrackSprite
  if (
    cached
    && cached.scale === renderScale
    && cached.radius === radius
    && cached.trackOpacity === SLIDER_TRACK_OPACITY
  ) {
    return cached
  }

  const width = Math.max(1, Math.ceil(spriteWidth * renderScale))
  const height = Math.max(1, Math.ceil(spriteHeight * renderScale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return null

  context.setTransform(
      renderScale, 0, 0, renderScale,
      -minX * renderScale, -minY * renderScale,
  )
  context.lineCap = 'round'
  context.lineJoin = 'round'

  // 1. 外圈白色描边保持 1.0 不透明度，并挖掉内部，避免它透到轨道主体下面。
  context.strokeStyle = 'rgba(255, 255, 255, 1)'
  context.lineWidth = radius * SLIDER_TRACK_OUTLINE_RATIO
  traceSliderTrack(context, points)
  context.stroke()

  context.globalCompositeOperation = 'destination-out'
  context.strokeStyle = '#000000'
  context.lineWidth = radius * SLIDER_TRACK_WIDTH_RATIO
  traceSliderTrack(context, points)
  context.stroke()
  context.globalCompositeOperation = 'source-over'

  // 2. 轨道主体：连击色不变，从边缘 0.8 向中心线性降到 0.3，
  //    再整体乘 SLIDER_TRACK_OPACITY。每一环先擦掉内部再重画，
  //    这样最终不透明度就是设定值，而不是多层叠加后的结果。
  const accentColour = comboColor(object)
  for (let i = 0; i < SLIDER_TRACK_STEPS; i++) {
    const progress = Math.pow(i / (SLIDER_TRACK_STEPS - 1), 1.15)
    const widthScale = 1 - progress * (1 - SLIDER_TRACK_MIN_WIDTH_SCALE)
    const lineWidth = radius * SLIDER_TRACK_WIDTH_RATIO * widthScale

    if (i > 0) {
      context.globalCompositeOperation = 'destination-out'
      context.globalAlpha = 1
      context.strokeStyle = '#000000'
      context.lineWidth = lineWidth
      traceSliderTrack(context, points)
      context.stroke()
      context.globalCompositeOperation = 'source-over'
    }

    const ringOpacity = SLIDER_TRACK_EDGE_OPACITY
        - (SLIDER_TRACK_EDGE_OPACITY - SLIDER_TRACK_CENTRE_OPACITY) * progress
    context.globalAlpha = ringOpacity * SLIDER_TRACK_OPACITY
    context.strokeStyle = accentColour
    context.lineWidth = lineWidth
    traceSliderTrack(context, points)
    context.stroke()
  }

  context.globalAlpha = 1
  context.globalCompositeOperation = 'source-over'

  const sprite = {
    canvas,
    x: minX,
    y: minY,
    width: spriteWidth,
    height: spriteHeight,
    scale: renderScale,
    radius,
    trackOpacity: SLIDER_TRACK_OPACITY,
  }
  object._sliderTrackSprite = sprite
  return sprite
}

const drawHitCircle = (object, radius, alpha = 1, scale = 1, numberAlpha = 1) => {
  if (alpha <= 0) return

  const color = comboColor(object)
  const drawRadius = radius * scale

  ctx.save()
  ctx.globalAlpha = alpha

  ctx.beginPath()
  ctx.arc(object.x, object.y, drawRadius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()

  // 皮肤白圈叠加层；没有加载到图片时退回描边
  if (!drawCenteredImage(skinImages.hitcircleOverlay, object.x, object.y, drawRadius * 2, alpha)) {
    ctx.lineWidth = Math.max(1.4, drawRadius * 0.085)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)'
    ctx.stroke()
  }

  if (numberAlpha > 0) {
    ctx.globalAlpha = alpha * numberAlpha
    drawComboNumber(object, drawRadius)
  }

  ctx.restore()
}

const drawComboNumber = (object, radius) => {
  const number = object.comboNumber
  if (!number) return

  ctx.save()
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${Math.max(10, radius * 0.95)}px "Torus Bold", "Torus SemiBold", Arial, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
  ctx.shadowBlur = 4
  ctx.fillText(number.toString(), object.x, object.y + radius * 0.02)
  ctx.restore()
}

const drawSliderPath = (object, mapTime, radius, preempt, fadeIn) => {
  const alpha = objectAlpha(object, mapTime, preempt, fadeIn)
  if (alpha <= 0) return

  ctx.save()
  ctx.globalAlpha = alpha

  // 轨道使用预渲染贴图：主体是 osu! 风格的连击色透明度渐变
  //（边缘 0.8 → 中心 0.3，再乘 SLIDER_TRACK_OPACITY），
  // 白色描边已经在贴图内保持 1.0 不透明度。
  const sprite = getSliderTrackSprite(object, radius)
  if (sprite) {
    ctx.drawImage(sprite.canvas, sprite.x, sprite.y, sprite.width, sprite.height)
  }

  ctx.restore()
}

const drawSliderHeadAndBall = (object, mapTime, radius, preempt, fadeIn) => {
  const alpha = objectAlpha(object, mapTime, preempt, fadeIn)
  if (alpha <= 0) return

  ctx.save()

  // 滑条头复用 hitcircle 的命中效果：233ms 内放大并淡出，
  // 数字在前 60ms 内消失；之后只保留轨道和滑条球。
  const after = getHitAfterState(object, mapTime)
  const headAlpha = mapTime <= object.time ? alpha : alpha * (1 - after.progress)

  // 折返箭头画在滑条头圆圈下方：先画箭头，再画头圆圈和数字，
  // 这样折返回到起点时箭头不会压住 hitcircle 的数字。
  if (object.slides > 1) {
    drawRepeatMarks(object, buildSliderPath(object), radius, alpha, mapTime)
  }

  if (mapTime < object.time) drawApproachCircle(object, mapTime, radius, preempt, alpha)
  if (headAlpha > 0) {
    drawHitCircle(object, radius, headAlpha, after.scale, after.numberAlpha)
  }

  ctx.globalAlpha = alpha

  // 滑条球
  if (mapTime >= object.time && mapTime <= object.endTime) {
    const ball = getSliderBallPosition(object, mapTime)

    // 跟随圈
    ctx.beginPath()
    ctx.arc(ball.x, ball.y, radius * 1.22, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)'
    ctx.lineWidth = Math.max(1.2, radius * 0.055)
    ctx.stroke()

    // 滑条球本体
    ctx.beginPath()
    ctx.arc(ball.x, ball.y, radius * 0.9, 0, Math.PI * 2)
    ctx.fillStyle = comboColor(object)
    ctx.fill()
    ctx.lineWidth = Math.max(1.4, radius * 0.09)
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(ball.x - radius * 0.24, ball.y - radius * 0.26, radius * 0.2, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)'
    ctx.fill()
  }

  ctx.restore()
}

const drawRepeatMarks = (object, path, radius, alpha, mapTime) => {
  const points = path.points
  if (points.length < 2) return

  // 和 hitcircle 数字一样：折返点最后一次被滑条球经过后 60ms 内淡出
  const fadeAfterLastPass = (lastPassTime) => (
      mapTime <= lastPassTime
          ? 1
          : clamp(0, 1, 1 - (mapTime - lastPassTime) / 60)
  )

  const drawArrow = (point, angle, arrowAlpha) => {
    if (arrowAlpha <= 0) return

    const size = radius * 1.6
    if (drawCenteredImage(skinImages.repeatArrow, point.x, point.y, size, arrowAlpha, angle)) {
      return
    }

    // 没有 reversearrow 贴图时的后备三角形
    ctx.save()
    ctx.translate(point.x, point.y)
    ctx.rotate(angle)
    ctx.globalAlpha = arrowAlpha
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
    ctx.beginPath()
    ctx.moveTo(size * 0.28, 0)
    ctx.lineTo(-size * 0.2, -size * 0.28)
    ctx.lineTo(-size * 0.2, size * 0.28)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }

  const slides = Math.max(1, object.slides)
  const duration = object.duration
  // 折返箭头只应该存在到该点「最后一次作为折返点」为止。
  // 滑条最后一段不会再折返，因此不能按最后一次经过来算，否则
  // 结束时会在滑条尾（或起点尾）多留一个箭头。
  //
  // 终点作为折返点的时间：slides 为偶数时是 endTime - duration，
  // 为奇数时是 endTime - 2 * duration（最后一次经过的 endTime 是结束，不是折返）。
  // 起点同理，奇偶互换。
  const endArrowFadeAt = object.endTime - (slides % 2 === 1 ? duration * 2 : duration)
  const startArrowFadeAt = object.endTime - (slides % 2 === 0 ? duration * 2 : duration)

  const last = points[points.length - 1]
  const beforeLast = points[points.length - 2] ?? points[0]
  // 终点箭头反向指回轨道
  drawArrow(
      last,
      Math.atan2(last.y - beforeLast.y, last.x - beforeLast.x) + Math.PI,
      alpha * fadeAfterLastPass(endArrowFadeAt),
  )

  // 起点箭头下面的圆圈删掉了：只有滑条最终停下的位置才需要 hitcircle（尾圆），
  // 中间的折返端只画箭头，否则真正的滑条头淡出后会留下一个不该存在的圆圈。
  if (object.slides > 2) {
    const first = points[0]
    const second = points[1] ?? last
    const startArrowAlpha = alpha * fadeAfterLastPass(startArrowFadeAt)
    drawArrow(
        first,
        Math.atan2(second.y - first.y, second.x - first.x),
        startArrowAlpha,
    )
  }
}

// 转盘贴图使用 OWC skin 的 legacy new-style 组件。
// osu!legacy 的 SPRITE_SCALE 是 0.625，stable 的 640x480 换算到
// 预览的 512x384 还要再乘 0.8，因此统一乘 0.5。
const SPINNER_SPRITE_SCALE = 0.625 * 0.8
const SPINNER_MIDDLE_SIZE = (1321 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_MIDDLE2_SIZE = (64 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_SPIN_WIDTH = (686 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_SPIN_HEIGHT = (238 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_CLEAR_WIDTH = (638 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_CLEAR_HEIGHT = (244 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_APPROACH_SIZE = (1150 / 2) * SPINNER_SPRITE_SCALE
const SPINNER_SPIN_OFFSET_Y = (335 + 45 - 16 - 240) * 0.8
const SPINNER_CLEAR_OFFSET_Y = (115 + 45 - 16 - 240) * 0.8
const SPINNER_FADE_IN_MS = 400
const SPINNER_FADE_OUT_MS = 240

const drawSpinner = (object, mapTime, preempt, fadeIn) => {
  if (mapTime < object.time - preempt || mapTime > object.endTime + SPINNER_FADE_OUT_MS) return

  const start = object.time
  const end = object.endTime
  const duration = Math.max(1, end - start)
  const centerX = object.x
  const centerY = object.y

  // 接近圈：从 preempt 开始收缩，到转盘开始时结束
  if (mapTime <= start) {
    const approachAlpha = objectAlpha(object, mapTime, preempt, fadeIn)
    if (approachAlpha > 0) {
      const approachProgress = clamp(0, 1, (mapTime - (start - preempt)) / Math.max(1, preempt))
      const approachScale = 1.86 - 0.86 * approachProgress
      drawCenteredImage(
          skinImages.spinnerApproachCircle,
          centerX, centerY,
          SPINNER_APPROACH_SIZE * approachScale,
          approachAlpha,
      )
    }
  }

  // 转盘本体：开始前 400ms 渐入，结束后 240ms 渐出
  const bodyAlpha = mapTime < start
      ? clamp(0, 1, (mapTime - (start - SPINNER_FADE_IN_MS)) / SPINNER_FADE_IN_MS)
      : mapTime <= end
          ? 1
          : clamp(0, 1, 1 - (mapTime - end) / SPINNER_FADE_OUT_MS)
  if (bodyAlpha <= 0) return

  const middleDrawn = drawCenteredImage(
      skinImages.spinnerMiddle, centerX, centerY, SPINNER_MIDDLE_SIZE, bodyAlpha,
  )
  if (!middleDrawn) {
    // 贴图缺失时的后备转盘，避免完全没有反馈
    ctx.save()
    ctx.globalAlpha = bodyAlpha * 0.35
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(centerX, centerY, 118, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = bodyAlpha * 0.9
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.arc(centerX, centerY, 118, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }

  // 旋转的中盘
  const rotation = ((mapTime - start) / 1000) * Math.PI * 4
  drawCenteredImage(skinImages.spinnerMiddle2, centerX, centerY, SPINNER_MIDDLE2_SIZE, bodyAlpha, rotation)

  // SPIN 在最后 400ms 淡出，CLEAR 同时淡入
  const spinFadeLength = Math.min(400, duration)
  const spinAlpha = bodyAlpha
      * clamp(0, 1, (mapTime - (start - 200)) / 200)
      * clamp(0, 1, (end - mapTime) / spinFadeLength)
  const clearAlpha = bodyAlpha * clamp(0, 1, (mapTime - (end - spinFadeLength)) / 200)

  if (spinAlpha > 0) {
    drawCenteredImageRect(
        skinImages.spinnerSpin,
        centerX, centerY + SPINNER_SPIN_OFFSET_Y,
        SPINNER_SPIN_WIDTH, SPINNER_SPIN_HEIGHT,
        spinAlpha,
    )
  }
  if (clearAlpha > 0) {
    drawCenteredImageRect(
        skinImages.spinnerClear,
        centerX, centerY + SPINNER_CLEAR_OFFSET_Y,
        SPINNER_CLEAR_WIDTH, SPINNER_CLEAR_HEIGHT,
        clearAlpha,
    )
  }
}

/* ------------------------------------------------------------------ */
/* 其他模式                                                            */
/* ------------------------------------------------------------------ */

const roundedRect = (x, y, width, height, radius) => {
  const r = Math.min(radius, Math.abs(width) / 2, Math.abs(height) / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

const taikoColor = (object) => (
    (object.hitSound & 2) || (object.hitSound & 8) ? '#6cc4ff' : '#ff6b57'
)

const drawTaiko = (map, mapTime) => {
  // 和 osu!taiko 一致：鼓在左侧，音符从画面右侧向左滚动到判定线
  const hitX = 128
  const preempt = Math.max(650, map.preempt)
  const noteRadius = 25
  const travel = 512 - hitX + 80

  ctx.save()

  ctx.fillStyle = 'rgba(255, 255, 255, 0.05)'
  ctx.fillRect(0, 286, 512, 44)

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)'
  ctx.lineWidth = 3
  ctx.beginPath()
  ctx.moveTo(hitX, 74)
  ctx.lineTo(hitX, 326)
  ctx.stroke()

  // 判定线内侧的鼓面提示
  ctx.save()
  ctx.globalAlpha = 0.22
  ctx.fillStyle = '#ff66aa'
  ctx.beginPath()
  ctx.arc(hitX, 192, noteRadius + 7, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  const drawHitBurst = (x) => {
    ctx.save()
    ctx.globalAlpha = 0.55
    ctx.strokeStyle = '#ffffff'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(x, 192, 34, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }

  // 判定线左侧（击打位置之后）不再绘制物件：命中后物件在鼓面处被吃掉
  ctx.save()
  ctx.beginPath()
  ctx.rect(hitX, 0, 552 - hitX, 384)
  ctx.clip()

  const hitBursts = []

  for (const object of map.objects) {
    if (object.time - preempt > mapTime) break
    if (object.endTime + 160 < mapTime) continue

    const x = hitX + ((object.time - mapTime) / preempt) * travel
    const closeToHit = Math.abs(object.time - mapTime) < 90

    if (object.isSlider) {
      const endX = hitX + ((object.endTime - mapTime) / preempt) * travel
      const left = Math.min(x, endX)
      const right = Math.max(x, endX)
      if (right < -40 || left > 552) continue

      ctx.save()
      ctx.globalAlpha = 0.9
      roundedRect(left, 178, Math.max(18, right - left), 28, 14)
      ctx.fillStyle = '#f5c542'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
      ctx.lineWidth = 2
      ctx.stroke()

      for (let tick = left + 16; tick < right - 8; tick += 32) {
        ctx.beginPath()
        ctx.moveTo(tick, 184)
        ctx.lineTo(tick, 200)
        ctx.strokeStyle = 'rgba(120, 80, 0, 0.4)'
        ctx.lineWidth = 2
        ctx.stroke()
      }
      ctx.restore()
      continue
    }

    if (object.isSpinner) {
      if (x > 60 && x < 460) {
        ctx.save()
        ctx.globalAlpha = 0.85
        const rotation = mapTime / 240
        ctx.translate(256, 192)
        ctx.strokeStyle = '#ffd166'
        ctx.lineWidth = 8
        for (let i = 0; i < 3; i++) {
          ctx.beginPath()
          ctx.arc(0, 0, 64, rotation + i * 2, rotation + i * 2 + 1.1)
          ctx.stroke()
        }
        ctx.restore()
      }
      continue
    }

    if (x < -50 || x > 552) continue

    ctx.save()
    ctx.globalAlpha = clamp(0, 1, (mapTime - (object.time - preempt)) / Math.min(220, preempt))
    ctx.fillStyle = taikoColor(object)
    ctx.beginPath()
    ctx.arc(x, 192, noteRadius, 0, Math.PI * 2)
    ctx.fill()
    ctx.lineWidth = 3
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(x - noteRadius * 0.22, 192 - noteRadius * 0.24, noteRadius * 0.24, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.5)'
    ctx.fill()
    ctx.restore()

    if (closeToHit) hitBursts.push(Math.max(hitX, x))
  }

  ctx.restore()

  for (const burstX of hitBursts) drawHitBurst(burstX)

  ctx.restore()
}

// osu! 的 LegacyRandom（stable 的 FastRandom），用于 catch droplet 的固定随机
class LegacyRandom {
  constructor(seed) {
    this.X = seed >>> 0
    this.Y = 842502087
    this.Z = 3579807591
    this.W = 273326509
  }

  nextUInt() {
    const t = (this.X ^ (this.X << 11)) >>> 0
    this.X = this.Y
    this.Y = this.Z
    this.Z = this.W
    this.W = (this.W ^ (this.W >>> 19) ^ t ^ (t >>> 8)) >>> 0
    return this.W
  }

  next() {
    return this.nextUInt() & 0x7fffffff
  }

  nextDouble() {
    return this.next() / 2147483648
  }

  nextRange(min, max) {
    return Math.floor(min + this.nextDouble() * (max - min))
  }
}

let catchPlateX = 256
let catchMoveTarget = null
let catchMoveStartX = 256
let catchMoveStartTime = null
let catchLastFrameTime = null

const prepareCatchMap = (map) => {
  if (!map || map.mode !== 2) return

  const palpable = []
  const rng = new LegacyRandom(1337)

  for (const object of map.objects) {
    object.catchFruits = []
    object.catchTickDroplets = []
    object.catchTinyDroplets = []

    if (object.isSpinner) continue

    const pushFruit = (time, x) => {
      const item = { time, x: clamp(0, 512, x), hyper: false }
      object.catchFruits.push(item)
      palpable.push(item)
    }

    const pushDroplet = (time, x) => {
      const item = { time, x: clamp(0, 512, x), hyper: false }
      object.catchTickDroplets.push(item)
      palpable.push(item)
    }

    if (object.isSlider) {
      const path = buildSliderPath(object)
      const endX = path.points[path.points.length - 1]?.x ?? object.x
      const duration = Math.max(1, object.duration)

      // JuiceStream 的头、折返点、尾巴都是 Fruit
      pushFruit(object.time, object.x)
      for (let slide = 0; slide < object.slides; slide++) {
        pushFruit(object.time + duration * (slide + 1), slide % 2 === 0 ? endX : object.x)
      }

      // Tick 生成 Droplet（可参与 hyper）
      for (const tickTime of getSliderTickTimes(object)) {
        const position = getSliderBallPosition(object, tickTime)
        pushDroplet(tickTime, position.x)
      }

      // 视觉用 TinyDroplet：位置带 LegacyRandom(1337) 的偏移
      const samples = clamp(3, 12, Math.ceil((duration * object.slides) / 120))
      for (let i = 1; i <= samples; i++) {
        const time = object.time + ((duration * object.slides) * i) / (samples + 1)
        const position = getSliderBallPosition(object, time)
        const offset = clamp(-position.x, 512 - position.x, rng.nextRange(-20, 20))
        rng.next() // osu!stable consumed a random droplet rotation
        object.catchTinyDroplets.push({
          time,
          x: clamp(0, 512, position.x + offset),
        })
      }
    } else {
      pushFruit(object.time, object.x)
    }
  }

  palpable.sort((a, b) => a.time - b.time)

  // 官方 hyperfruit 判定：以 Fruit / Droplet 为 palpable 对象
  const circleSize = Number(map.difficulty.CircleSize) || 5
  const catcherScale = Math.max(0.3, 1 - (0.7 * (circleSize - 5)) / 5)
  const halfCatcherWidth = (106.75 * catcherScale) / 2

  let lastDirection = 0
  let lastExcess = halfCatcherWidth

  for (let i = 0; i < palpable.length - 1; i++) {
    const current = palpable[i]
    const next = palpable[i + 1]
    const direction = next.x > current.x ? 1 : -1
    const timeToNext = (next.time - current.time) - 1000 / 60 / 4
    const distanceToNext = Math.abs(next.x - current.x)
        - (lastDirection === direction ? lastExcess : halfCatcherWidth)
    const distanceToHyper = timeToNext - distanceToNext

    if (distanceToHyper < 0) {
      current.hyper = true
      lastExcess = halfCatcherWidth
    } else {
      lastExcess = clamp(0, halfCatcherWidth, distanceToHyper)
    }
    lastDirection = direction
  }

  map.catchPalpable = palpable
}

const drawCatch = (map, mapTime) => {
  const preempt = Math.max(700, map.preempt)
  const catcherY = 330
  // osu!catch 的水果半径与 osu! 的圈半径一致，由 CS 决定（CS 越大水果越小）
  const fruitRadius = map.radius || 32
  const dropletRadius = fruitRadius * 0.25
  const tinyDropletRadius = fruitRadius * 0.125
  // 水果出现时要从画布外侧进入。游玩区上方还有一圈留白（playfield 坐标系），
  // 起点要高于画布真正的上边缘，而不是只高于游玩区上边缘。
  const topMargin = playfield.scaleY > 0 ? Math.max(0, playfield.y / playfield.scaleY) : 0
  const fallStartY = -(topMargin + fruitRadius + 12)
  const fallDistance = catcherY - fallStartY

  ctx.save()

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)'
  ctx.lineWidth = 1
  for (let x = 64; x < 512; x += 64) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, catcherY)
    ctx.stroke()
  }

  // 下一个可接对象：官方 palpable 列表里的 Fruit/Droplet
  let target = null
  for (const item of map.catchPalpable || []) {
    if (item.time < mapTime - 40) continue
    target = item
    break
  }


  const fallY = (timelineTime) => {
    const progress = clamp(0, 1, (mapTime - (timelineTime - preempt)) / preempt)
    return fallStartY + progress * fallDistance
  }

  const drawFruit = (x, y, color, radius, alpha = 0.95, hyper = false) => {
    ctx.save()
    ctx.globalAlpha = alpha
    if (hyper) {
      ctx.shadowColor = '#ff3b3b'
      ctx.shadowBlur = 12
    }
    ctx.fillStyle = hyper ? '#ff3b3b' : color
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
    ctx.lineWidth = 2
    ctx.stroke()

    if (hyper) {
      ctx.strokeStyle = 'rgba(255, 59, 59, 0.85)'
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.arc(x, y, radius + 3.5, 0, Math.PI * 2)
      ctx.stroke()
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)'
    ctx.beginPath()
    ctx.arc(x - radius * 0.3, y - radius * 0.3, radius * 0.3, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  for (const object of map.objects) {
    if (object.time - preempt > mapTime) break
    if (object.endTime + 220 < mapTime) continue

    const color = COMBO_COLORS[object.comboIndex % COMBO_COLORS.length]

    if (object.isSpinner) {
      if (mapTime >= object.time - preempt && mapTime <= object.endTime) {
        const y = fallY(object.time)
        ctx.save()
        ctx.globalAlpha = 0.8
        ctx.fillStyle = '#ffe066'
        ctx.beginPath()
        ctx.ellipse(256, y, 34, 15, -0.4, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      continue
    }

    // JuiceStream 的 Fruit：头 / 折返 / 尾
    for (const fruit of object.catchFruits || []) {
      const hitDelta = mapTime - fruit.time
      if (hitDelta > 110) continue
      const alpha = hitDelta <= 0 ? 0.95 : 0.95 * (1 - hitDelta / 110)
      if (alpha <= 0) continue
      drawFruit(
          fruit.x,
          fallY(fruit.time),
          color,
          fruitRadius,
          alpha,
          !!fruit.hyper,
      )
    }

    // Tick Droplet（参与 hyper）
    for (const droplet of object.catchTickDroplets || []) {
      const progress = (mapTime - (droplet.time - preempt)) / preempt
      if (progress < 0 || progress > 1) continue
      drawFruit(
          droplet.x,
          fallStartY + progress * fallDistance,
          droplet.hyper ? '#ff3b3b' : color,
          dropletRadius,
          0.8,
          !!droplet.hyper,
      )
    }

    // TinyDroplet：视觉用，位置有 1337 随机偏移
    for (const droplet of object.catchTinyDroplets || []) {
      const progress = (mapTime - (droplet.time - preempt)) / preempt
      if (progress < 0 || progress > 1) continue
      drawFruit(droplet.x, fallStartY + progress * fallDistance, color, tinyDropletRadius, 0.45)
    }
  }

  // 在“目标水果的到达时间”精确落到目标 x，而不是被速度上限限制住导致漏果。
  // 中途用 smoothstep 插值，视觉上仍然是平滑移动。
  const jumped = catchLastFrameTime == null
      || mapTime < catchLastFrameTime
      || mapTime - catchLastFrameTime > 250

  if (target) {
    if (jumped) {
      catchPlateX = target.x
      catchMoveTarget = target
      catchMoveStartX = catchPlateX
      catchMoveStartTime = mapTime
    } else if (catchMoveTarget !== target) {
      catchMoveTarget = target
      catchMoveStartX = catchPlateX
      catchMoveStartTime = mapTime
    }

    const span = target.time - catchMoveStartTime
    const progress = span > 0 ? clamp(0, 1, (mapTime - catchMoveStartTime) / span) : 1
    const eased = progress * progress * (3 - 2 * progress)
    catchPlateX = catchMoveStartX + (target.x - catchMoveStartX) * eased
  }

  catchLastFrameTime = mapTime

  const catcherX = clamp(48, 464, catchPlateX)
  ctx.save()
  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
  roundedRect(catcherX - 48, catcherY, 96, 16, 8)
  ctx.fill()
  ctx.fillStyle = 'rgba(255, 102, 170, 0.9)'
  roundedRect(catcherX - 34, catcherY + 4, 68, 6, 3)
  ctx.fill()
  ctx.restore()

  ctx.restore()
}

const drawMania = (map, mapTime) => {
  const columns = clamp(1, 10, Math.round(map.difficulty.CircleSize || 4))
  const stageWidth = 512 * 0.74
  const stageLeft = (512 - stageWidth) / 2
  const laneWidth = stageWidth / columns
  const receptorY = 324
  const noteHeight = 15
  // 固定下落速度：物件从画面顶端出现到判定线正好 410ms（对应 osu!mania 的 28 速）
  const preempt = MANIA_PREEMPT_MS
  // 出现时 note 的上边缘刚好贴在游玩区顶端
  const fallDistance = receptorY - noteHeight / 2
  const laneColors = columns === 8
      ? getManiaLaneColors(8, sevenPlusOne.value)
      : (maniaSkinColours.length >= columns
          ? maniaSkinColours.slice(0, columns)
          : getManiaLaneColors(columns, map.specialStyle))

  ctx.save()

  for (let column = 0; column < columns; column++) {
    const x = stageLeft + column * laneWidth
    const laneColor = laneColors[column % laneColors.length]

    // 轨道底色：用 skin.ini [Mania] 的 ColourN（没有则用内置调色板）
    ctx.fillStyle = colorWithAlpha(laneColor, column % 2 === 0 ? 0.16 : 0.1)
    ctx.fillRect(x, 0, laneWidth, 384)

    ctx.strokeStyle = colorWithAlpha(laneColor, 0.34)
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, 352)
    ctx.stroke()
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(stageLeft, receptorY)
  ctx.lineTo(stageLeft + stageWidth, receptorY)
  ctx.stroke()

  for (let column = 0; column < columns; column++) {
    const x = stageLeft + column * laneWidth
    const laneColor = laneColors[column % laneColors.length]
    ctx.fillStyle = colorWithAlpha(laneColor, 0.28)
    roundedRect(x + 3, receptorY, laneWidth - 6, 12, 6)
    ctx.fill()
  }

  for (const object of map.objects) {
    if (object.time - preempt > mapTime) break
    if (object.endTime + 220 < mapTime) continue

    // wiki：mania 的物件 x 是 0~512 的轨道坐标，轨道 = floor(x * 键数 / 512)
    const column = clamp(0, columns - 1, Math.floor((object.x / 512) * columns))
    const x = stageLeft + column * laneWidth + laneWidth / 2
    const width = Math.max(8, laneWidth * 0.68)
    const color = laneColors[column % laneColors.length]

    // 负值在判定线上方：音符从上往下落
    const y = receptorY + ((mapTime - object.time) / preempt) * fallDistance
    if (y < -80) continue

    // mania 长条（LN）与标准模式的 slider 一样有 endTime，需要画成一条长条
    const isLongNote = !!(object.isHold || object.isSlider)

    let noteAlpha = 1
    if (!isLongNote && mapTime > object.time) {
      const passed = clamp(0, 1, (mapTime - object.time) / 90)
      noteAlpha = 1 - passed
      if (noteAlpha <= 0) continue
    }

    // 长条已被按到判定线后，按下松开前的尾巴也要正常渐出
    if (isLongNote && mapTime > object.endTime) {
      const passed = clamp(0, 1, (mapTime - object.endTime) / 220)
      noteAlpha = 1 - passed
      if (noteAlpha <= 0) continue
    }

    ctx.save()
    // 判定线以下的物件部分不绘制：命中后物件在判定线处被吃掉，
    // 普通 note 与 LN 都不会出现在判定线下侧
    ctx.beginPath()
    ctx.rect(stageLeft, 0, stageWidth, receptorY)
    ctx.clip()
    ctx.globalAlpha = 0.96 * noteAlpha
    ctx.fillStyle = color
    ctx.shadowColor = color
    ctx.shadowBlur = 8

    if (isLongNote) {
      const endY = receptorY + ((mapTime - object.endTime) / preempt) * fallDistance
      // 头部到达判定线后固定在判定线上，条身只保留判定线上方的部分，
      // 于是按住期间 LN 会随着尾巴下落而缩短，而不是伸到判定线下方。
      const headY = Math.min(y, receptorY)
      const tailY = Math.min(endY, receptorY)
      const top = Math.min(headY, tailY)
      const height = Math.abs(headY - tailY)

      // 长条主体半透明，头尾各画一块实心 note，方便和普通 note 区分
      if (height > 0.5) {
        ctx.globalAlpha = 0.5 * noteAlpha
        roundedRect(x - width / 2, top, width, height, Math.min(8, width / 2))
        ctx.fill()

        ctx.fillStyle = 'rgba(255, 255, 255, 0.45)'
        roundedRect(x - width / 2 + 3, top + 3, width - 6, 4, 2)
        ctx.fill()
      }

      ctx.shadowBlur = 0
      ctx.globalAlpha = 0.96 * noteAlpha
      ctx.fillStyle = color
      for (const capY of [headY, tailY]) {
        roundedRect(x - width / 2, capY - noteHeight / 2, width, noteHeight, Math.min(8, width / 2))
        ctx.fill()
      }
    } else {
      roundedRect(x - width / 2, y - noteHeight / 2, width, noteHeight, Math.min(8, width / 2))
      ctx.fill()
      ctx.shadowBlur = 0
      ctx.fillStyle = 'rgba(255, 255, 255, 0.6)'
      roundedRect(x - width / 2 + 3, y - noteHeight / 2 + 3, width - 6, 3, 1.5)
      ctx.fill()
    }

    ctx.restore()

    if (Math.abs(object.time - mapTime) < 60) {
      ctx.save()
      ctx.globalAlpha = 0.5
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      roundedRect(x - width / 2, receptorY - 4, width, 18, 6)
      ctx.stroke()
      ctx.restore()
    }
  }

  ctx.restore()
}

/* ------------------------------------------------------------------ */
/* 主循环与生命周期                                                    */
/* ------------------------------------------------------------------ */

const startRenderLoop = () => {
  if (requestFrame) cancelAnimationFrame(requestFrame)
  requestFrame = requestAnimationFrame(renderLoop)
}

const stopRenderLoop = () => {
  if (requestFrame) cancelAnimationFrame(requestFrame)
  requestFrame = 0
}

const renderLoop = () => {
  if (!previewState.open || !mapData.value) {
    requestFrame = 0
    return
  }

  requestFrame = requestAnimationFrame(renderLoop)

  const audio = audioRef.value
  let mapTime = fullMode.value ? 0 : previewStart.value

  if (fullMode.value && fullBuffer) {
    // 完整歌曲：时间来自同一个 AudioContext 时钟
    const seconds = getFullBufferPosition()
    mapTime = seconds * 1000 - fullFormatOffsetMs()
    if (seconds !== audioTime.value) audioTime.value = seconds
  } else if (audio && Number.isFinite(audio.currentTime)) {
    // b.ppy.sh 的试听音频本身就是从谱面 previewTime 开始的 10 秒片段，
    // 所以音频从 0 播放，画面时间 = previewTime + audio.currentTime。
    // previewTime 缺失时 previewStart 已在 osuDirect.js 里取歌曲时长的 40%。
    mapTime = getCurrentMapTime()
    if (audio.currentTime !== audioTime.value) {
      audioTime.value = audio.currentTime
    }
  }

  triggerHitsounds(mapData.value.map, mapTime)
  drawFrame(mapTime + (fullMode.value && fullBuffer ? FULL_MAP_RENDER_LEAD_MS : 0))
}

const onDocumentPointerDown = (event) => {
  if (!previewState.open) return
  if (panelRef.value?.contains(event.target)) return
  if (isPreviewAnchorTarget(event.target)) return
  // markdown 标题右侧的 # 锚点链接只是页内跳转，不应该关闭预览面板
  if (event.target instanceof Element && event.target.closest('a[href^="#"]')) return
  closeBeatmapPreview()
}

const onKeyDown = (event) => {
  if (event.key === 'Escape' && previewState.open) {
    closeBeatmapPreview()
  }
}

const onWindowResize = () => {
  if (previewState.open) {
    // 窗口尺寸变化可能跨过 359px 断点，需要让弹框重新按视口计算宽度
    positionPanel()
  }
  requestAnimationFrame(resizeCanvas)
}

const close = () => closeBeatmapPreview()

onMounted(() => {
  loadSkinConfig()
  loadInlineSkinImages()
  window.addEventListener('scroll', schedulePanelSync, { passive: true })
  window.addEventListener('resize', onWindowResize)
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onKeyDown)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', schedulePanelSync)
  window.removeEventListener('resize', onWindowResize)
  if (panelSyncFrame) cancelAnimationFrame(panelSyncFrame)
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onKeyDown)
  stopRenderLoop()
  clearFullBuffer()
  if (audioRef.value) audioRef.value.pause()
  fullRequestId++
  fullAbortController?.abort()
  fullAbortController = null
  for (const entry of fullAudioCache.values()) {
    if (entry.url) URL.revokeObjectURL(entry.url)
    if (entry.backgroundUrl) URL.revokeObjectURL(entry.backgroundUrl)
  }
  fullAudioCache.clear()
})
</script>

<template>
  <ClientOnly>
    <Teleport to="body">
      <Transition name="bp-pop">
        <section
            v-if="previewState.open"
            ref="panelRef"
            class="bp-panel"
            :class="{ 'is-below': isBelow }"
            :style="panelStyle"
            role="dialog"
            aria-modal="false"
            aria-label="谱面预览"
            tabindex="-1"
            @pointerdown.stop="ensureAudioContext"
            @click.stop
        >
          <audio
              ref="audioRef"
              :src="audioSrc || undefined"
              preload="auto"
              playsinline
              @loadedmetadata="onAudioLoadedMetadata"
              @play="onAudioPlay"
              @pause="onAudioPause"
              @ended="onAudioEnded"
              @error="onAudioError"
              @timeupdate="onAudioTimeUpdate"
          ></audio>

          <header class="bp-head">
            <div class="bp-head-text">
              <div class="bp-title" :title="displayTitle">{{ displayTitle }}</div>
              <div class="bp-sub" :title="displaySub">{{ displaySub }}</div>
            </div>
            <button class="bp-close" type="button" aria-label="关闭预览" @click="close">×</button>
          </header>

          <div class="bp-stage">
            <canvas ref="canvasRef" class="bp-canvas" @click="togglePlayback"></canvas>

            <div v-if="fullLoading" class="bp-overlay bp-overlay--full">
              <span class="bp-spinner" aria-hidden="true"></span>
              <span>{{ fullPhaseText }}</span>
              <button class="bp-link-btn" type="button" @click.stop="exitFullMode">取消</button>
            </div>

            <div v-else-if="fullError" class="bp-overlay bp-overlay--error bp-overlay--full">
              <strong>完整谱面加载失败</strong>
              <span>{{ fullError }}</span>
              <div class="bp-full-actions">
                <button class="bp-link-btn" type="button" @click.stop="retryFullMode">重试</button>
                <button class="bp-link-btn" type="button" @click.stop="exitFullMode">返回试听</button>
              </div>
            </div>

            <div v-else-if="loading" class="bp-overlay">
              <span class="bp-spinner" aria-hidden="true"></span>
              <span>正在加载谱面…</span>
            </div>

            <div v-else-if="errorMessage" class="bp-overlay bp-overlay--error">
              <strong>预览加载失败</strong>
              <span>{{ errorMessage }}</span>
              <a
                  :href="previewState.targetUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  @click.stop
              >打开谱面页面</a>
            </div>

            <div
                v-else-if="showEndedOverlay"
                class="bp-overlay bp-overlay--play bp-overlay--ended"
                @click.self="replayPreview"
            >
              <div class="bp-ended-actions">
                <button class="bp-overlay-action" type="button" @click.stop="replayPreview">
                  <span class="bp-big-play bp-big-play--replay" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="currentColor">
                      <path d="M17.65 6.35A7.958 7.958 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/>
                    </svg>
                  </span>
                  <span>重新播放</span>
                </button>

                <button class="bp-overlay-action" type="button" @click.stop="toggleFullMode">
                  <span class="bp-big-play bp-big-play--icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                         stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path :d="fullMode ? 'M4 7L9 12L4 17' : 'M9 7L4 12L9 17'"/>
                      <path :d="fullMode ? 'M20 7L15 12L20 17' : 'M15 7L20 12L15 17'"/>
                    </svg>
                  </span>
                  <span>{{ fullButtonTitle }}</span>
                </button>
              </div>
            </div>

            <div
                v-else-if="showPausedOverlay"
                class="bp-overlay bp-overlay--play"
                @click="togglePlayback"
            >
              <span class="bp-big-play" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z"/>
                </svg>
              </span>
              <span>{{ playOverlayText }}</span>
            </div>

            <span v-if="mapData && !loading" class="bp-mode">{{ modeLabel }}</span>
            <span v-if="mapData && isFallbackStart && !fullMode" class="bp-start-tag">歌曲 40% 处</span>
            <span v-if="mapData && fullMode && !fullLoading && !fullError" class="bp-start-tag bp-start-tag--full">
              完整谱面{{ fullMirror ? ` · ${fullMirror}` : '' }}
            </span>
          </div>

          <div class="bp-controls">
            <button
                class="bp-control-btn"
                type="button"
                :aria-label="isPlaying ? (fullMode ? '暂停完整谱面' : '暂停试听') : (fullMode ? '播放完整谱面' : '播放试听')"
                :disabled="loading || !!errorMessage || !mapData || fullLoading || !!fullError"
                @click="togglePlayback"
            >
              <svg v-if="isPlaying" viewBox="0 0 24 24" fill="currentColor">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
              </svg>
              <svg v-else viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z"/>
              </svg>
            </button>

            <button
                v-if="showSevenPlusOneToggle"
                class="bp-mania-toggle"
                :class="{ 'is-on': sevenPlusOne }"
                type="button"
                :aria-pressed="sevenPlusOne"
                :title="sevenPlusOne ? '当前为 7+1K 配色，点击切换普通 8K' : '当前为普通 8K 配色，点击切换 7+1K'"
                @click="sevenPlusOne = !sevenPlusOne"
            >7+1</button>

            <div
                class="bp-progress"
                role="slider"
                :aria-label="progressLabel"
                :aria-valuenow="Math.round(progress)"
                aria-valuemin="0"
                aria-valuemax="100"
                @click="seekAudio"
            >
              <span class="bp-progress-fill" :style="{ width: `${progress}%` }"></span>
              <span
                  v-if="previewMarkerPercent !== null"
                  class="bp-preview-marker"
                  :style="{ left: `${previewMarkerPercent}%` }"
                  aria-hidden="true"
              ></span>
            </div>

            <span
                v-if="previewMarkerPercent !== null"
                class="bp-preview-time"
                :title="`预览点 ${formatTime(previewStart / 1000)}`"
                :aria-label="`预览点 ${formatTime(previewStart / 1000)}`"
            >[{{ formatTime(previewStart / 1000) }}]</span>

            <span class="bp-time">{{ formatTime(audioTime) }} / {{ formatTime(audioDuration) }}</span>
          </div>

          <footer class="bp-foot">
            <span class="bp-live" :class="{ 'is-on': isPlaying }"></span>
            <span v-if="fullMode" class="bp-foot-status bp-foot-status--full">完整播放</span>
            <template v-else>
              <span class="bp-foot-status">{{ footStatusText }}</span>
              <span class="bp-foot-sep"></span>
              <span v-if="mapData" class="bp-foot-start">
                从 {{ formatTime(previewStart / 1000) }}{{ isFallbackStart ? '（40%）' : '' }}
              </span>
              <span v-else class="bp-foot-start">10 秒</span>
            </template>
            <button
                v-if="previewState.rate !== 1"
                class="bp-rate"
                :class="{ 'is-off': rateDisabled }"
                type="button"
                :aria-pressed="!rateDisabled"
                :title="rateDisabled
                  ? `恢复 ×${previewState.rate} 倍速`
                  : `临时关闭 ×${previewState.rate} 倍速（以原速播放）`"
                @click.stop="toggleRate"
            >×{{ rateDisabled ? 1 : previewState.rate }}</button>

            <div class="bp-difficulty-nav">
              <button
                  class="bp-difficulty-btn"
                  type="button"
                  :disabled="!canPreviousDifficulty"
                  :title="canPreviousDifficulty
                    ? `上一个难度：${difficultyList[difficultyIndex - 1]?.name || ''}`
                    : (difficultyList.length ? '已经是第一个难度' : '没有可切换的难度')"
                  aria-label="上一个难度"
                  @click="switchDifficulty(-1)"
              >&lt;</button>
              <button
                  class="bp-difficulty-btn"
                  type="button"
                  :disabled="!canNextDifficulty"
                  :title="canNextDifficulty
                    ? `下一个难度：${difficultyList[difficultyIndex + 1]?.name || ''}`
                    : (difficultyList.length ? '已经是最后一个难度' : '没有可切换的难度')"
                  aria-label="下一个难度"
                  @click="switchDifficulty(1)"
              >&gt;</button>
            </div>

            <div
                class="bp-volume-inline bp-volume-inline--music"
                :class="{ 'is-muted': volumePercent <= 0 }"
            >
              <button
                  class="bp-volume-toggle"
                  type="button"
                  :aria-label="volumePercent > 0 ? '静音音乐' : '恢复音乐音量'"
                  :title="volumePercent > 0 ? '静音音乐' : '恢复音乐音量'"
                  @click="toggleMusicVolume"
              >♪</button>
              <input
                  v-model.number="volumePercent"
                  class="bp-volume-range bp-volume-range--compact"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :style="{ '--bp-volume': `${volumePercent}%` }"
                  :aria-label="`音乐音量 ${volumePercent}%`"
                  :title="`音乐音量 ${volumePercent}%（不影响打击音效）`"
              >
              <span class="bp-volume-value">{{ volumePercent }}%</span>
            </div>

            <div
                class="bp-volume-inline"
                :class="{ 'is-muted': hitsoundVolumePercent <= 0 }"
            >
              <button
                  class="bp-volume-toggle bp-sound-btn"
                  type="button"
                  :aria-label="hitsoundVolumePercent > 0 ? '静音打击音效' : '恢复打击音效音量'"
                  :aria-pressed="hitsoundVolumePercent <= 0"
                  :title="hitsoundVolumePercent > 0 ? '静音打击音效' : '恢复打击音效音量'"
                  @click="toggleHitsoundVolume"
              >
                <svg v-if="hitsoundVolumePercent > 0" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4.03v8.06A4.5 4.5 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06a9 9 0 0 0 0-17.54z"/>
                </svg>
                <svg v-else viewBox="0 0 24 24" fill="none">
                  <!-- 静音：喇叭 + 斜杠 -->
                  <path d="M3 9v6h4l5 4V5L7 9H3z" fill="currentColor"/>
                  <path d="M4 4l16 16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
                </svg>
              </button>
              <input
                  v-model.number="hitsoundVolumePercent"
                  class="bp-volume-range bp-volume-range--compact"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :style="{ '--bp-volume': `${hitsoundVolumePercent}%` }"
                  :aria-label="`音效音量 ${hitsoundVolumePercent}%`"
                  :title="`打击音效音量 ${hitsoundVolumePercent}%（不影响音乐）`"
              >
              <span class="bp-volume-value">{{ hitsoundVolumePercent }}%</span>
            </div>

            <!-- 在当前面板里切换完整谱面 / 预览模式 -->
            <button
                class="bp-mode-switch-btn"
                :class="{ 'is-active': fullMode }"
                type="button"
                :disabled="!mapData || loading || !!errorMessage"
                :aria-pressed="fullMode"
                :aria-label="fullButtonTitle"
                :title="fullButtonTitle"
                @click="toggleFullMode"
            >
              <span v-if="fullLoading" class="bp-spinner bp-spinner--tiny" aria-hidden="true"></span>
              <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor"
                   stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path :d="fullMode ? 'M4 7L9 12L4 17' : 'M9 7L4 12L9 17'"/>
                <path :d="fullMode ? 'M20 7L15 12L20 17' : 'M15 7L20 12L15 17'"/>
              </svg>
            </button>
          </footer>
        </section>
      </Transition>
    </Teleport>
  </ClientOnly>
</template>

<style scoped>
.bp-panel {
  position: fixed;
  z-index: 15;
  box-sizing: border-box;
  padding: 10px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: linear-gradient(180deg, rgba(31, 33, 44, 0.98), rgba(17, 18, 25, 0.99));
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5), 0 4px 16px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(14px);
  color: #f5f5f7;
  font-family: "Torus SemiBold", "Alibaba PuHuiTi Regular", "PingFang SC", sans-serif;
  outline: none;
  user-select: none;
}

.bp-panel::after {
  content: '';
  position: absolute;
  bottom: -7px;
  left: var(--bp-arrow-left, 50%);
  width: 14px;
  height: 14px;
  margin-left: -7px;
  background: #111219;
  border-right: 1px solid rgba(255, 255, 255, 0.14);
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
  transform: rotate(45deg);
  pointer-events: none;
}

.bp-panel.is-below::after {
  top: -7px;
  bottom: auto;
  transform: rotate(225deg);
}

.bp-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 1px 2px 8px;
}

.bp-head-text {
  min-width: 0;
  flex: 1;
}

.bp-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: "Torus Bold", "Torus SemiBold", "Alibaba PuHuiTi Regular", sans-serif;
  font-size: 15px;
  line-height: 1.25;
  color: #ffffff;
}

.bp-sub {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  line-height: 1.3;
  color: #a9abbb;
}

.bp-close {
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.07);
  color: #c9cbd6;
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, transform 0.15s ease;
}

.bp-close:hover {
  background: rgba(255, 255, 255, 0.16);
  color: #ffffff;
  transform: scale(1.05);
}

.bp-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 11px;
  overflow: hidden;
  background: #0c0d13;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07);
}

.bp-canvas {
  display: block;
  width: 100%;
  height: 100%;
  cursor: pointer;
}

.bp-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  box-sizing: border-box;
  background: rgba(9, 10, 15, 0.62);
  backdrop-filter: blur(2px);
  text-align: center;
  font-size: 12px;
  color: #d8dae4;
}

.bp-overlay--error {
  gap: 6px;
  color: #ffb4b4;
}

.bp-overlay--error strong {
  font-size: 13px;
  color: #ffffff;
}

.bp-overlay--error span {
  max-width: 92%;
  line-height: 1.45;
}

.bp-overlay--error a {
  margin-top: 2px;
  color: #8fd0ff;
  text-decoration: none;
  border-bottom: 1px dashed rgba(143, 208, 255, 0.5);
}

.bp-overlay--play {
  gap: 10px;
  cursor: pointer;
  background: rgba(9, 10, 15, 0.3);
  transition: background 0.2s ease;
}

.bp-overlay--play:hover {
  background: rgba(9, 10, 15, 0.44);
}

.bp-overlay--ended {
  cursor: pointer;
}

.bp-ended-actions {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 26px;
}

.bp-overlay-action {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #d8dae4;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.3;
  white-space: nowrap;
  cursor: pointer;
}

.bp-overlay-action:hover .bp-big-play {
  background: rgba(255, 255, 255, 0.24);
  border-color: rgba(255, 255, 255, 0.5);
}

.bp-overlay-action:active .bp-big-play {
  transform: scale(0.97);
}

.bp-big-play {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.35);
  color: #ffffff;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}

.bp-big-play svg {
  width: 26px;
  height: 26px;
  margin-left: 3px;
}

.bp-big-play--replay svg,
.bp-big-play--icon svg {
  margin-left: 0;
}

.bp-spinner {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.2);
  border-top-color: #ff66aa;
  animation: bp-spin 0.8s linear infinite;
}

.bp-spinner--tiny {
  width: 12px;
  height: 12px;
  border-width: 1.5px;
}

.bp-overlay--full {
  gap: 10px;
  background: rgba(9, 10, 15, 0.82);
}

.bp-full-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bp-link-btn {
  padding: 4px 10px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
  font-family: inherit;
  font-size: 11px;
  line-height: 1.2;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.bp-link-btn:hover {
  background: rgba(255, 102, 170, 0.2);
  border-color: rgba(255, 102, 170, 0.55);
}

.bp-mode {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.15);
  color: #d7d9e5;
  font-size: 10px;
  letter-spacing: 0.03em;
  pointer-events: none;
}

.bp-start-tag {
  position: absolute;
  top: 8px;
  right: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(255, 102, 170, 0.18);
  border: 1px solid rgba(255, 102, 170, 0.42);
  color: #ffb3d3;
  font-size: 10px;
  pointer-events: none;
}

.bp-start-tag--full {
  background: rgba(102, 204, 255, 0.14);
  border-color: rgba(102, 204, 255, 0.42);
  color: #b7e4ff;
}

.bp-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 2px 2px;
}

.bp-control-btn {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}

.bp-control-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.22);
  transform: scale(1.05);
}

.bp-control-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.bp-control-btn svg {
  width: 16px;
  height: 16px;
}

.bp-progress {
  position: relative;
  flex: 1;
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  overflow: visible;
  cursor: pointer;
}

/* 完整谱面时间轴上的 10 秒试听起点 */
.bp-preview-marker {
  position: absolute;
  top: 50%;
  width: 2px;
  height: 14px;
  margin-left: -1px;
  border-radius: 1px;
  background: #ffcc22;
  box-shadow: 0 0 6px rgba(255, 204, 34, 0.75);
  transform: translateY(-50%);
  pointer-events: none;
}

.bp-preview-time {
  flex: none;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: #ffcc22;
  white-space: nowrap;
  cursor: default;
}

.bp-progress::after {
  content: '';
  position: absolute;
  inset: -5px 0;
}

.bp-progress-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #ff66aa, #ff9fcf);
  transition: width 0.08s linear;
}

.bp-time {
  flex: none;
  min-width: 74px;
  text-align: right;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: #a9abbb;
}

.bp-mania-toggle {
  flex: none;
  height: 22px;
  padding: 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.06);
  color: #c9cbd6;
  font-family: inherit;
  font-size: 9.5px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.bp-mania-toggle:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

.bp-mania-toggle.is-on {
  background: rgba(255, 224, 102, 0.2);
  border-color: rgba(255, 224, 102, 0.55);
  color: #ffe066;
}

.bp-volume-inline {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: none;
}

.bp-volume-inline--music {
  margin-left: 0;
}

/* 难度切换：放在音量控件左侧，按钮置灰表示已经到头 */
.bp-difficulty-nav {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
  margin-left: auto;
}

.bp-difficulty-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.05);
  color: #c9cbd6;
  font-family: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, transform 0.15s ease;
}

.bp-difficulty-btn:hover:not(:disabled) {
  color: #ff66aa;
  background: rgba(255, 255, 255, 0.12);
}

.bp-difficulty-btn:active:not(:disabled) {
  transform: scale(0.92);
}

.bp-difficulty-btn:disabled {
  background: transparent;
  color: rgba(255, 255, 255, 0.22);
  cursor: default;
}

.bp-volume-toggle {
  flex: none;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #c9cbd6;
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: color 0.15s ease, transform 0.15s ease;
}

.bp-volume-toggle:hover {
  color: #ff66aa;
  transform: scale(1.08);
}

.bp-volume-toggle:active {
  transform: scale(0.94);
}

.bp-sound-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  background: transparent;
}

.bp-sound-btn:hover {
  background: transparent;
}

.bp-sound-btn svg {
  width: 13px;
  height: 13px;
}

.bp-mode-switch-btn {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-left: 1px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.06);
  color: #c9cbd6;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, transform 0.15s ease;
}

.bp-mode-switch-btn:hover:not(:disabled) {
  color: #ff66aa;
  background: rgba(255, 255, 255, 0.12);
}

.bp-mode-switch-btn:active:not(:disabled) {
  transform: scale(0.94);
}

.bp-mode-switch-btn.is-active {
  color: #ff66aa;
  background: rgba(255, 102, 170, 0.16);
}

.bp-mode-switch-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.bp-mode-switch-btn svg {
  width: 13px;
  height: 13px;
}

/* 静音状态：按钮、数值和滑条统一变灰，喇叭图标显示斜杠 */
.bp-volume-inline.is-muted .bp-volume-toggle {
  color: rgba(255, 255, 255, 0.32);
}

.bp-volume-inline.is-muted .bp-volume-toggle:hover {
  color: rgba(255, 255, 255, 0.55);
}

.bp-volume-inline.is-muted .bp-volume-value {
  color: rgba(255, 255, 255, 0.3);
}

.bp-volume-range {
  --bp-volume: 50%;
  --bp-volume-color: #ff66aa;
  flex: 1;
  height: 3px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 999px;
  background: linear-gradient(
      90deg,
      var(--bp-volume-color) 0,
      var(--bp-volume-color) var(--bp-volume),
      rgba(255, 255, 255, 0.14) var(--bp-volume),
      rgba(255, 255, 255, 0.14) 100%
  );
  outline: none;
  cursor: pointer;
}

.bp-volume-inline.is-muted .bp-volume-range {
  --bp-volume-color: rgba(255, 255, 255, 0.3);
}

.bp-volume-inline.is-muted .bp-volume-range::-webkit-slider-thumb {
  border-color: rgba(255, 255, 255, 0.35);
  background: rgba(255, 255, 255, 0.35);
  box-shadow: none;
}

.bp-volume-inline.is-muted .bp-volume-range::-moz-range-thumb {
  border-color: rgba(255, 255, 255, 0.35);
  background: rgba(255, 255, 255, 0.35);
  box-shadow: none;
}

.bp-volume-range--compact {
  flex: none;
  width: 42px;
}

.bp-volume-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid #ffffff;
  background: var(--bp-volume-color);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
}

.bp-volume-range::-moz-range-thumb {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid #ffffff;
  background: var(--bp-volume-color);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
}

.bp-volume-range:focus-visible {
  box-shadow: 0 0 0 2px rgba(255, 102, 170, 0.35);
}

.bp-volume-value {
  flex: none;
  min-width: 23px;
  text-align: right;
  font-size: 9px;
  font-variant-numeric: tabular-nums;
  color: #a9abbb;
}

.bp-foot {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 2px 0;
  font-size: 9.5px;
  color: #858898;
  white-space: nowrap;
  overflow: hidden;
}

.bp-foot-status {
  flex: none;
}

.bp-foot-status--full {
  color: #c9cbd6;
}

.bp-foot-start {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bp-live {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #5c5f70;
  transition: background 0.2s ease, box-shadow 0.2s ease;
}

.bp-live.is-on {
  background: #ff66aa;
  box-shadow: 0 0 6px rgba(255, 102, 170, 0.8);
}

.bp-foot-sep {
  flex: none;
  width: 1px;
  height: 9px;
  background: rgba(255, 255, 255, 0.14);
}

.bp-rate {
  flex: none;
  padding: 0 4px;
  border: 1px solid rgba(143, 208, 255, 0.35);
  border-radius: 4px;
  background: rgba(143, 208, 255, 0.1);
  color: #8fd0ff;
  font: inherit;
  line-height: 1.5;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
}

.bp-rate:hover {
  border-color: rgba(143, 208, 255, 0.6);
  background: rgba(143, 208, 255, 0.2);
}

.bp-rate.is-off {
  border-color: rgba(255, 255, 255, 0.16);
  background: transparent;
  color: #6d7080;
}

.bp-rate.is-off:hover {
  border-color: rgba(255, 255, 255, 0.3);
  color: #9a9dac;
}

.bp-rate:focus-visible {
  outline: 2px solid rgba(143, 208, 255, 0.5);
  outline-offset: 1px;
}

.bp-pop-enter-active,
.bp-pop-leave-active {
  transition: opacity 0.16s ease, transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.bp-pop-enter-from,
.bp-pop-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.97);
}

@keyframes bp-spin {
  to {
    transform: rotate(360deg);
  }
}

/* 面板在窄屏会被压到 280px 左右：收紧 footer，避免完整谱面按钮被裁掉 */
@media (max-width: 359px) {
  .bp-foot {
    gap: 4px;
  }

  .bp-foot-start,
  .bp-foot-status,
  .bp-foot-sep,
  .bp-preview-time {
    display: none;
  }

  .bp-volume-range--compact {
    width: 30px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bp-pop-enter-active,
  .bp-pop-leave-active {
    transition: opacity 0.12s ease;
  }

  .bp-spinner {
    animation-duration: 1.6s;
  }
}
</style>
