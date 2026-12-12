
<script setup>
import {computed, onMounted, ref} from 'vue'
import LazyImage from "./LazyImage.vue";
import {getStarColor} from "../constants/star.js";
import {previewState, requestBeatmapPreviewFullMode, toggleBeatmapPreview} from "../constants/beatmapPreview.js";
import {unlockHitsoundAudio} from "../constants/osuHitsounds.js";
import {getModInfo, getPlaybackRate, parseMods} from "../constants/mod.js";
import {aliasQuery} from "../constants/stringUtil.js"

const isMounted = ref(false)
onMounted(() => {
  isMounted.value = true
})

// 谱面预览串解析正则（模块级共享，只编译一次）
const PREVIEW_REGEX = /^(.*?)\s+-\s+(.*)\s+\(([^()]*)\)(?:\s+\[(.*)])?\s*$/;

const props = defineProps({
  bid: [String, Number],
  sid: [String, Number],
  preview: { type: String, default: "" },
  star: { type: [String, Number], default: 0 },
  max: {type: [String, Number], default: ''},
  mode: { type: String, default: "o" },
  difficulties: { type: [Array, String], default: () => [] },
  disabled: { type: [Boolean, String], default: false },
  color: { type: String, default: null },
  alias: { type: String, default: null },
  unicode: { type: String, default: null },
  other: { type: [String, Number], default: null },
  mods: { type: [Array, String], default: () => [] },
})

const parsedMods = computed(() => parseMods(props.mods))

// 预先把每个 mod 的颜色/名称解析好：
// 模板里原来对同一个 mod 调了 3 次 getModInfo()，且每个渲染周期都会重新建对象。
const parsedModItems = computed(() => parsedMods.value.map((mod) => {
  const info = getModInfo(mod)
  return {
    key: mod,
    backgroundColor: info.bg,
    color: info.color,
    title: `${info.name} (${mod})`,
  }
}))

const disabled = computed(() => {
  const d = props.disabled;
  if (d === 'false' || d === 0 || d === null || d === undefined || d === false) {
    return false;
  }
  return !!d;
})

// --- 缩略图源拆分 ---
const officialThumb = computed(() => `https://assets.ppy.sh/beatmaps/${props.sid}/covers/list.jpg`);
const sayobotThumb = computed(() => `https://a.sayobot.cn/beatmaps/${props.sid}/covers/cover.webp`);

// --- 完整图源拆分 ---
const officialImg = computed(() => `https://assets.ppy.sh/beatmaps/${props.sid}/covers/cover.jpg`);
const sayobotImg = computed(() => `https://a.sayobot.cn/beatmaps/${props.sid}/covers/cover.webp`);

const targetUrl = computed(() => {
  if (props.bid != null) {
    return `https://osu.ppy.sh/b/${props.bid}`
  } else if (props.sid != null) {
    return `https://osu.ppy.sh/s/${props.sid}`
  } else {
    return 'https://osu.ppy.sh/beatmapsets'
  }
})

const parsedData = computed(() => {
  const str = props.preview || ""
  // 匹配 A - B (C) [D]
  // 提到模块级，避免每次求值都重新编译正则（整站有 2000+ 个卡片实例）
  const match = str.match(PREVIEW_REGEX);

  let mode

  switch (props?.mode?.toString()?.substring(0, 1)) {
    case 'o': mode = 'osu!standard'; break;
    case 't': mode = 'osu!taiko'; break;
    case 'c': case 'f': mode = 'osu!catch'; break;
    case 'm': mode = 'osu!mania'; break;

    default: mode = 'osu!standard'; break;
  }

  if (match) {
    return {
      artist: match[1]?.trim(), // yandere
      title: match[2]?.trim(), // fall from grace
      creator: match[3]?.trim(), // Chrisse
      difficulty: match[4]?.trim(),  // [4K] afterimage // null
      bid: props.bid?.toString() ?? '0',
      mode: mode
    };
  } else {
    return {
      artist: str.toString(),
      title: '',
      creator: '',
      difficulty: '',
      bid: props.bid?.toString() ?? '0',
      mode: mode
    };
  }
})

