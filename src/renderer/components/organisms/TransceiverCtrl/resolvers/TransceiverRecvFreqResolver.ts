import Constant from "@/common/Constant.js";
import type { DownlinkType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import type { ApiResponse } from "@/common/types/types.js";
import TransceiverUtil from "@/common/util/TransceiverUtil.js";
import I18nUtil from "@/renderer/common/util/I18nUtil.js";
import TransceiverDopplerCalc from "@/renderer/components/organisms/TransceiverCtrl/calculators/TransceiverDopplerCalc.js";
import type TransceiverBaseFreqMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBaseFreqMgr.js";
import TransceiverBeaconMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBeaconMgr.js";
import TransceiverTrackingSession from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTrackingSession.js";
import type { useStoreAutoState } from "@/renderer/store/useStoreAutoState.js";
import AppRendererLogger from "@/renderer/util/AppRendererLogger.js";
import emitter from "@/renderer/util/EventBus.js";
import type { Ref } from "vue";

/**
 * 無線機からの周波数受信時の画面状態
 */
export interface RecvFreqResolverState {
  /** ダウンリンク周波数 */
  rxFrequency: Ref<string>;
  /** サテライトモード（未設定／SATELLITE／SPLIT） */
  satelliteMode: Ref<string>;
  /** Tx周波数補正値 */
  txFrequencyAdjustment: Ref<string>;
  /** Rx周波数補正値 */
  rxFrequencyAdjustment: Ref<string>;
  /** Tx基準周波数 */
  txBaseFreq: Ref<number>;
  /** Rx基準周波数 */
  rxBaseFreq: Ref<number>;
  /** ビーコンモードフラグ */
  isBeaconMode: Ref<boolean>;
}

/**
 * 無線機から受信した周波数を画面状態と基準周波数へ反映するクラス
 */
export default class TransceiverRecvFreqResolver {
  // ドップラーシフト計算用インスタンス
  private dopplerCalc: TransceiverDopplerCalc;

  /**
   * @param state - 画面状態のRef群
   * @param autoStore - AutoモードのON/OFF管理ストア
   * @param baseFreqMgr - 基準周波数（補正値なし）管理
   * @param currentDate - 現在日時
   * @param getAutoTrackingIntervalMsec - 自動追尾更新間隔を返す関数
   * @param calcBaseFreqWithAdjust - 補正値反映後の基準周波数算出関数
   * @param getBaseFreqSum - 補正値反映後の基準周波数和を返す関数
   * @param beaconMgr - Beacon ON 前の状態とビーコンのRx基準周波数の管理
   * @param trackingSession - 追尾の有効期間の管理
   */
  public constructor(
    private state: RecvFreqResolverState,
    private autoStore: ReturnType<typeof useStoreAutoState>,
    private baseFreqMgr: TransceiverBaseFreqMgr,
    private currentDate: Ref<Date>,
    private getAutoTrackingIntervalMsec: () => number,
    private calcBaseFreqWithAdjust: () => void,
    private getBaseFreqSum: () => number,
    private beaconMgr: TransceiverBeaconMgr = new TransceiverBeaconMgr(),
    private trackingSession: TransceiverTrackingSession = new TransceiverTrackingSession()
  ) {
    this.dopplerCalc = new TransceiverDopplerCalc();
  }

  /**
   * 無線機から受信した周波数を反映する
   * @param res 無線機からの受信結果
   * @param isRecvProcSkip 受信処理をスキップするか（Auto開始処理中はtrue）。受信失敗の通知は、スキップ中も表示する
   */
  public async applyFromTransceiver(
    res: ApiResponse<UplinkType | DownlinkType>,
    isRecvProcSkip: boolean = false
  ): Promise<void> {
    if (!res.status) {
      emitter.emit(Constant.GlobalEvent.NOTICE_ERR, I18nUtil.getMsg(res.message));
      return;
    }

    // MEMO: Auto開始処理中は、サテライトモードの切替で読み取られた無線機の周波数が、衛星設定の周波数の設定後に届く場合がある。
    //       反映すると、衛星設定の周波数が無線機の元の値に戻ってしまうため、無視する。
    if (isRecvProcSkip) {
      return;
    }

    const freqData = res.data;
    if (!freqData) {
      return;
    }

    if ("uplinkHz" in freqData && freqData.uplinkHz != null) {
      this.discardTxFromTransceiver();
      return;
    }

    if ("downlinkHz" in freqData && freqData.downlinkHz != null) {
      await this.applyRxFromTransceiver(freqData.downlinkHz);
    }
  }

  /**
   * 無線機から受信したTx周波数は、モードにかかわらず取り込まない
   * Tx周波数の同期はRST→無線機の一方向のみとするため、RST側の値を常に正とする
   */
  private discardTxFromTransceiver(): void {
    AppRendererLogger.debug("Tx周波数の無線機→RST反映は行わない。無線機からのTX周波数通知を破棄します。");
  }

  /**
   * 無線機から受信したRx周波数を反映する
   */
  private async applyRxFromTransceiver(recvRxFreq: number): Promise<void> {
    AppRendererLogger.debug(`Rx周波数（無線機→RST） ${recvRxFreq}`);

    const recvRxFreqFmt = TransceiverUtil.formatWithDot(recvRxFreq);
    if (this.state.rxFrequency.value === recvRxFreqFmt) {
      this.logSkipBaseFreqUpdate();
      return;
    }

    this.state.rxFrequency.value = recvRxFreqFmt;

    // AutoOff時は基準周波数を再算出しない
    if (!this.autoStore.tranceiverAuto) {
      return;
    }

    // ビーコン中は、ビーコンのRx基準周波数のみ更新する
    // MEMO: ビーコンは送受信周波数の和（Sum）の関係にないため、通常の基準周波数（Tx側を含む）は再算出しない
    if (this.state.isBeaconMode.value) {
      await this.applyBeaconRxFromTransceiver(recvRxFreq);
      return;
    }

    // SPLIT中は、Rxの基準周波数のみ更新し、Txは連動させない
    if (this.state.satelliteMode.value === Constant.Transceiver.SatelliteMode.SPLIT) {
      await this.applySplitRxFromTransceiver(recvRxFreq);
      return;
    }

    const isActive = this.trackingSession.capture();
    const adjustRxFreq = TransceiverUtil.parseNumber(this.state.rxFrequencyAdjustment.value);
    const { plainRxBaseFreq, plainTxBaseFreq } = this.baseFreqMgr.getPlainBaseFreqs();
    const { newRxBaseFreq, newTxBaseFreq } = await this.dopplerCalc.calcBaseFreqByShiftedRxFreq(
      plainRxBaseFreq,
      plainTxBaseFreq,
      adjustRxFreq,
      recvRxFreq,
      this.currentDate.value,
      this.getAutoTrackingIntervalMsec()
    );
    // 計算を待つ間に追尾が停止、再開された場合は、新しい基準周波数を古い結果で上書きしない
    if (!isActive()) {
      return;
    }

    this.baseFreqMgr.setPlainBaseFreqs(newRxBaseFreq, newTxBaseFreq);

    this.calcBaseFreqWithAdjust();
    this.logUpdatedBaseFreq();
  }

  /**
   * SPLIT中に無線機から受信したRx周波数から、Rx基準周波数のみを再算出する
   * MEMO: SPLITの上りと下りは独立した周波数で、送受信周波数の和（Sum）の関係にないため、Txの基準周波数は変えない
   * @param recvRxFreq 無線機から受信したRx周波数（補正値・ドップラーシフト適用済み）
   */
  private async applySplitRxFromTransceiver(recvRxFreq: number): Promise<void> {
    const isActive = this.trackingSession.capture();
    const newRxBaseFreq = await this.dopplerCalc.calcRxBaseFreqByShiftedRxFreq(
      recvRxFreq,
      this.currentDate.value,
      this.getAutoTrackingIntervalMsec()
    );
    if (newRxBaseFreq === null || !isActive()) {
      return;
    }

    // 画面のホイール操作によるTxの調整は txBaseFreq にのみ反映されるため、Txは画面の基準周波数から補正値を除いて求める
    const adjustRxFreq = TransceiverUtil.parseNumber(this.state.rxFrequencyAdjustment.value);
    const adjustTxFreq = TransceiverUtil.parseNumber(this.state.txFrequencyAdjustment.value);
    this.baseFreqMgr.setPlainBaseFreqs(newRxBaseFreq - adjustRxFreq, this.state.txBaseFreq.value - adjustTxFreq);

    this.calcBaseFreqWithAdjust();
    this.logUpdatedBaseFreq();
  }

  /**
   * 無線機から受信したRx周波数から、ビーコンのRx基準周波数を再算出する
   * @param recvRxFreq 無線機から受信したRx周波数（ドップラーシフト適用済み）
   */
  private async applyBeaconRxFromTransceiver(recvRxFreq: number): Promise<void> {
    const isActive = this.trackingSession.capture();
    const newBeaconRxBaseFreq = await this.dopplerCalc.calcRxBaseFreqByShiftedRxFreq(
      recvRxFreq,
      this.currentDate.value,
      this.getAutoTrackingIntervalMsec()
    );
    if (newBeaconRxBaseFreq === null || !isActive()) {
      return;
    }

    this.beaconMgr.setBeaconRxBaseFreq(newBeaconRxBaseFreq);
    AppRendererLogger.debug(`ビーコンのRx基準周波数（更新） ${newBeaconRxBaseFreq}`);
  }

  /**
   * 基準周波数更新をスキップした理由をログ出力する
   */
  private logSkipBaseFreqUpdate(): void {
    AppRendererLogger.debug("RSTのRx周波数と同一のため基準周波数の更新をスキップします。");
    AppRendererLogger.debug(
      `基準周波数 Rx:${this.state.rxBaseFreq.value} Tx:${this.state.txBaseFreq.value} Sum:${this.getBaseFreqSum()}`
    );
  }

  /**
   * 基準周波数更新後の値をログ出力する
   */
  private logUpdatedBaseFreq(): void {
    const plainBaseFreqs = this.baseFreqMgr.getPlainBaseFreqs();

    AppRendererLogger.debug(
      `基準周波数（更新） Rx:${this.state.rxBaseFreq.value} Tx:${this.state.txBaseFreq.value} Sum:${this.getBaseFreqSum()}`
    );
    AppRendererLogger.debug(
      `補正なし Rx:${plainBaseFreqs.plainRxBaseFreq} Tx:${plainBaseFreqs.plainTxBaseFreq}` +
        ` Sum:${plainBaseFreqs.plainRxBaseFreq + plainBaseFreqs.plainTxBaseFreq}`
    );
  }
}
