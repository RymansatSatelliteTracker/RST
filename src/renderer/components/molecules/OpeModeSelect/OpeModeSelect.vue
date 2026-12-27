<!-- 無線機運用モードSelectBox -->
<template>
  <v-select
    v-model="opeMode"
    :items="opeModeItems"
    item-title="title"
    item-value="value"
    no-data-text=""
    density="compact"
    variant="outlined"
    hide-details
    class="selectbox"
  >
    <!-- 選択後の表示は、運用モード名（例：USB-D）とする。機種定義で指定された機種（FT-897）のみ、ラベル（例：USB-D(DIG)）とする -->
    <template #selection="{ item }">
      <span :class="{ ope_mode_label: OpeModeItemsUtil.getSelectionText(currentDevice, item.value) !== item.value }">{{
        OpeModeItemsUtil.getSelectionText(currentDevice, item.value)
      }}</span>
    </template>
  </v-select>
</template>

<script setup lang="ts">
import OpeModeItemsUtil from "@/renderer/common/util/OpeModeItemsUtil.js";
import { computed } from "vue";
import useCurrentTransceiverDevice from "./useCurrentTransceiverDevice.js";

// 選択中の無線機の機種に応じて、選択肢（使用できる運用モード、表示ラベル）を切り替える
// memo: DVは画面上は選択できない。無線機が未設定の場合は、全ての運用モード（DVを除く）を選択できる。
const { currentDevice } = useCurrentTransceiverDevice();
const opeModeItems = computed(() => OpeModeItemsUtil.buildItems(currentDevice.value));
const opeMode = defineModel<string>("opeMode");
</script>

<style lang="scss" scoped>
// 選択後の表示がラベル（例：USB-D(DIG)）の場合に、括弧の前などで折り返さないようにする
.ope_mode_label {
  white-space: nowrap;
}
// 欄の幅が狭い画面（衛星設定ダイアログ）でも、ラベルが欄に収まるように、文字と余白を小さくする
.selectbox {
  container-type: inline-size;
}
@container (max-width: 140px) {
  .ope_mode_label {
    font-size: 12px;
  }
  .selectbox :deep(.v-field:has(.ope_mode_label)) {
    padding-inline-end: 4px;
  }
}
</style>
