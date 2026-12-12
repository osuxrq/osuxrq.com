/**
 * 轻量 .osu 文件解析与滑条路径计算。
 *
 * 这里只实现「预览」真正需要的字段，不追求完整的 osu! 规则实现：
 * - General / Metadata / Difficulty / TimingPoints / HitObjects
 * - 滑条时长（含 SV）、折返、滑条路径采样
 * - 简单的 note 堆叠（stack）修正
 *
 * 数据全部使用 osu! 的 512 x 384 坐标系，渲染时由 canvas 统一缩放。
 */

export const MODE_LABELS = {
  0: 'osu!standard',
  1: 'osu!taiko',
  2: 'osu!catch',
  3: 'osu!mania',
}

export const COMBO_COLORS = [
  '#ff66aa',
  '#b3d944',
  '#88b300',
  '#66ccff',
  '#f2a03d',
  '#c77dff',
]

const TAU = Math.PI * 2

export const clamp = (min, max, value) => Math.min(max, Math.max(min, value))

const num = (value, fallback = 0) => {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const int = (value, fallback = 0) => {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** AR -> 物件提前出现的时间（毫秒） */
export const computePreempt = (ar) => {
  const value = clamp(0, 10, num(ar, 5))
  return value < 5
      ? 1200 + (600 * (5 - value)) / 5
      : 1200 - (750 * (value - 5)) / 5
}

/** AR -> 淡入时间（毫秒） */
export const computeFadeIn = (ar) => {
  const value = clamp(0, 10, num(ar, 5))
  return value < 5
      ? 800 + (400 * (5 - value)) / 5
      : 800 - (500 * (value - 5)) / 5
}

/** CS -> 圆圈半径（osu! 坐标） */
export const computeRadius = (cs) => 54.4 - 4.48 * clamp(0, 10, num(cs, 5))

const parseKeyValue = (line) => {
  const index = line.indexOf(':')
  if (index === -1) return null
  return [line.slice(0, index).trim(), line.slice(index + 1).trim()]
}

const sampleSetNumber = (value) => {
  const name = value?.toString()?.trim()?.toLowerCase()
  if (name === 'soft') return 2
  if (name === 'drum') return 3
  return 1
}

const parseHitSample = (value) => {
  const parts = (value || '').split(':')
  return {
    normalSet: int(parts[0], 0),
    additionSet: int(parts[1], 0),
    index: int(parts[2], 0),
    // 0 = 沿用 timing point 音量
    volume: clamp(0, 100, int(parts[3], 0)),
    filename: parts[4] || '',
  }
}

/** 滑条每个边缘（头 / 折返 / 尾）的 hitSound */
const parseSliderEdgeSounds = (value) => {
  if (!value) return []
  return value.split('|').map((sound) => int(sound, 0))
}

/** 滑条每个边缘的采样组，格式为 `normalSet:additionSet` */
const parseSliderEdgeSets = (value) => {
  if (!value) return []
  return value.split('|').map((entry) => {
    const [normalSet, additionSet] = entry.split(':')
    return {
      normalSet: int(normalSet, 0),
      additionSet: int(additionSet, 0),
    }
  })
}

/**
 * @param {string} text .osu 文件内容
 * @returns {object} 解析后的谱面
 */
export function parseOsuFile(text) {
  if (typeof text !== 'string' || !/^\s*osu file format/m.test(text)) {
    throw new Error('这不是有效的 .osu 文件')
  }

  const general = {}
  const metadata = {}
  const difficulty = {}
  const timing = []
  const objects = []
  let backgroundFilename = ''

  let section = ''
  const lines = text.split(/\r?\n/)

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('//')) continue

    const sectionMatch = line.match(/^\[([^\]]+)]$/)
    if (sectionMatch) {
      section = sectionMatch[1]
      continue
    }

    if (section === 'General' || section === 'Metadata' || section === 'Editor') {
      const pair = parseKeyValue(line)
      if (!pair) continue
      if (section === 'General') general[pair[0]] = pair[1]
      else if (section === 'Metadata') metadata[pair[0]] = pair[1]
      continue
    }

    if (section === 'Events' && !backgroundFilename) {
      // 背景事件：0,0,"bg.jpg",x,y（也可能是 Background,0,"bg.jpg"）
      const parts = line.split(',')
      const eventType = parts[0]?.trim()
      if (parts.length >= 3 && (eventType === '0' || eventType === 'Background')) {
        backgroundFilename = (parts[2] || '').trim().replace(/^"(.*)"$/, '$1')
      }
      continue
    }

    if (section === 'Difficulty') {
      const pair = parseKeyValue(line)
      if (pair) difficulty[pair[0]] = num(pair[1])
      continue
    }

    if (section === 'TimingPoints') {
      const parts = line.split(',')
      if (parts.length < 2) continue
      const time = num(parts[0])
      const beatLength = num(parts[1])
      // 第 7 个字段（index 6）为 1 表示非继承（红线），缺省按红线处理
      const uninherited = parts.length > 6 ? int(parts[6], 1) === 1 : true
      // 第 4 个字段（index 3）是音效组：0 默认 / 1 normal / 2 soft / 3 drum
      const sampleSet = int(parts[3], 0)
      // 第 6 个字段（index 5）是 timing 音量
      const volume = clamp(0, 100, int(parts[5], 100))
      timing.push({ time, beatLength, uninherited, sampleSet, volume })
      continue
    }

    if (section === 'HitObjects') {
      const object = parseHitObject(line)
      if (object) objects.push(object)
    }
  }

  timing.sort((a, b) => a.time - b.time)
  objects.sort((a, b) => a.time - b.time || a.type - b.type)

  const sliderMultiplier = Math.max(0.01, num(difficulty.SliderMultiplier, 1.4))
  const sliderTickRate = Math.max(0.1, num(difficulty.SliderTickRate, 1))
  const baseBeatLengthFallback = 500
  const defaultSampleSet = sampleSetNumber(general.SampleSet)

  // 计算滑条时长、组合数
  let comboIndex = -1
  let comboNumber = 0
  let previous = null

  for (let i = 0; i < objects.length; i++) {
    const object = objects[i]
    const activeTiming = findTimingAt(timing, object.time)
    const baseBeatLength = activeTiming.base?.beatLength > 0
        ? activeTiming.base.beatLength
        : baseBeatLengthFallback
    const inherited = activeTiming.inherited
    const sliderVelocity = inherited && inherited.beatLength < 0
        ? clamp(0.1, 10, -100 / inherited.beatLength)
        : 1

    if (object.isSlider) {
      object.duration = object.pixelLength > 0
          ? (object.pixelLength / (sliderMultiplier * 100 * sliderVelocity)) * baseBeatLength
          : 0
      if (!Number.isFinite(object.duration) || object.duration < 0) object.duration = 0
      object.endTime = object.time + object.duration * object.slides
    }

    const timingSet = activeTiming.active?.sampleSet || defaultSampleSet
    object.normalSampleSet = object.hitSample?.normalSet || timingSet
    object.additionSampleSet = object.hitSample?.additionSet || object.normalSampleSet

    // hitSample 的 volume 为 0 表示沿用当前 timing point 的音量，
    // 不能直接当成 0 增益静音。
    const hitSampleVolume = Number.isFinite(object.hitSample?.volume) ? object.hitSample.volume : 0
    const timingVolume = Number.isFinite(activeTiming.active?.volume) ? activeTiming.active.volume : 100
    object.sampleVolume = hitSampleVolume > 0 ? hitSampleVolume : timingVolume

    object.beatLength = baseBeatLength
    object.sliderTickRate = sliderTickRate

    const startsNewCombo = i === 0 || object.isNewCombo || previous?.isSpinner
    if (startsNewCombo) {
      const comboSkip = (object.type >> 4) & 0b111
      comboIndex += 1 + comboSkip
      comboNumber = 1
    } else {
      comboNumber += 1
    }
    object.comboIndex = Math.max(0, comboIndex)
    object.comboNumber = comboNumber
    previous = object
  }

  const mode = int(general.Mode, 0)
  const circleSize = num(difficulty.CircleSize, 5)
  const approachRate = num(difficulty.ApproachRate, num(difficulty.OverallDifficulty, 5))
  const radius = computeRadius(circleSize)
  const preempt = computePreempt(approachRate)
  const fadeIn = computeFadeIn(approachRate)
  const stackLeniency = clamp(0, 1, num(general.StackLeniency, 0.7))

  // 物件堆叠（stack）是 osu!standard 独有的机制。
  // mania 的轨道完全由物件 x 决定，套用 standard 的堆叠会把
  // 同一列的连打不断左移（x 越叠越小），最后全部挤进最左侧轨道。
  // catch / taiko 同样不使用 standard 的堆叠。
  if (mode === 0) {
    applyStacking(objects, { preempt, stackLeniency, radius })
  }

  const duration = objects.reduce(
      (max, object) => Math.max(max, object.endTime || object.time),
      0,
  )

  const rawPreviewTime = num(general.PreviewTime, -1)
  const hasPreviewTime = rawPreviewTime >= 0

  return {
    general,
    metadata,
    difficulty,
    timing,
    objects,
    mode,
    duration,
    radius,
    preempt,
    fadeIn,
    stackLeniency,
    // [Events] 里引用的谱面背景图，完整模式会从 .osz 中取这个文件
    backgroundFilename,
    previewTime: hasPreviewTime ? rawPreviewTime : -1,
    previewStart: hasPreviewTime ? rawPreviewTime : null,
    title: metadata.Title || '',
    titleUnicode: metadata.TitleUnicode || metadata.Title || '',
    artist: metadata.Artist || '',
    artistUnicode: metadata.ArtistUnicode || metadata.Artist || '',
    creator: metadata.Creator || '',
    version: metadata.Version || '',
    tags: metadata.Tags || '',
    specialStyle: int(general.SpecialStyle, 0) === 1,
  }
}