const alias = computed(() => props.alias ?? aliasQuery.search(parsedData.value.title) ?? props.unicode)

const statusColor = computed(() => getStarColor(props.star));

const backgroundColor = computed(() => {
  // 只要 props.color 不为空，就直接使用它传入的值
  if (props.color != null && props.color !== '') {
    return props.color
  } else {
    return getStarColor(props.star)
  }
});

const isModalOpen = ref(false) // 控制模态框显示

const handleSayoNoVideoDownload = () => {
  const sid = props.sid?.toString() ?? '0'

  if (sid === '0') {
    alert("配置的谱面集编号无效，无法下载。")
    return
  }

  // 构建目标网址
  const downloadUrl = encodeURI(`https://dl.sayobot.cn/beatmaps/download/novideo/${sid}?server=auto`) ;
  // const downloadUrl = encodeURI(`https://osu.ppy.sh/beatmapsets/${sid}/download`) ;

  // 在新窗口打开链接
  window.open(downloadUrl, '_blank');
}

const handleSayoFullDownload = () => {
  const sid = props.sid?.toString() ?? '0'

  if (sid === '0') {
    alert("配置的谱面集编号无效，无法下载。")
    return
  }

  // 构建目标网址
  // const downloadUrl = encodeURI(`https://cmcc.sayobot.cn:25225/beatmaps/${path1}/${path2}/full?filename=${filename}`) ;
  const downloadUrl = encodeURI(`https://dl.sayobot.cn/beatmaps/download/full/${sid}?server=auto`) ;

  // 在新窗口打开链接
  window.open(downloadUrl, '_blank');
};

// 显示星数
const formattedStar = computed(() => {
  const num = parseFloat(props.star?.toString());
  if (isNaN(num)) return '0';
  return (Math.floor(num * 10) / 10).toString();
})

// 动态计算徽章的文字颜色和阴影
const badgeTextStyle = computed(() => {
  const starNum = parseFloat(props.star);

  // 设定你想改变颜色的星数区间
  const minStar = 0.1;
  const maxStar = 4.0;

  if (!isNaN(starNum) && starNum >= minStar && starNum < maxStar) {
    return {
      color: '#1c1719',
      textShadow: '0 1px 2px rgba(0, 0, 0, 0.2)'
    };
  }

  // 不在区间内，返回默认的白色和原有阴影
  return {
    color: '#ffffff',
    textShadow: '0 1px 2px rgba(0, 0, 0, 0.5)'
  };
});

const fullSrc = ref('')

// 存储备选图片列表
const fallbackUrls = ref([]);
const currentFallbackIndex = ref(0);

const toggleModal = (e) => {
  e.preventDefault();
  e.stopPropagation();

  const sid = props.sid?.toString() ?? '0';

  fallbackUrls.value = [
    `https://assets.ppy.sh/beatmaps/${sid}/covers/fullsize.jpg`,
    `https://a.sayobot.cn/beatmaps/${sid}/covers/cover.webp`,
  ];

  currentFallbackIndex.value = 0;
  fullSrc.value = fallbackUrls.value[0];
  isModalOpen.value = true;
};

const handleModalImgError = () => {
  if (currentFallbackIndex.value < fallbackUrls.value.length - 1) {
    currentFallbackIndex.value++;
    console.warn(`图片加载失败，正在尝试备选源 ${currentFallbackIndex.value}: ${fallbackUrls.value[currentFallbackIndex.value]}`);
    fullSrc.value = fallbackUrls.value[currentFallbackIndex.value];
  } else {
    console.error("所有图片源均加载失败");
  }
};

const processedDifficulties = computed(() => {
  // 1. 如果本身就是数组，直接返回
  if (Array.isArray(props.difficulties)) {
    return props.difficulties;
  }

  // 2. 如果是字符串 "[2.43, 3.26]"，尝试 JSON 解析
  if (typeof props.difficulties === 'string') {
    try {
      // 移除可能存在的空格并尝试解析
      const parsed = JSON.parse(props.difficulties);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      // 3. 如果不是标准 JSON 格式，尝试手动切割
      return props.difficulties
          .toString()
          .replace(/[\[\]]/g, '') // 去掉中括号
          .split(',')             // 按逗号分割
          .map(v => parseFloat(v.trim()))
          .filter(v => !isNaN(v));
    }
  }

  return [];
});

