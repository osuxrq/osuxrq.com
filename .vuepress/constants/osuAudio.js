/**
 * 完整谱面音频（.osz 里的 mp3 / ogg / wav）下载与解压。
 *
 * 镜像参考 osu-renderer / osu!preview 的 provider 思路：
 * 官方站点在浏览器里需要登录且没有 CORS，因此这里只保留
 * 允许跨域、且能直接拿到 .osz 的镜像，并按顺序回退。
 */

const OSZ_MIRRORS = [
  {
    // 优先用 Sayobot 的 novideo，只下载谱面本体，体积最小
    name: 'Sayobot',
    buildUrl: (sid) => `https://dl.sayobot.cn/beatmaps/download/novideo/${sid}`,
  },
  {
    name: 'osu.direct',
    buildUrl: (sid) => `https://osu.direct/api/d/${sid}`,
  },
  {
    // 可能对部分谱面 404，但作为最后的备用源保留
    name: 'Nerinyan',
    buildUrl: (sid) => `https://api.nerinyan.moe/d/${sid}`,
  },
]

const AUDIO_EXTENSIONS = ['.mp3', '.ogg', '.wav']
const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif']
const IMAGE_MIME_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

const AUDIO_FORMAT_MIME_TYPES = {
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
}

/**
 * 各音频格式的播放偏移（毫秒）。
 *
 * 语义：audioPosition = mapTime + offset。
 * 正数会把画面 / 判定时间整体回拨，相当于让歌曲相对画面提前，
 * 用于补偿「音乐比画面 / 音符晚」；负数则相反。
 *
 * 标定依据（按现有听感，等价于旧版固定加在击打音效上的 60ms）：
 * - mp3：浏览器播放会带出约 60ms 的固有延迟，记 60；
 * - ogg：没有这段延迟，记 0，否则音效会整体比歌晚。
 *
 * b.ppy.sh 的预览文件实际是 Ogg Vorbis（URL 后缀仍是 .mp3、响应头是
 * audio/ogg），但内容转码自完整版，会继承完整版源音频的延迟；所以预览
 * 模式按 .osu 里 AudioFilename 的格式取值，完整模式按解压后探测到的
 * 真实格式取值。数值可继续按实际听感微调。
 */
export const AUDIO_FORMAT_OFFSET_MS = {
  mp3: 60,
  ogg: 0,
  wav: 0,
}

/** 取某个格式的偏移；未知格式按 0 处理 */
export const getAudioFormatOffsetMs = (format) => {
  const value = Number(AUDIO_FORMAT_OFFSET_MS[format])
  return Number.isFinite(value) ? value : 0
}

const extensionOf = (name) => {
  const index = name.lastIndexOf('.')
  return index === -1 ? '' : name.slice(index).toLowerCase()
}

const formatOfExtension = (extension) => {
  if (extension === '.mp3') return 'mp3'
  if (extension === '.ogg') return 'ogg'
  if (extension === '.wav') return 'wav'
  return ''
}

/** 从文件名后缀推断音频格式（用于 .osu 的 AudioFilename） */
export const getAudioFormatFromFilename = (name) => (
  formatOfExtension(extensionOf(name?.toString() ?? ''))
)

/**
 * 通过文件头判断真实音频格式。谱面文件的后缀并不总是可信
 * （例如 b.ppy.sh 的 .mp3 实际是 Ogg），所以解压后按 magic bytes 判断，
 * 只有判断不出来时才退回后缀。
 *
 * @param {ArrayBuffer} buffer
 * @returns {'mp3'|'ogg'|'wav'|''}
 */
export const detectAudioFormat = (buffer) => {
  const bytes = new Uint8Array(buffer)

  if (bytes.length >= 4) {
    // OggS：Ogg Vorbis / Ogg Opus
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return 'ogg'
    }

    // RIFF....WAVE
    if (
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes.length >= 12
        && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
    ) {
      return 'wav'
    }

    // ID3v2 标签
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
      return 'mp3'
    }

    // MPEG 音频帧同步字（11 位全 1）
    if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
      return 'mp3'
    }
  }

  return ''
}

const fileNameOf = (path) => path.split('/').pop() || ''

