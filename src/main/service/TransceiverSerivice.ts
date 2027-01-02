import CommonUtil from "@/common/CommonUtil.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import type { AppConfigTransceiver } from "@/common/model/AppConfigModel.js";
import type { DownlinkType, SatelliteModeType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import { ApiResponse } from "@/common/types/types.js";
import { getMainWindow } from "@/main/main.js";
import type TransceiverControllerBase from "@/main/service/transceiver/controller/TransceiverControllerBase.js";
import TransceiverControllerFactory from "@/main/service/transceiver/controller/TransceiverControllerFactory.js";
import { AppConfigUtil } from "@/main/util/AppConfigUtil.js";

/**
 * 無線機サービス
 * 例外的にシングルトンです。
 */
export default class TransceiverService {
  // シングルトンインスタンス
  private static instance: TransceiverService;

  // 現在の無線機コントローラ
  private controller: TransceiverControllerBase | null = null;

  /**
   * シングルトンのため、コンストラクタは隠蔽
   */
  private constructor() {}

  /**
   * シングルトンインタンスを返す
   * @returns
   */
  public static getInstance() {
    // 複数スレッドでの同時呼び出しは考慮しない
    // memo: 初回呼び出しはアプリ起動時の想定。単一スレッドからの呼び出しとなるため考慮不要
    if (!TransceiverService.instance) {
      TransceiverService.instance = new TransceiverService();
    }
    return TransceiverService.instance;
  }

  /**
   * 最新の設定ファイルをもとに起動処理などを行う
   * @param reqTransceiverConfig 無線機設定（テストモード向け。省略時はAppConfigの設定値を参照数する）
   */
  public async restart(reqTransceiverConfig: AppConfigTransceiver | null = null): Promise<ApiResponse<void>> {
    let transceiverConfig;

    // 引数で無線機設定が指定されている場合は、その設定を使用
    // memo: 無線機設定画面のテストモード向け
    if (reqTransceiverConfig) {
      transceiverConfig = reqTransceiverConfig;
    } else {
      // 引数で無線機設定が指定されいない場合は、AppConfigで設定されている無線機設定を使用する
      transceiverConfig = AppConfigUtil.getConfig().transceiver;

      // 無線機が未設定の場合は何もしない
      if (CommonUtil.isEmpty(transceiverConfig.makerId)) {
        return new ApiResponse();
      }
    }

    // 無線機を変更する
    await this.changeDevice(transceiverConfig);

    if (!this.controller) {
      return new ApiResponse(false, I18nMsgs.SYSTEM_UNEXPECTED_ERROR);
    }

    this.controller.setFrequencyCallback(this.onChangeTransceiverFrequency);
    this.controller.setModeCallback(this.onChangeTransceiverMode);
    this.controller.setIsDopplerShiftWaitingCallback(this.dopplerShiftWaitingCallback);
    return await this.controller.start();
  }

  /**
   * 無線機の接続を終了する
   */
  public async stop() {
    if (!this.controller) {
      return;
    }
    await this.controller.stop();
  }

  /**
   * 無線機関係・AutoOn時の初期処理
   */
  public async initAutoOn(txFreqHz: number, rxFreqHz: number, txMode: string, rxMode: string, toneHz: number | null) {
    if (!this.controller) {
      return;
    }

    // AutoOnの初期処理を実行する
    await this.controller.initAutoOn(txFreqHz, rxFreqHz, txMode, rxMode, toneHz);
  }

  /**
   * 無線機関係・AutoOff
   */
  public async autoOff() {
    if (!this.controller) {
      return;
    }

    await this.controller.autoOff();
  }

  /**
   * 無線機を変更する
   * @param transceiverConfig 無線機設定
   */
  public async changeDevice(transceiverConfig: AppConfigTransceiver) {
    // デバイスの切断、コールバックの解除
    await this.resetDevice();

    // コントローラを設定し直す
    this.controller = await TransceiverControllerFactory.getController(transceiverConfig);
  }

  /**
   * 無線機周波数の変更イベントを設定する
   * @param this 疑似引数
   */
  private onChangeTransceiverFrequency(this: void, res: ApiResponse<UplinkType | DownlinkType>) {
    getMainWindow().webContents.send("onChangeTransceiverFrequency", res);
  }

  /**
   * 無線機モードの変更イベントを設定する
   * @param this 疑似引数
   */
  private onChangeTransceiverMode(this: void, res: ApiResponse<UplinkType | DownlinkType>) {
    getMainWindow().webContents.send("onChangeTransceiverMode", res);
  }

  /**
   * 無線機の周波数の変動コールバックを設定する
   */
  public setFrequencyCallback(callback: (res: ApiResponse<UplinkType | DownlinkType>) => void) {
    if (!this.isReady()) {
      return;
    }

    this.controller?.setFrequencyCallback(callback);
  }

  /**
   * 無線機の運用モードの変動コールバックを設定する
   */
  public setModeCallback(callback: (res: ApiResponse<UplinkType | DownlinkType>) => void) {
    if (!this.isReady()) {
      return;
    }

    this.controller?.setModeCallback(callback);
  }

  /**
   * ドップラーシフト待機イベントを設定する
   * @param this 疑似引数
   */
  private dopplerShiftWaitingCallback(this: void, res: ApiResponse<boolean>) {
    getMainWindow().webContents.send("dopplerShiftWaitingCallback", res);
  }

  /**
   * 無線機からの周波数データ(トランシーブ)受信があった場合はドップラーシフトを待機するコールバックを設定する
   */
  public setIsDopplerShiftWaitingCallback(callback: (res: ApiResponse<boolean>) => void) {
    if (!this.isReady()) {
      return;
    }

    this.controller?.setIsDopplerShiftWaitingCallback(callback);
  }

  /**
   * 無線機機器の制御を解除する
   */
  public async resetDevice() {
    if (!this.isReady()) {
      return;
    }

    // memo: 停止時の処理（SPLITのOffなど）は、無線機の応答の受信にコールバックの設定が必要なため、コールバックの解除は停止の後に行う
    try {
      await this.controller?.stop();
    } finally {
      this.controller?.unsetCallback();
    }
  }

  /**
   * 無線機周波数を変更する
   * @param {(UplinkType | DownlinkType)} frequencyModel 周波数設定
   * @param {boolean} isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public async setTransceiverFrequency(frequencyModel: UplinkType | DownlinkType, isForce: boolean = false) {
    if (!this.isReady()) {
      return;
    }

    await this.controller?.setFreq(frequencyModel, isForce);
  }

  /**
   * 無線機モードを変更する
   * @param {(UplinkType | DownlinkType)} modeModel 運用モード設定
   */
  public async setTransceiverMode(modeModel: UplinkType | DownlinkType) {
    if (!this.isReady()) {
      return;
    }

    await this.controller?.setMode(modeModel);
  }

  /**
   * サテライトモードを変更する
   * @param {SatelliteModeType} satelliteMode サテライトモード（未設定／SATELLITE／SPLIT）
   */
  public async setSatelliteMode(satelliteMode: SatelliteModeType): Promise<boolean> {
    if (!this.isReady()) {
      return false;
    }

    return await this.controller!.setSatelliteMode(satelliteMode);
  }

  /**
   * 無線機制御が可能な状態か判定する
   */
  private isReady(): boolean {
    // TransceiverControllerが設定されているか？
    if (!this.controller) {
      return false;
    }

    // 無線機コントローラが準備完了か？
    return this.controller.isReady();
  }

  /**
   * 無線機制御が可能な状態か判定する
   */
  public isTransceiverReady(): Promise<ApiResponse<boolean>> {
    return Promise.resolve(new ApiResponse(this.isReady()));
  }
}