// 颜色与星数一次算好，模板里直接取值，避免同一帧内多次调用 getStarColor
const difficultyItems = computed(() => {
  return processedDifficulties.value.map((star) => ({
    star,
    color: getStarColor(star),
  }))
});

// 试听预览
const playbackRate = computed(() => getPlaybackRate(parsedMods.value))

const hasValidSid = computed(() => {
  const sid = props.sid?.toString() ?? ''
  return !!sid && sid !== '0'
})

// 当前卡片对应的预览面板 key：优先用谱面 ID，避免同 set 的不同难度互相干扰
const previewKey = computed(() => {
  if (props.bid != null && props.bid !== '' && props.bid !== '0') return `b${props.bid}`
  return `s${props.sid ?? ''}-${props.star ?? ''}-${props.preview ?? ''}`
})

// 判断当前卡片是否正在播放
// 只依赖预览状态里的 key / playing，避免音量等全局状态变化唤醒全部卡片
const isPreviewOpen = computed(() => previewState.open && previewState.key === previewKey.value)
const isCurrentPlaying = computed(() => isPreviewOpen.value && previewState.playing)

// 快速双击保护：第一次点击照常打开预览；0.5s 内再次点击同一按钮时，
// 不再执行“收起”，而是让面板立即放弃试听音频并切换到完整模式。
const PREVIEW_DOUBLE_CLICK_MS = 500
let lastPreviewClickAt = 0

// 点击触发预览面板（面板由 root component 统一渲染）
const handlePreviewPlay = (event) => {
  if (!hasValidSid.value || disabled.value) return

  // 必须在真实点击事件里解锁 AudioContext，否则部分浏览器会一直是 suspended
  unlockHitsoundAudio()

  const now = performance.now()
  const isDoubleClick = previewState.open
      && previewState.key === previewKey.value
      && now - lastPreviewClickAt <= PREVIEW_DOUBLE_CLICK_MS

  lastPreviewClickAt = now

  if (isDoubleClick) {
    requestBeatmapPreviewFullMode()
    return
  }

  toggleBeatmapPreview({
    key: previewKey.value,
    sid: props.sid,
    bid: props.bid,
    preview: props.preview,
    title: parsedData.value.title,
    artist: parsedData.value.artist,
    creator: parsedData.value.creator,
    difficulty: parsedData.value.difficulty,
    mode: props.mode,
    star: props.star,
    rate: playbackRate.value,
    targetUrl: targetUrl.value,
  }, event?.currentTarget)
}

</script>

