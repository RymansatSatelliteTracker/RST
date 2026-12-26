import type { Ref } from "vue";
import { onMounted, onUnmounted, ref } from "vue";

/**
 * devicePixelRatioを監視するフック
 * MEMO: 画面ズーム、OSの表示スケール変更、異なるスケールのモニターへのウィンドウ移動で変化する
 * @returns dpr: 現在のdevicePixelRatio
 */
export default function useDevicePixelRatio(): { dpr: Ref<number> } {
  const dpr = ref(window.devicePixelRatio || 1);

  // 現在のdevicePixelRatioのメディアクエリ
  let mediaQuery: MediaQueryList | null = null;

  /**
   * devicePixelRatioの変化を検知する
   * MEMO: メディアクエリは特定の値に対する一致判定のため、変化の都度、新しい値で登録し直す
   */
  function onChange() {
    dpr.value = window.devicePixelRatio || 1;
    register();
  }

  /**
   * 現在のdevicePixelRatioでメディアクエリを登録する
   */
  function register() {
    unregister();
    mediaQuery = window.matchMedia(`(resolution: ${dpr.value}dppx)`);
    mediaQuery.addEventListener("change", onChange);
  }

  /**
   * メディアクエリの登録を解除する
   */
  function unregister() {
    mediaQuery?.removeEventListener("change", onChange);
    mediaQuery = null;
  }

  onMounted(() => {
    // マウントまでに変化している場合もあるため、現在値を取り直す
    dpr.value = window.devicePixelRatio || 1;
    register();
  });

  onUnmounted(() => {
    unregister();
  });

  return { dpr };
}
