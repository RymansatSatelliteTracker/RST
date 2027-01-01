<template>
  <div class="container no-page-vertical-scroll">
    <FrequencyEditor v-model:is-show="showFrequencyEditor" />

    <div class="menu_area">
      <Menu />
    </div>

    <!-- 左側 -->
    <div class="main_left">
      <!-- ヘッダ部 -->
      <div class="header_area">
        <span class="main_left_sat_area d-flex">
          <!-- 衛星グループリスト -->
          <SatelliteGroupSelectBox />
          <!-- 衛星リスト -->
          <SatelliteSelectBox />
        </span>

        <!-- AOS/LOS時刻 -->
        <Aos v-if="ommItems.length > 0" class="main_left_aos" :current-date="currentDate" />

        <!-- 時刻 -->
        <NowTime class="main_left_nowtime" :current-date="currentDate" />
      </div>

      <!-- 地図 -->
      <Map class="main_left_map" :current-date="currentDate" />

      <!-- レーダ -->
      <div class="main_left_radar">
        <Radar :current-date="currentDate" />
      </div>

      <!-- AOS/LOS時刻 -->
      <div class="main_left_aoslist">
        <AosList :current-date="currentDate" />
      </div>
    </div>

    <!-- 右側 -->
    <div class="main_right">
      <TransceiverCtrl @date-update="currentDate = $event" />
    </div>
  </div>
</template>

<script setup lang="ts">
import Aos from "@/renderer/components/organisms/Aos/Aos.vue";
import AosList from "@/renderer/components/organisms/AosList/AosList.vue";
import Map from "@/renderer/components/organisms/Map/Map.vue";
import Menu from "@/renderer/components/organisms/Menu/Menu.vue";
import NowTime from "@/renderer/components/organisms/NowTime/NowTime.vue";
import Radar from "@/renderer/components/organisms/Radar/Radar.vue";
import SatelliteGroupSelectBox from "@/renderer/components/organisms/SatelliteGroupSelectBox/SatelliteGroupSelectBox.vue";
import SatelliteSelectBox from "@/renderer/components/organisms/SatelliteSelectBox/SatelliteSelectBox.vue";
import FrequencyEditor from "@/renderer/components/organisms/setting/SatelliteSetting/FrequencyEditor/FrequencyEditor.vue";
import TransceiverCtrl from "@/renderer/components/organisms/TransceiverCtrl/TransceiverCtrl.vue";
import { onMounted, ref } from "vue";
import useHome from "./useHome.js";

// データ
// 各種計算に必要な日時を作成する
const currentDate = ref(new Date());
const showFrequencyEditor = ref(false);

// フック
// 人工衛星のOMM配列を取得する
const { init, ommItems } = useHome();

onMounted(async () => {
  window.rstApi.onOpenFrequencyEditor(() => {
    showFrequencyEditor.value = true;
  });

  await init();
});
</script>

<style lang="scss" scoped>
@use "./Home" as *;
</style>