<template>
  <a
      :href="targetUrl"
      target="_blank"
      class="data-card-container"
      :class="{ 'is-disabled': disabled }"
      :title="disabled ? '谱面被删除或被版权，不建议访问网页' : '访问谱面网页'"
      @click="disabled && $event.preventDefault()"
  >
    <span class="card-canvas">

      <span class="download-group">

        <!-- Mods 显示区域矩形 (置于下载按钮左侧) -->
        <span v-if="parsedModItems.length" class="mods-box" title="启用模组">
          <span
              v-for="(item, index) in parsedModItems"
              :key="item.key"
              class="mod-badge"
              :style="{
              backgroundColor: item.backgroundColor,
              color: item.color,
              zIndex: index + 1, /* 右侧（Index 大）的在最上层 */
              right: `${(parsedModItems.length - 1 - index) * 55}%` /* 右对齐计算：最右侧为 0%，越靠左偏移越大 */
            }"
              :title="item.title"
          >
            {{ item.key }}
          </span>
        </span>

        <span class="download-icon official" @click.stop.prevent="handleSayoNoVideoDownload" title="使用 Sayobot 下载谱面（不包含视频）">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M7 17.5a4 4 0 01-.88-7.903A5 5 0 1115.9 7.5L16 7.5a5 5 0 011 9.9M15 14.5l-3 3m0 0l-3-3m3 3V11.5"
                  stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>

        <span class="download-icon sayo" @click.stop.prevent="handleSayoFullDownload" title="使用 Sayobot 下载谱面">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M12 15V3m0 12l-4-4m4 4l4-4M4 17v1a2 2 0 002 2h12a2 2 0 002-2v-1"
                  stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </span>
      </span>

      <span class="color-rect" :style="{ backgroundColor: backgroundColor }"></span>

        <span class="star-badge" v-if="props.star" :style="[{ backgroundColor: statusColor }, badgeTextStyle]">
          {{ formattedStar }}
        </span>
        <span class="id-badge" v-if="props.bid || props.sid" :style="[{ backgroundColor: statusColor }, badgeTextStyle]">
          {{ props.bid || `s${props.sid}` }}
        </span>

      <!-- 背景大图：优先官网，失败走 sayo，同时保留懒加载 -->
      <LazyImage
          :src="officialImg"
          :fallback-src="sayobotImg"
          class="background-rect"
      />

      <!-- 预览小图：优先官网，失败走 sayo，同时保留懒加载 -->
      <LazyImage
          :class="{ 'is-disabled': disabled }"
          :src="officialThumb"
          :fallback-src="sayobotThumb"
          class="preview-rect"
          title="查看完整背景"
          @click="toggleModal"
      >
       <!-- 试听按钮 -->
       <span
           class="preview-play-btn"
           :class="{ 'is-active': isPreviewOpen }"
           @click.stop.prevent="hasValidSid && !disabled && handlePreviewPlay($event)"
           :aria-expanded="isPreviewOpen"
           :title="hasValidSid ? (disabled ? '谱面已被禁用，无法试听' : (isPreviewOpen ? '收起谱面预览' : `试听 ${parsedData.title || props.sid}`)) : '谱面不可用'"
       >
        <!-- 状态 1: 正在播放中，显示暂停图标 -->
        <svg v-if="isCurrentPlaying" viewBox="0 0 24 24" :fill="statusColor" class="pause-icon">
          <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>
        </svg>

         <!-- 状态 2: 未播放/已暂停，显示播放图标 -->
        <svg v-else viewBox="0 0 24 24" fill="currentColor" class="play-icon">
          <path d="M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z"/>
        </svg>
      </span>
      </LazyImage>

      <span class="text-content">
        <span class="part-a">{{ parsedData.title }}</span>
        <span v-if="alias" class="alias-badge">{{ alias }}</span>
      </span>
      <span class="text-content-2">
        <span class="part-b" v-if="parsedData.artist && parsedData.creator">{{parsedData.artist + ' // ' + parsedData.creator}}</span>
      </span>
      <span class="text-content-3">
        <span v-if="props.difficulties && props.difficulties.length > 0" class="rect-star">
        <span
            v-for="(item, idx) in difficultyItems"
            :key="idx"
            class="star-rect-item"
            :style="{ backgroundColor: item.color }"
            :title="`星数: ${item.star}`"
        ></span>
      </span>
        <span class="part-c" v-if="parsedData.difficulty">
          {{ `[${parsedData.difficulty}]` + (props.other != null && props.other !== '' ? ` (${props.other})` : '') }}
        </span>
      </span>
      <span class="text-content-4">
        <span class="part-d" v-if="parsedData.mode">{{ parsedData.mode }}</span>
      </span>
    </span>
  </a>

  <ClientOnly>
    <Teleport to="body">
      <Transition name="fade">
        <div v-if="isMounted && isModalOpen" class="image-modal-overlay" @click="isModalOpen = false">
          <div class="modal-content"> <img
              :src="fullSrc"
              alt="Preview"
              class="full-image"
              decoding="async"
              @error="handleModalImgError"
          />
            <div class="close-btn" @click="isModalOpen = false">×</div>

            <div v-if="!fullSrc" class="loading-spinner">Loading...</div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </ClientOnly>
</template>

<style scoped>