function parseHitObject(line) {
  const parts = line.split(',')
  if (parts.length < 5) return null

  const type = int(parts[3], 0)
  const object = {
    x: int(parts[0], 256),
    y: int(parts[1], 192),
    time: int(parts[2], 0),
    type,
    hitSound: int(parts[4], 0),
    isCircle: !!(type & 1),
    isSlider: !!(type & 2),
    isSpinner: !!(type & 8),
    // osu!mania 长条（LongNote）使用 128 类型，格式为 endTime:hitSample
    isHold: !!(type & 128),
    isNewCombo: !!(type & 4),
    endTime: int(parts[2], 0),
    duration: 0,
    slides: 1,
    pixelLength: 0,
    curveType: 'L',
    curvePoints: [],
    hitSample: parseHitSample(''),
  }

  if (object.isHold) {
    // mania 长条：第 6 个字段是 `结束时间:normalSet:additionSet:index:volume:filename`
    const holdParts = (parts[5] || '').split(':')
    object.endTime = Math.max(object.time, int(holdParts[0], object.time))
    object.duration = object.endTime - object.time
    object.hitSample = parseHitSample(holdParts.slice(1).join(':'))
  } else if (object.isSlider) {
    const curveRaw = parts[5] || ''
    const curveParts = curveRaw.split('|')
    object.curveType = ['L', 'P', 'B', 'C'].includes(curveParts[0]) ? curveParts[0] : 'L'
    object.curvePoints = curveParts.slice(1).map((point) => {
      if (!point.includes(':')) return null
      const [x, y] = point.split(':').map((value) => int(value, 0))
      return { x, y }
    }).filter(Boolean)
    object.slides = Math.max(1, int(parts[6], 1))
    object.pixelLength = Math.max(0, num(parts[7], 0))
    object.edgeSounds = parseSliderEdgeSounds(parts[8])
    object.edgeSets = parseSliderEdgeSets(parts[9])
    object.hitSample = parseHitSample(parts[10])
  } else if (object.isSpinner) {
    object.endTime = Math.max(object.time, int(parts[5], object.time))
    object.duration = object.endTime - object.time
    object.hitSample = parseHitSample(parts[6])
  } else {
    object.hitSample = parseHitSample(parts[5])
  }

  return object
}