/**
 * 带下载进度的 XHR；fetch 目前没有稳定的下载进度事件。
 */
const downloadArrayBuffer = (url, {onProgress, signal}) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest()
  let settled = false

  const cleanup = () => {
    signal?.removeEventListener('abort', onAbort)
  }

  const finish = (callback, value) => {
    if (settled) return
    settled = true
    cleanup()
    callback(value)
  }

  const onAbort = () => xhr.abort()

  xhr.open('GET', url, true)
  xhr.responseType = 'arraybuffer'
  xhr.timeout = 300000

  xhr.onprogress = (event) => {
    if (!event.lengthComputable || !(event.total > 0)) return
    onProgress?.(clampProgress(event.loaded / event.total))
  }

  xhr.onload = () => {
    if (xhr.status >= 200 && xhr.status < 300) {
      finish(resolve, xhr.response)
    } else {
      finish(reject, new Error(`HTTP ${xhr.status}`))
    }
  }

  xhr.onerror = () => finish(reject, new Error('网络错误'))
  xhr.ontimeout = () => finish(reject, new Error('下载超时'))
  xhr.onabort = () => finish(reject, new DOMException('下载已取消', 'AbortError'))

  if (signal?.aborted) {
    finish(reject, new DOMException('下载已取消', 'AbortError'))
    return
  }
  signal?.addEventListener('abort', onAbort, {once: true})
  xhr.send()
})

const clampProgress = (value) => Math.min(1, Math.max(0, value))

const findEndOfCentralDirectory = (view) => {
  const length = view.byteLength
  const minimum = Math.max(0, length - 22 - 0xffff)

  for (let offset = length - 22; offset >= minimum; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset
  }
  return -1
}

const decodeZipName = (bytes) => {
  try {
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return ''
  }
}

const readCentralDirectory = (view) => {
  const eocd = findEndOfCentralDirectory(view)
  if (eocd < 0) throw new Error('不是有效的 .osz 压缩包')

  const totalEntries = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const entries = []

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > view.byteLength) break
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) break

    const flags = view.getUint16(offset + 8, true)
    const method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const uncompressedSize = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)

    if (offset + 46 + nameLength > view.byteLength) break
    const name = decodeZipName(new Uint8Array(view.buffer, view.byteOffset + offset + 46, nameLength))

    entries.push({
      name,
      flags,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
    })

    offset += 46 + nameLength + extraLength + commentLength
  }

  return entries
}

const pickAudioEntry = (entries, audioFilename) => {
  const wanted = audioFilename?.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() || ''
  const wantedName = fileNameOf(wanted)

  // 优先使用 .osu 里 AudioFilename 指向的文件，避免误选 easy1.mp3 等音效
  if (wanted) {
    const exact = entries.find((entry) => entry.name.toLowerCase() === wanted)
    if (exact) return exact

    const byName = entries.find((entry) => fileNameOf(entry.name.toLowerCase()) === wantedName)
    if (byName) return byName
  }

  // 兜底：根目录下的音频文件，再不行就取任意音频文件
  const rootAudio = entries.find((entry) => (
      !entry.name.includes('/') && AUDIO_EXTENSIONS.includes(extensionOf(entry.name))
  ))
  if (rootAudio) return rootAudio

  return entries.find((entry) => AUDIO_EXTENSIONS.includes(extensionOf(entry.name))) ?? null
}

const extractCompressedData = (view, entry) => {
  if (entry.compressedSize === 0xffffffff || entry.localOffset === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 格式的谱面包')
  }

  const local = entry.localOffset
  if (local + 30 > view.byteLength || view.getUint32(local, true) !== LOCAL_SIGNATURE) {
    throw new Error('.osz 文件结构损坏')
  }

  const nameLength = view.getUint16(local + 26, true)
  const extraLength = view.getUint16(local + 28, true)
  const dataStart = local + 30 + nameLength + extraLength

  if (dataStart + entry.compressedSize > view.byteLength) {
    throw new Error('.osz 文件不完整')
  }

  return new Uint8Array(view.buffer, view.byteOffset + dataStart, entry.compressedSize)
}