.data-card-container {
  display: block;
  width: 100%;
  max-width: 900px;
  min-width: 300px;
  aspect-ratio: 900 / 110;
  margin: clamp(8px, 2.222cqw, 20px) auto 0; /* 最底下是 0 */
  text-decoration: none !important;
  /* 移到最外层 */
  border-radius: clamp(8px, 2.222cqw, 20px);
  overflow: hidden;
  container-type: inline-size;

  /* 参数含义：水平偏移(10px) 垂直偏移(10px) 模糊半径(20px) 阴影扩散(0) 颜色(透明黑) */
  box-shadow: 5px 5px 10px rgba(0, 0, 0, 0.4);

  /* 为了让阴影在悬停时更有活力，也可以增加过渡 */
  transition: transform 0.3s ease, box-shadow 0.3s ease;

  /* 告诉浏览器：不在视口内时，跳过布局与渲染计算 */
  content-visibility: auto;
  /* 预估一个卡片的高度，防止滚动条抖动（根据你的 aspect-ratio 或实际高度调整） */
  contain-intrinsic-size: auto 110px;
}

/* 点击瞬间：缩小 */
.data-card-container:active {
  transform: scale(0.99);
  transition: transform 0.1s cubic-bezier(0.2, 0.8, 0.2, 1);
}

/* 给背景图增加过渡 */
.background-rect, .preview-rect {
  transition: filter 0.3s ease, transform 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
}

/* 悬停时：背景变暗 + 图片微扩 */
.data-card-container:hover .background-rect {
  filter: brightness(0.6) contrast(1.1);
}

/* 悬停时：预览图边缘发光 */
.data-card-container:hover .preview-rect {
  filter: saturate(1.4) drop-shadow(0 2px 8px rgba(0, 0, 0, 0.2));
  transition: filter 0.3s ease;
}

.data-card-container:hover .color-rect {
  filter: brightness(1.1) contrast(1.1);
}

.data-card-container:hover .id-badge {
  filter: brightness(1.1) contrast(1.1);
}

.data-card-container:hover .star-badge {
  filter: brightness(1.1) contrast(1.1);
}

.card-canvas {
  display: block;
  position: relative;
  width: 100%;
  height: 100%;
  background: #2a2226;
}

/* 颜色矩形 */
.color-rect {
  display: block;
  position: absolute;
  left: 0;
  top: 0;
  width: 21.77%;
  height: 100%;
  border-radius: clamp(8px, 2.222cqw, 20px);
  z-index: 1;
}

/* 底板矩形: x=176, width=724 -> left: (176/900)*100%, width: (724/900)*100% */
.background-rect {
  display: block;
  position: absolute;
  left: 14.889%;
  top: 0;
  width: 85.111%;
  height: 100%;
  border-radius: clamp(8px, 2.222cqw, 20px);
  background-size: cover;
  background-position: center;
  opacity: 0.2;
  z-index: 2;
}

.preview-rect {
  position: absolute;
  left: 2.22%;
  top: 0;
  width: 19.55%;
  height: 100%;
  display: flex;
  background-size: cover;
  background-position: center;
  border-radius: clamp(8px, 2.222cqw, 20px);
  z-index: 3;
}

.star-badge {
  position: absolute;
  top: 1cqw;
  left: 3.444cqw; /* 层级变了，原来是 1cqw */

  background: rgba(0, 0, 0, 0.65); /* 半透明黑色背景 */
  color: #fff;
  font-family: "Torus Bold", "Torus SemiBold", sans-serif;
  font-size: 2cqw;

  /* 基础形状 */
  padding: 0.1cqw 1cqw 0.4cqw 1cqw;
  border-radius: 2cqw;

  /* 视觉层叠 */
  z-index: 5;
  pointer-events: none;

  /* 阴影：增加立体感，确保在亮色背景下也能看清 */
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.3);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);

  /* 对齐 */
  display: flex;
  align-items: center;
  gap: 2px;
}

