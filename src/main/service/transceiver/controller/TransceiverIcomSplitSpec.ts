import Constant from "@/common/Constant.js";

// Tx周波数の送信間引きの閾値（Hz）：SSB、CWなど
const TX_FREQ_THRESHOLD_SSB_HZ = 50;
// Tx周波数の送信間引きの閾値（Hz）：FM系（FM、AM、DV）
const TX_FREQ_THRESHOLD_FM_HZ = 500;

/**
 * ICOM無線機のSPLITの機種ごとの仕様
 */
export type IcomSplitSpec = {
  /**
   * 選択していないVFO（VFO B）の周波数・運用モードを、VFOを切り替えずに設定できるか（25 01、26 01）
   * falseの機種は、VFO Bを選択して設定し、VFO Aに戻す。
   */
  canWriteUnselectedVfo: boolean;
};

/**
 * 指定の機種のSPLITの仕様を返す
 * @param transceiverId 機種ID（ICOMのもの）
 * @returns SPLITに対応していない機種の場合はnull
 */
export function getIcomSplitSpec(transceiverId: string): IcomSplitSpec | null {
  switch (transceiverId) {
    case Constant.Transceiver.TransceiverId.ICOM_IC9700:
      return { canWriteUnselectedVfo: true };
    case Constant.Transceiver.TransceiverId.ICOM_IC9100:
      return { canWriteUnselectedVfo: false };
    // IC-910（送信状態の取得コマンドがない）、ID-52（同様の制御を確認できていない）は対象外
    default:
      return null;
  }
}

/**
 * Tx周波数を無線機へ送信する最小の変化量（Hz）を返す
 * VFOを切り替えて設定する機種は、切り替えの間、受信がTx周波数に移るため、細かな変化は送信しない。
 * @param opeMode Txの運用モード（CI-Vの値）
 * @returns 前回送信した値との差がこれ未満の場合は送信しない（0は毎回送信）
 */
export function getIcomSplitTxThresholdHz(spec: IcomSplitSpec, opeMode: string): number {
  if (spec.canWriteUnselectedVfo) {
    return 0;
  }

  switch (opeMode) {
    // AM、FM、DV
    case "02":
    case "05":
    case "17":
      return TX_FREQ_THRESHOLD_FM_HZ;
    default:
      return TX_FREQ_THRESHOLD_SSB_HZ;
  }
}
