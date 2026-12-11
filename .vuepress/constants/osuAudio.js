/**
 * 完整谱面音频（.osz 里的 mp3）下载与解压。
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

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

const AUDIO_MIME_TYPES = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
}

const extensionOf = (name) => {
  const index = name.lastIndexOf('.')
  return index === -1 ? '' : name.slice(index).toLowerCase()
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

/**
 * 从 .osz 的 ArrayBuffer 中取出谱面音频。
 * @returns {Promise<{blob: Blob, filename: string}>}
 */
export const extractAudioFromOsz = async (buffer, audioFilename) => {
  const view = new DataView(buffer)
  const entries = readCentralDirectory(view)
  const entry = pickAudioEntry(entries, audioFilename)
  if (!entry) throw new Error('谱面包里没有找到音频文件')

  const compressed = extractCompressedData(view, entry)
  const extension = extensionOf(entry.name)

  let audioBuffer
  if (entry.method === 0) {
    audioBuffer = compressed.buffer.slice(
        compressed.byteOffset,
        compressed.byteOffset + compressed.byteLength,
    )
  } else if (entry.method === 8) {
    audioBuffer = await inflateRaw(compressed)
  } else {
    throw new Error(`不支持的压缩方式（${entry.method}）`)
  }

  return {
    blob: new Blob([audioBuffer], {type: AUDIO_MIME_TYPES[extension] || 'audio/mpeg'}),
    filename: entry.name,
  }
}

/**
 * 按镜像顺序下载完整谱面的 .osz，并解压出 mp3/ogg。
 *
 * @param {object} options
 * @param {string} options.sid 谱面集 id
 * @param {string} [options.audioFilename] .osu 的 AudioFilename
 * @param {(progress: number) => void} [options.onProgress] 0..1
 * @param {(phase: 'download'|'extract', mirror: string) => void} [options.onPhase]
 * @param {AbortSignal} [options.signal]
 */
export async function downloadFullBeatmapAudio({
  sid,
  audioFilename,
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
      return {...audio, provider: mirror.name}
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      lastError = error
    }
  }

  throw new Error(`完整音频下载失败：${lastError?.message || '未知错误'}`)
}