.id-badge {
  position: absolute;
  bottom: 1cqw;
  left: 3.444cqw; /* 层级变了，原来是 1cqw */

  background: rgba(0, 0, 0, 0.65); /* 半透明黑色背景 */
  color: #fff;
  font-family: "Torus Bold", "Torus SemiBold", sans-serif;
  font-size: 2cqw;

  /* 基础形状 */
  padding: 0.1cqw 1cqw 0.4cqw 1cqw;
  border-radius: 2cqw;

  /* 视觉层叠 */
  z-index: 5;
  pointer-events: none;

  /* 阴影：增加立体感，确保在亮色背景下也能看清 */
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.3);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);

  /* 对齐 */
  display: flex;
  align-items: center;
  gap: 2px;
}

@container (min-width: 0px) {
  .text-content {
    position: absolute;
    left: 23.55%;
    top: 0;
    width: 60%;
    z-index: 4;
    height: 5cqw;

    /* 改用 Flex 布局实现自动挤压效果 */
    display: flex;
    align-items: center;
    gap: 0.8cqw; /* 标题与别名之间的间距 */
  }

  .part-a {
    /* 原 text-content 的字体样式移到这里 */
    font-family: "Torus SemiBold", "Alibaba PuHuiTi Regular", sans-serif;
    font-size: 3.5cqw;
    line-height: 1.1;
    color: #ffffff;
    text-shadow: 0 2px 10px rgba(0,0,0,0.8);

    /* 溢出挤压核心逻辑 */
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 1; /* 允许在空间不足时被挤压缩小 */
  }

  .alias-badge {
    flex-shrink: 0; /* 保持自身宽度，绝不被挤压 */
    font-family: "Torus SemiBold", "Alibaba PuHuiTi Regular", sans-serif;
    font-size: 2cqw;
    font-style: italic;
    color: #aaa;
    text-shadow: 0 1px 1px rgba(0, 0, 0, 0.5);
    /* 视觉微调，使其和文字基线对齐更和谐 */
    transform: translateY(0.6cqw);
  }

  .text-content-2 {
    position: absolute;
    left: 23.55%;
    top: 5.1cqw;

    width: 62%;
    z-index: 4;

    font-family: "Torus SemiBold", "Alibaba PuHuiTi Regular", sans-serif;
    font-size: 2.5cqw;
    line-height: 1;
    color: #aaaaaa;
    text-shadow: 0 2px 10px rgba(0,0,0,0.8);

    height: 3cqw;

    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .text-content-3 {
    position: absolute;
    left: 23.55%;
    top: 8.4cqw;

    width: 62%;
    z-index: 4;

    font-family: "Torus SemiBold", "Torus SemiBold", sans-serif;
    font-size: 2.5cqw;
    line-height: 1;
    color: #aaaaaa;
    text-shadow: 0 2px 10px rgba(0,0,0,0.8);

    height: 3cqw;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

.text-content-4 {
  text-align: right;

  position: absolute;
  right: 1.67%;
  top: 8.4cqw;

  width: auto;
  white-space: nowrap;
  overflow: visible;
  z-index: 4;

  font-family: "Torus SemiBold", "Alibaba PuHuiTi Regular", sans-serif;
  font-size: 2.5cqw;
  line-height: 1;
  color: #aaaaaa;
  text-shadow: 0 2px 10px rgba(0,0,0,0.8);
}

.data-card-container {
  container-type: inline-size;
}

/* 鼠标悬停在预览图上显示手型，暗示可点 */
.preview-rect {
  cursor: zoom-in;
}

/* 遮罩层 */
.image-modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  background: rgba(0, 0, 0, 0.85);
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 9999;
  cursor: zoom-out;
  backdrop-filter: blur(8px); /* 磨砂玻璃效果 */
}

.modal-content {
  position: relative;
  max-width: 90%;
  max-height: 90%;
}

.full-image {
  display: block;
  max-width: 90vw;
  max-height: 90vh;
  border-radius: 12px;
  box-shadow: 0 0 30px rgba(0,0,0,0.5);
  /* 进阶：防止图片被拖拽 */
  user-select: none;
  -webkit-user-drag: none;
}

.close-btn {
  position: absolute;
  top: -1cqw;
  right: -2.5cqw;
  color: white;
  font-size: 40px;
  cursor: pointer;
  align-content: baseline;
  z-index: 10001;
}

.close-btn:hover {
  scale: 1.4;
}

/* 新增：下载按钮组容器 */
.download-group {
  position: absolute;
  top: 1.2cqw;
  right: 1.2cqw;
  display: flex;
  align-items: flex-start; /* 顶部对齐 */
  gap: 0.8cqw; /* Mods 矩形与下载按钮间距，和按钮内部间距完全一致 */
  z-index: 15;
}

/* 下载图标 */
.download-icon {
  position: relative;
  /* 语法：clamp(最小值, 首选值, 最大值) */
  width: clamp(25px, 4.444cqw, 60px);
  height: clamp(25px, 4.444cqw, 60px);

  /* 圆角也需要相应固定，防止变成奇怪的形状 */
  border-radius: clamp(8px, 1.667cqw, 15px);
  display: flex;
  justify-content: center;
  align-items: center;
  background: rgba(0, 0, 0, 0.4);
  color: white;
  cursor: pointer;
  transition: all 0.2s ease;
  backdrop-filter: blur(4px);
}

.download-icon::after {
  content: '';
  position: absolute;
  top: -5px;  /* 向四周延伸 10px 的感应范围 */
  bottom: -5px;
  left: -5px;
  right: -5px;
  /* background: rgba(255,0,0,0.3); 调试时可以打开看热区范围 */
}

.download-icon:hover {
  background: rgba(255, 255, 255, 0.2);
  color: #ffcc22;
  transform: translateY(-1px); /* 微小的向上浮动效果 */
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.3);
}

.download-icon svg {
  width: 60%; /* 稍微缩小图标比例，看起来更精致 */
  height: 60%;
  /* 增加一个小阴影让图标在浅色背景图上更清晰 */
  filter: drop-shadow(0 2px 2px rgba(0, 0, 0, 0.3));
}

.modal-content {
  position: relative;
  min-width: 128px;
  min-height: 72px;
  background: rgba(255, 255, 255, 0.05); /* 占位背景 */
  display: flex;
  justify-content: center;
  align-items: center;
}

/* 新增：色块容器 */
.rect-star {
  display: flex;
  flex-wrap: nowrap;
  gap: 0.4cqw;        /* 色块之间的间距 */
  height: 100%;
  align-items: center;
  overflow: hidden;   /* 防止星数过多撑开容器 */
}

/* 新增：单个小圆角矩形样式 */
.star-rect-item {
  display: inline-block;
  width: 1.4cqw;      /* 宽度 */
  height: 2.4cqw;     /* 高度 */
  border-radius: 0.7cqw; /* 圆角 */
  flex-shrink: 0;     /* 禁止缩放 */
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
  transition: transform 0.2s ease;
}

.star-rect-item:hover {
  transform: scale(1.2) translateY(-1px);
  z-index: 10;
}

/* 无法下图 */

.preview-rect.is-disabled {
  filter: brightness(0.4)
}

.data-card-container:hover .preview-rect.is-disabled {
  filter: brightness(0.2) !important;
  transform: none !important; /* 取消放大效果 */
  box-shadow: none !important; /* 取消发光效果 */
}

.is-disabled {
  cursor: default;
}

/* 3. 嵌套动画：当父级 .fade 激活时，内部的 .modal-content 执行缩放 */
.fade-enter-active .modal-content {
  transition: transform 0.4s cubic-bezier(0.34, 1.56, 0.64, 1); /* 带一点回弹效果 */
}

.fade-leave-active .modal-content {
  transition: transform 0.2s ease-in;
}

.fade-enter-from .modal-content,
.fade-leave-to .modal-content {
  transform: scale(0.9) translateY(20px);
}

/* --- Mods 右对齐容器 --- */
.mods-box {
  position: relative;
  box-sizing: border-box;
  flex-shrink: 0;

  height: clamp(25px, 4.444cqw, 60px);
  width: clamp(30px, 5cqw, 68px);

  /* 右侧与下载按钮保持适当间距，无需向右预留伸展边距 */
  margin-right: 0.4cqw;
  display: inline-flex;
  align-items: center;

  background: transparent;
  border: none;
  padding: 0;
}

/* --- 单个 Mod 扑克牌（右对齐定位） --- */
.mod-badge {
  position: absolute;
  top: 0;
  box-sizing: border-box;

  display: inline-flex;
  align-items: center;
  justify-content: center;

  height: clamp(25px, 4.444cqw, 60px);
  width: clamp(30px, 5cqw, 68px);

  border-radius: clamp(8px, 1.667cqw, 15px);
  border: 1px solid rgba(255, 255, 255, 0.25);

  font-family: "Torus Bold", "Torus SemiBold", "Alibaba PuHuiTi Regular", sans-serif;
  font-size: clamp(13px, 2.3cqw, 23px);
  font-weight: 900;
  line-height: 1;

  /* 改为左侧阴影，配合向左叠放效果 */
  box-shadow: -3px 2px 8px rgba(0, 0, 0, 0.45);
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);

  cursor: help;
  user-select: none;
  white-space: nowrap;
  /* 只过渡真正会变化的属性，避免 transition: all 带来的额外样式比对 */
  transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1), filter 0.2s ease, box-shadow 0.2s ease;
}