/** 找到 object.time 处生效的红线 / 绿线 */
function findTimingAt(timing, time) {
  let base = null
  let inherited = null
  let active = null
  for (const point of timing) {
    if (point.time > time) break
    active = point
    if (point.uninherited) {
      if (point.beatLength > 0) base = point
    } else if (point.beatLength < 0) {
      inherited = point
    }
  }
  return { base, inherited, active }
}

/**
 * 简化的堆叠计算，足以让预览里的叠 note 不至完全重合。
 * 参考 osu! 的 peppy stacking gist。
 */
function applyStacking(objects, { preempt, stackLeniency, radius }) {
  if (objects.length < 2) return

  const stackThreshold = 3
  const stackOffset = radius / 10

  for (let i = objects.length - 1; i > 0; i--) {
    let current = objects[i]
    if (!current || current.isSpinner || current.stack) continue

    let n = i
    while (--n >= 0) {
      const previous = objects[n]
      if (!previous || previous.isSpinner) continue

      if (current.time - preempt * stackLeniency > (previous.endTime || previous.time)) break

      if (distance(current, previous) < stackThreshold) {
        previous.stack = (current.stack || 0) + 1
        current = previous
      }
    }
  }

  for (const object of objects) {
    if (!object.stack) continue
    const offset = stackOffset * object.stack
    object.x -= offset
    object.y -= offset
    for (const point of object.curvePoints || []) {
      point.x -= offset
      point.y -= offset
    }
  }
}

const distance = (a, b) => Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0))

