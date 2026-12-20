import type { RotatorAzEl } from "@/renderer/types/satellite-type.js";
import type { CenterPosition } from "@/renderer/util/CanvasUtil.js";
import CanvasUtil from "@/renderer/util/CanvasUtil.js";
import type { Ref } from "vue";
import { watch } from "vue";

/**
 * 現在のアンテナ位置をレーダ部に描画する
 * @param canvasCtx canvas
 * @param radarCenter レーダ部の中心
 * @param radarRadius レーダ部の半径
 * @param azimuth 方位
 * @param elevation 仰角
 */
function drawArcToTrackingCanvas(
  canvasCtx: CanvasRenderingContext2D,
  radarCenter: CenterPosition,
  radarRadius: number,
  azimuth: number,
  elevation: number
) {
  canvasCtx.clearRect(0, 0, radarRadius * 2, radarRadius * 2);
  canvasCtx.beginPath();
  canvasCtx.moveTo(radarCenter.x, radarCenter.y);

  const r = radarRadius - (elevation / 90) * radarRadius;
  if (r > 0) {
    canvasCtx.arc(
      radarCenter.x,
      radarCenter.y,
      radarRadius - (elevation / 90) * radarRadius,
      ((azimuth - 90 - 5) * Math.PI) / 180,
      ((azimuth - 90 + 5) * Math.PI) / 180,
      false
    );
  } else {
    // rが負の値になる場合は仰角が90度以上であるため、
    // 1. rの絶対値をとる(Elevation=160の場合、「-40 = 90 - 160」 -> 40)
    // 2. Elevationが裏向きになるため、Azimuthを180度足す
    canvasCtx.arc(
      radarCenter.x,
      radarCenter.y,
      Math.abs(radarRadius - (elevation / 90) * radarRadius),
      ((azimuth - 90 - 5 + 180) * Math.PI) / 180,
      ((azimuth - 90 + 5 + 180) * Math.PI) / 180,
      false
    );
  }

  canvasCtx.fillStyle = "rgba(242,242,242,0.4)";
  canvasCtx.fill();
}

/**
 * アンテナ位置を監視し、レーダ部に描画する
 * @param canvasRef 描画先のcanvas
 * @param radarRadius レーダ部の半径
 * @param radarCenter レーダ部の中心
 * @param position アンテナ位置
 * @param dpr devicePixelRatio
 * @returns
 */
function useDrawAntennaPosition(
  canvasRef: Ref<HTMLCanvasElement | null>,
  radarRadius: number,
  radarCenter: CenterPosition,
  position: Ref<RotatorAzEl | undefined>,
  dpr: Ref<number>
) {
  // アンテナ位置、またはdevicePixelRatioが変化した場合に描画する
  // MEMO: canvasはv-ifでアンテナ位置の取得後に生成されるため、DOM更新後（flush: "post"）に描画する
  watch(
    [position, dpr],
    () => {
      const canvasElem = canvasRef.value;
      if (!canvasElem || !position.value) return;

      const res = CanvasUtil.setupHiDpiCanvas(canvasElem, radarRadius * 2, radarRadius * 2, dpr.value);
      if (!res) return;

      const { az, el } = position.value;
      drawArcToTrackingCanvas(res.context, radarCenter, radarRadius, az, el);
    },
    { flush: "post" }
  );
}

export default useDrawAntennaPosition;