.mods-box:hover .mod-badge {
  filter: brightness(1.08);
}

/* 单个 Hover：保持右对齐原位向上弹起，放大置顶 */
.mod-badge:hover {
  z-index: 100 !important;
  transform: translateY(-4px) scale(1.08);
  box-shadow: -4px 6px 14px rgba(0, 0, 0, 0.6);
  filter: brightness(1.2) !important;
}

/* 试听按钮样式 */
.preview-play-btn {
  position: absolute;
  /* 减去 preview-rect 的 left 偏移后，完美契合 id-badge 的实际相对边距 */
  right: 1.224cqw;
  bottom: 1cqw;

  /* 直径等同于 id-badge 的高度 */
  width: clamp(20px, 3.5cqw, 60px);
  height: clamp(20px, 3.5cqw, 60px);
  border-radius: 50%; /* 圆形 */

  display: flex;
  justify-content: center;
  align-items: center;

  background: rgba(0, 0, 0, 0.5);
  color: #ffffff;
  cursor: pointer;
  z-index: 6;
  backdrop-filter: blur(4px);
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.3);
  transition: all 0.2s ease;
}

/* 扩展手势点击感应区 */
.preview-play-btn::after {
  content: '';
  position: absolute;
  top: -5px;
  bottom: -5px;
  left: -5px;
  right: -5px;
}