/* ------------------------------------------------------------------ */
/* 滑条路径                                                            */
/* ------------------------------------------------------------------ */

/**
 * 采样滑条路径并缓存到 object._sliderPath。
 * @returns {{points: {x:number,y:number}[], lengths: number[], totalLength: number}}
 */
export function buildSliderPath(object) {
  if (object._sliderPath) return object._sliderPath

  const start = { x: object.x, y: object.y }
  const controlPoints = [start, ...(object.curvePoints || [])]
  let points

  switch (object.curveType) {
    case 'P':
      points = controlPoints.length === 3
          ? samplePerfectCurve(controlPoints[0], controlPoints[1], controlPoints[2])
          : sampleBezierGroups(controlPoints)
      break
    case 'B':
      points = sampleBezierGroups(controlPoints)
      break
    case 'C':
      points = sampleCatmull(controlPoints)
      break
    case 'L':
    default:
      points = controlPoints.map((point) => ({ x: point.x, y: point.y }))
      break
  }

  points = dedupePoints(points)
  points = fitPathLength(points, object.pixelLength)

  const lengths = [0]
  let totalLength = 0
  for (let i = 1; i < points.length; i++) {
    totalLength += distance(points[i - 1], points[i])
    lengths.push(totalLength)
  }

  object._sliderPath = { points, lengths, totalLength }
  return object._sliderPath
}

/** 按弧长取路径上的点 */
export function getPointAtDistance(path, targetDistance) {
  const { points, lengths, totalLength } = path
  if (!points.length) return { x: 256, y: 192 }
  if (points.length === 1) return { ...points[0] }

  const target = clamp(0, totalLength, targetDistance)

  let low = 0
  let high = lengths.length - 1
  while (low < high - 1) {
    const middle = (low + high) >> 1
    if (lengths[middle] <= target) low = middle
    else high = middle
  }

  const segmentLength = lengths[high] - lengths[low]
  const ratio = segmentLength > 0 ? (target - lengths[low]) / segmentLength : 0
  return {
    x: points[low].x + (points[high].x - points[low].x) * ratio,
    y: points[low].y + (points[high].y - points[low].y) * ratio,
  }
}

/** 滑条球在 t 时刻的位置（处理折返） */
export function getSliderBallPosition(object, mapTime) {
  if (!object.isSlider || object.duration <= 0 || mapTime < object.time) {
    return { x: object.x, y: object.y }
  }

  const path = buildSliderPath(object)
  const slides = Math.max(1, object.slides)
  // 关键：把时间夹在 [0, slides] 内。
  // 否则 mapTime 刚超过 endTime 时 cycle 会 > slides，
  // 奇数次折返的 1 - progress 会让滑条球从终点往回退。
  const cycle = clamp(0, slides, (mapTime - object.time) / object.duration)
  const slideIndex = Math.min(slides - 1, Math.floor(cycle))
  let progress = cycle - slideIndex

  if (slideIndex % 2 === 1) progress = 1 - progress

  return getPointAtDistance(path, progress * path.totalLength)
}

/** 滑条在 t 时刻已经走过的总长度（用来判断笔画是否已经画出） */
export function getSliderProgress(object, mapTime) {
  if (!object.isSlider || mapTime <= object.time) return 0
  if (mapTime >= object.endTime) return 1
  return clamp(0, 1, (mapTime - object.time) / object.endTime)
}

function dedupePoints(points) {
  const result = []
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    const previous = result[result.length - 1]
    if (!previous || Math.abs(previous.x - point.x) > 0.001 || Math.abs(previous.y - point.y) > 0.001) {
      result.push({ x: point.x, y: point.y })
    }
  }
  if (result.length === 0) result.push({ x: 0, y: 0 })
  if (result.length === 1) result.push({ x: result[0].x + 0.001, y: result[0].y })
  return result
}

/**
 * 把采样路径裁剪 / 延伸到谱面里写的 pixelLength，
 * 这样滑条终点和折返位置才和游戏里一致。
 */
