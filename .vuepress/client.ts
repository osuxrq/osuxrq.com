import {defineClientConfig} from "@vuepress/client";
import {scaleImage} from "./scripts/image-scale";
import {closeBeatmapPreview} from "./constants/beatmapPreview.js";
import "./styles/index.css";
import Beatmap from './components/Beatmap.vue'
import Score from "./components/Score.vue";
import Player from "./components/Player.vue";
import Pool from "./components/Pool.vue";
import LazyImage from "./components/LazyImage.vue";
import GlobalAudioPlayer from "./components/GlobalAudioPlayer.vue";
import BeatmapPreview from "./components/BeatmapPreview.vue";
import Timeline from "./components/Timeline.vue";
import EasyCard from "./components/EasyCard.vue";
import EasyWallet from "./components/EasyWallet.vue";
import EasyHolder from "./components/EasyHolder.vue";


export default defineClientConfig({

    setup() {

    },

    rootComponents: [
        // 直接传入播放器组件，VuePress 会自动将其挂载为根节点的全局组件
        GlobalAudioPlayer,
        // 谱面试听弹框（整站只挂载一次，由 Beatmap.vue 的播放键控制）
        BeatmapPreview,
    ],

    enhance({app, router, siteData}) {
        router.beforeEach((to) => {
            // console.log('before navigation')
        });

        router.afterEach((to, from) => {
            // 只有真正切换页面时才关闭谱面预览；
            // 滚动时 active-header-links 插件会只改 hash（to.path 不变），
            // 这种情况不能把手上的预览/播放关掉。
            if (!from || to.path !== from.path) {
                closeBeatmapPreview();
            }

            setTimeout(() => {
                scaleImage();
                // console.log('after navigation');
            }, 500); // wait for the page to be fully rendered
        });

        app.component('Beatmap', Beatmap)
        app.component('Score', Score)
        app.component('Player', Player)
        app.component('Pool', Pool)
        app.component('LazyImage', LazyImage)
        app.component('GlobalAudioPlayer', GlobalAudioPlayer)
        app.component('Timeline', Timeline)
        app.component('EasyCard', EasyCard)
        app.component('EasyWallet', EasyWallet)
        app.component('EasyHolder', EasyHolder)
    },
});