const inflateRaw = async (bytes) => {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压完整音频')
  }

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Response(stream).arrayBuffer()
}

/** 解压 .osz 里的单个文件 */
const extractEntryBytes = async (view, entry) => {
  const compressed = extractCompressedData(view, entry)

  if (entry.method === 0) {
    return compressed.buffer.slice(
        compressed.byteOffset,
        compressed.byteOffset + compressed.byteLength,
    )
  }
  if (entry.method === 8) {
    return inflateRaw(compressed)
  }
  throw new Error(`不支持的压缩方式（${entry.method}）`)
}

/**
 * 从 .osz 的 ArrayBuffer 中取出谱面音频。
 * @returns {Promise<{blob: Blob, filename: string, format: string}>}
 */
export const extractAudioFromOsz = async (buffer, audioFilename) => {
  const view = new DataView(buffer)
  const entries = readCentralDirectory(view)
  const entry = pickAudioEntry(entries, audioFilename)
  if (!entry) throw new Error('谱面包里没有找到音频文件')

  const audioBuffer = await extractEntryBytes(view, entry)
  const extension = extensionOf(entry.name)

  // 后缀可能和实际内容不一致，优先相信文件头
  const format = detectAudioFormat(audioBuffer) || formatOfExtension(extension)

  return {
    blob: new Blob([audioBuffer], {
      type: AUDIO_FORMAT_MIME_TYPES[format] || 'audio/mpeg',
    }),
    filename: entry.name,
    format,
  }
}

/**
 * 从 .osz 中取出 [Events] 引用的背景图。
 * @returns {Promise<{blob: Blob, filename: string}|null>}
 */
export const extractBackgroundFromOsz = async (buffer, backgroundFilename) => {
  const wanted = backgroundFilename?.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() || ''
  if (!wanted) return null

  const view = new DataView(buffer)
  const entries = readCentralDirectory(view)
  const wantedName = fileNameOf(wanted)
  const entry = entries.find((item) => item.name.toLowerCase() === wanted)
      ?? entries.find((item) => fileNameOf(item.name.toLowerCase()) === wantedName)

  if (!entry || !IMAGE_EXTENSIONS.includes(extensionOf(entry.name))) return null

  const imageBuffer = await extractEntryBytes(view, entry)
  const extension = extensionOf(entry.name)

  return {
    blob: new Blob([imageBuffer], {
      type: IMAGE_MIME_TYPES[extension] || 'application/octet-stream',
    }),
    filename: entry.name,
  }
}

/**
 * 按镜像顺序下载完整谱面的 .osz，并解压出谱面音频 / 背景图。
 * 音频可能是 mp3 / ogg / wav，实际格式由 detectAudioFormat 判断。
 *
 * @param {object} options
 * @param {string} options.sid 谱面集 id
 * @param {string} [options.audioFilename] .osu 的 AudioFilename
 * @param {string} [options.backgroundFilename] .osu 的 [Events] 背景图
 * @param {(progress: number) => void} [options.onProgress] 0..1
 * @param {(phase: 'download'|'extract', mirror: string) => void} [options.onPhase]
 * @param {AbortSignal} [options.signal]
 */
export async function downloadFullBeatmapAudio({
  sid,
  audioFilename,
  backgroundFilename,
  onProgress,
  onPhase,
  signal,
}) {
  if (!sid) throw new Error('缺少谱面集编号，无法下载完整音频')

  let lastError = null

  for (const mirror of OSZ_MIRRORS) {
    if (signal?.aborted) throw new DOMException('下载已取消', 'AbortError')

    try {
      onPhase?.('download', mirror.name)
      onProgress?.(0)
      const buffer = await downloadArrayBuffer(mirror.buildUrl(sid), {onProgress, signal})
      onPhase?.('extract', mirror.name)
      const audio = await extractAudioFromOsz(buffer, audioFilename)
      // 背景图缺失不应该影响完整音频播放
      const background = await extractBackgroundFromOsz(buffer, backgroundFilename)
          .catch(() => null)
      return {...audio, background, provider: mirror.name}
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      lastError = error
    }
  }

  throw new Error(`完整音频下载失败：${lastError?.message || '未知错误'}`)
}