function fitPathLength(points, targetLength) {
  if (!(targetLength > 0) || points.length < 2) return points

  const lengths = [0]
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + distance(points[i - 1], points[i]))
  }
  const totalLength = lengths[lengths.length - 1]

  if (Math.abs(totalLength - targetLength) <= 0.5) return points

  if (totalLength < targetLength) {
    const last = points[points.length - 1]
    const previous = points[points.length - 2]
    const segmentLength = distance(previous, last)
    const dirX = segmentLength > 0 ? (last.x - previous.x) / segmentLength : 0
    const dirY = segmentLength > 0 ? (last.y - previous.y) / segmentLength : 0
    const extra = targetLength - totalLength
    return [...points, { x: last.x + dirX * extra, y: last.y + dirY * extra }]
  }

  // 裁剪
  const result = [points[0]]
  for (let i = 1; i < points.length; i++) {
    if (lengths[i] <= targetLength) {
      result.push(points[i])
      continue
    }
    const segmentLength = lengths[i] - lengths[i - 1]
    const ratio = segmentLength > 0 ? (targetLength - lengths[i - 1]) / segmentLength : 0
    result.push({
      x: points[i - 1].x + (points[i].x - points[i - 1].x) * ratio,
      y: points[i - 1].y + (points[i].y - points[i - 1].y) * ratio,
    })
    break
  }
  return result
}

function sampleBezierGroups(controlPoints) {
  if (controlPoints.length <= 2) return controlPoints.map((point) => ({ ...point }))

  const groups = []
  let group = [controlPoints[0]]

  for (let i = 1; i < controlPoints.length; i++) {
    const point = controlPoints[i]
    const previous = controlPoints[i - 1]
    if (point.x === previous.x && point.y === previous.y) {
      groups.push(group)
      group = [point]
    } else {
      group.push(point)
    }
  }
  groups.push(group)

  const result = []
  for (const points of groups) {
    if (points.length === 1) continue
    if (points.length === 2) {
      result.push(points[0], points[1])
      continue
    }
    result.push(...sampleBezier(points, clamp(20, 90, points.length * 18)))
  }
  return result.length ? result : controlPoints
}

function sampleBezier(points, steps) {
  const result = []
  for (let step = 0; step <= steps; step++) {
    const t = step / steps
    const work = points.map((point) => ({ x: point.x, y: point.y }))
    for (let level = 1; level < work.length; level++) {
      for (let i = 0; i < work.length - level; i++) {
        work[i].x = work[i].x + (work[i + 1].x - work[i].x) * t
        work[i].y = work[i].y + (work[i + 1].y - work[i].y) * t
      }
    }
    result.push(work[0])
  }
  return result
}

function samplePerfectCurve(start, middle, end) {
  const d = 2 * (
      start.x * (middle.y - end.y)
      + middle.x * (end.y - start.y)
      + end.x * (start.y - middle.y)
  )

  if (Math.abs(d) < 1e-6) {
    return [{ ...start }, { ...middle }, { ...end }]
  }

  const startSq = start.x * start.x + start.y * start.y
  const middleSq = middle.x * middle.x + middle.y * middle.y
  const endSq = end.x * end.x + end.y * end.y

  const centerX = (
      startSq * (middle.y - end.y)
      + middleSq * (end.y - start.y)
      + endSq * (start.y - middle.y)
  ) / d
  const centerY = (
      startSq * (end.x - middle.x)
      + middleSq * (start.x - end.x)
      + endSq * (middle.x - start.x)
  ) / d

  const radius = Math.hypot(start.x - centerX, start.y - centerY)
  const startAngle = Math.atan2(start.y - centerY, start.x - centerX)
  const endAngle = Math.atan2(end.y - centerY, end.x - centerX)

  const cross = (middle.x - start.x) * (end.y - start.y)
      - (middle.y - start.y) * (end.x - start.x)

  let delta = endAngle - startAngle
  if (cross > 0) {
    while (delta < 0) delta += TAU
  } else {
    while (delta > 0) delta -= TAU
  }
  if (Math.abs(delta) < 1e-6) delta = cross >= 0 ? TAU : -TAU

  const steps = clamp(24, 160, Math.ceil((Math.abs(delta) * radius) / 6))
  const result = []
  for (let i = 0; i <= steps; i++) {
    const angle = startAngle + delta * (i / steps)
    result.push({
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius,
    })
  }
  return result
}

function sampleCatmull(points) {
  if (points.length < 2) return points
  if (points.length === 2) return points

  const result = []
  const get = (index) => points[clamp(0, points.length - 1, index)]
  const stepsPerSegment = 28

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = get(i - 1)
    const p1 = get(i)
    const p2 = get(i + 1)
    const p3 = get(i + 2)

    for (let step = 0; step < stepsPerSegment; step++) {
      const t = step / stepsPerSegment
      const t2 = t * t
      const t3 = t2 * t
      result.push({
        x: 0.5 * (
            2 * p1.x
            + (-p0.x + p2.x) * t
            + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2
            + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3
        ),
        y: 0.5 * (
            2 * p1.y
            + (-p0.y + p2.y) * t
            + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2
            + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3
        ),
      })
    }
  }
  result.push({ ...points[points.length - 1] })
  return result
}
