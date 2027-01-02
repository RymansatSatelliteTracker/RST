import type { AppConfigTransceiver } from "@/common/model/AppConfigModel.js";
import type { DownlinkType, SatelliteModeType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import type { ApiResponse } from "@/common/types/types.js";

/**
 * 無線機関係のレンダラ側API
 */
export default class ApiTransceiver {
  /**
   * 無線機の監視を開始する
   * @param reqTransceiverConfig 無線機設定（テストモード向け。省略時はAppConfigの設定値で起動される）
   */
  public static async startCtrl(reqTransceiverConfig: AppConfigTransceiver | null = null): Promise<ApiResponse<void>> {
    return await window.rstApi.startTransceiverCtrl(reqTransceiverConfig);
  }

  /**
   * 無線機の監視を終了する
   */
  public static async stopCtrl(): Promise<void> {
    await window.rstApi.stopTransceiverCtrl();
  }

  /**
   * 無線機との接続が準備完了かどうかを返す
   */
  public static async isReady(): Promise<ApiResponse<boolean>> {
    return await window.rstApi.isTransceiverReady();
  }

  /**
   * AutoOn時の初期処理
   */
  public static async transceiverInitAutoOn(
    txFreqHz: number,
    rxFreqHz: number,
    txMode: string,
    rxMode: string,
    toneHz: number | null
  ): Promise<void> {
    await window.rstApi.transceiverInitAutoOn(txFreqHz, rxFreqHz, txMode, rxMode, toneHz);
  }

  /**
   * AutoOff時の初期処理
   */
  public static async transceiverAutoOff(): Promise<void> {
    await window.rstApi.transceiverAutoOff();
  }

  /**
   * 指定の周波数に変更する
   * @param frequencyModel 周波数設定
   * @param isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public static async setTransceiverFrequency(frequencyModel: UplinkType | DownlinkType, isForce: boolean = false) {
    await window.rstApi.setTransceiverFrequency(frequencyModel, isForce);
  }

  /**
   * 周波数の変更イベント
   */
  public static onChangeTransceiverFrequency(
    callback: (res: ApiResponse<UplinkType | DownlinkType>) => void | Promise<void>
  ) {
    window.rstApi.onChangeTransceiverFrequency(callback);
  }

  /**
   * 指定の運用モードに変更する
   */
  public static async setTransceiverMode(modeModel: UplinkType | DownlinkType) {
    await window.rstApi.setTransceiverMode(modeModel);
  }

  /**
   * 運用モードの変更イベント
   */
  public static onChangeTransceiverMode(callback: (res: ApiResponse<UplinkType | DownlinkType>) => void) {
    window.rstApi.onChangeTransceiverMode(callback);
  }

  /**
   * サテライトモードを変更する
   * @param {SatelliteModeType} satelliteMode サテライトモード（未設定／SATELLITE／SPLIT）
   */
  public static async setSatelliteMode(satelliteMode: SatelliteModeType): Promise<boolean> {
    return await window.rstApi.setSatelliteMode(satelliteMode);
  }

  /**
   * ドップラーシフト待機イベント
   */
  public static dopplerShiftWaitingCallback(callback: (res: ApiResponse<boolean>) => void) {
    window.rstApi.dopplerShiftWaitingCallback(callback);
  }

  /**
   * 無線機周波数保存イベント
   */
  public static onSaveTransceiverFrequency(callback: () => void | Promise<void>) {
    window.rstApi.onSaveTransceiverFrequency(callback);
  }
}