/* Hover 与点击状态 */
.preview-play-btn:hover {
  background: rgba(255, 255, 255, 0.25);
  color: #ffcc22;
  transform: scale(1.1);
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.4);
}

.preview-play-btn:active {
  transform: scale(0.95);
}

/* 预览面板打开时高亮播放键 */
.preview-play-btn.is-active {
  background: rgba(255, 102, 170, 0.85);
  color: #ffffff;
  box-shadow: 0 0 0 2px rgba(255, 102, 170, 0.25), 0 4px 12px rgba(0, 0, 0, 0.4);
}

.preview-play-btn.is-active:hover {
  background: rgba(255, 102, 170, 1);
  color: #ffffff;
}

/* SVG 播放图标微调居中 */
.preview-play-btn svg {
  width: 68%;
  height: 68%;

  margin-left: 0;

  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4));
}

/* 试听按钮禁用样式 */
.preview-play-btn.is-disabled {
  cursor: not-allowed;
  opacity: 0.4;
  pointer-events: auto; /* 确保 hover 时能看到 not-allowed 鼠标指针和 title 提示 */
}

/* 禁用状态下取消 Hover 放大与颜色改变等交互效果 */
.preview-play-btn.is-disabled:hover {
  background: rgba(0, 0, 0, 0.5);
  color: #ffffff;
  transform: none;
  box-shadow: 0 2px 5px rgba(0, 0, 0, 0.3);
}

.preview-play-btn.is-disabled:active {
  transform: none;
}

</style>