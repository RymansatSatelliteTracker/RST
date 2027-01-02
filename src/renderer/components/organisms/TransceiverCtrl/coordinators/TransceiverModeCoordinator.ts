import CommonUtil from "@/common/CommonUtil.js";
import Constant from "@/common/Constant.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import type { AppConfigModel } from "@/common/model/AppConfigModel.js";
import type { SatelliteModeType } from "@/common/types/satelliteSettingTypes.js";
import type { I18nMsgItem } from "@/common/types/types.js";
import TransceiverUtil from "@/common/util/TransceiverUtil.js";
import ApiAppConfig from "@/renderer/api/ApiAppConfig.js";
import ApiTransceiver from "@/renderer/api/ApiTransceiver.js";
import I18nUtil from "@/renderer/common/util/I18nUtil.js";
import type TransceiverBaseFreqMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBaseFreqMgr.js";
import TransceiverTrackingSession from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTrackingSession.js";
import type TransceiverModeSettingResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
import type { ModeResolvedState } from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import type { useStoreAutoState } from "@/renderer/store/useStoreAutoState.js";
import AppRendererLogger from "@/renderer/util/AppRendererLogger.js";
import emitter from "@/renderer/util/EventBus.js";
import type { Ref } from "vue";

/**
 * Coordinatorが操作するリアクティブ状態（useTransceiverCtrlのRef群）
 */
export interface ModeCoordinatorState {
  /** アップリンク周波数 */
  txFrequency: Ref<string>;
  /** ダウンリンク周波数 */
  rxFrequency: Ref<string>;
  /** Tx運用モード */
  txOpeMode: Ref<string>;
  /** Rx運用モード */
  rxOpeMode: Ref<string>;
  /** サテライトモード */
  satelliteMode: Ref<string>;
  /** サテライトモード判定フラグ */
  isSatelliteMode: Ref<boolean>;
  /** サテライトモードのトラッキングモード（true=NORMAL） */
  isSatTrackingModeNormal: Ref<boolean>;
  /** ドップラーシフトモード（衛星固定/受信固定/送信固定） */
  dopplerShiftMode: Ref<string>;
  /** モード移行前のTx周波数退避 */
  savedTxFrequency: Ref<string>;
  /** モード移行前のRx周波数退避 */
  savedRxFrequency: Ref<string>;
  /** TxドップラーシフトONフラグ */
  execTxDopplerShiftCorrection: Ref<boolean>;
  /** RxドップラーシフトONフラグ */
  execRxDopplerShiftCorrection: Ref<boolean>;
  /** Tx周波数補正値 */
  txFrequencyAdjustment: Ref<string>;
  /** Rx周波数補正値 */
  rxFrequencyAdjustment: Ref<string>;
}

/**
 * Autoモード開始のオプション
 */
export interface StartAutoModeOptions {
  /**
   * 衛星設定の固定モードをメイン画面へ設定するか（既定：true）
   * Auto ON中の同一衛星の設定更新で再開始する場合や、Beaconを引き継いでAutoを開始する場合はfalseを指定する
   */
  applyDopplerShiftMode?: boolean;
  /**
   * 無線機へAuto開始を連携する直前に呼ぶ処理
   * Beaconを引き継いでAutoを開始する場合に、Rx周波数・運用モードをビーコン側へ切り替えるために使用する
   */
  onBeforeAutoOn?: () => Promise<void>;
}

/**
 * Auto/Satellite モード遷移シーケンスを管理するクラス。
 * start/stop処理・タイマー管理・受信スキップフラグを集約し、useTransceiverCtrl から遷移ロジックを分離する。
 * Beaconの遷移は TransceiverBeaconCoordinator が担当する。
 */
export default class TransceiverModeCoordinator {
  /** 周波数更新タイマID */
  private timerId: NodeJS.Timeout | null = null;

  /** 無線機からの受信処理をスキップするか */
  private _isRecvProcSkip = false;

  /** ドップラーシフト自動追尾インターバル（ミリ秒） */
  private _autoTrackingIntervalMsec = 1000;

  /**
   * Autoモードを開始し、まだ停止処理を行っていないか
   * MEMO: 衛星の切り替えや無線機設定の画面では、先にautoStoreがOffに変更されるため、停止処理の要否を別に判定する
   */
  private isAutoStarted = false;

  /** Autoモードの開始処理中か */
  private isStarting = false;

  /** アクティブ衛星のNoradId */
  private _currentNoradId = "";

  /** アクティブ衛星の無線設定（変更判定用のJSON文字列） */
  private _currentTransceiverSettingJson = "";

  /**
   * @param state - useTransceiverCtrlのリアクティブ状態オブジェクト
   * @param autoStore - AutoモードのON/OFF管理ストア
   * @param modeSettingResolver - 周波数・運用モード解決クラス
   * @param baseFreqMgr - 基準周波数管理クラス
   * @param onCalcBaseFreqWithAdjust - 補正値を反映した基準周波数を再算出するコールバック
   * @param onStartUpdateFreqInterval - 周波数更新インターバルを開始するコールバック
   * @param trackingSession - 追尾の有効期間の管理（Autoの開始・停止で更新する）
   */
  public constructor(
    private state: ModeCoordinatorState,
    private autoStore: ReturnType<typeof useStoreAutoState>,
    private modeSettingResolver: TransceiverModeSettingResolver,
    private baseFreqMgr: TransceiverBaseFreqMgr,
    private onCalcBaseFreqWithAdjust: () => void,
    private onStartUpdateFreqInterval: (intervalMs: number) => void | Promise<void>,
    private trackingSession: TransceiverTrackingSession = new TransceiverTrackingSession()
  ) {}

  /**
   * 無線機からの受信処理スキップフラグを取得する
   */
  get isRecvProcSkip(): boolean {
    return this._isRecvProcSkip;
  }

  /**
   * ドップラーシフト自動追尾インターバル（ミリ秒）を取得する
   */
  get autoTrackingIntervalMsec(): number {
    return this._autoTrackingIntervalMsec;
  }

  /**
   * NoradIdを更新し、変更があったかを返す
   * @param newNoradId 新しいNoradId
   * @returns 変更があればtrue
   */
  public updateCurrentNoradId(newNoradId: string): boolean {
    const isChanged = this._currentNoradId !== newNoradId;
    this._currentNoradId = newNoradId;
    return isChanged;
  }

  /**
   * アクティブ衛星のNoradIdを同期し、変更があったかを返す
   * @returns 変更があればtrue
   */
  public syncCurrentNoradIdFromActiveSat(): boolean {
    const currentNoradId = this.getActiveSatNorad();
    return this.updateCurrentNoradId(currentNoradId);
  }

  /**
   * アクティブ衛星の無線設定を同期し、変更があったかを返す
   * MEMO: 衛星設定の保存や最小仰角の更新などでも onChangeSatGrp が呼ばれるため、
   *       無線設定（周波数・運用モード・サテライトモードなど）が変わったかを判定する
   * @returns 変更があればtrue
   */
  public syncTransceiverSettingFromActiveSat(): boolean {
    const newJson = JSON.stringify(this.getActiveSatTransceiverSetting());
    const isChanged = this._currentTransceiverSettingJson !== newJson;
    this._currentTransceiverSettingJson = newJson;
    return isChanged;
  }

  /**
   * 周波数更新タイマIDを設定する（useTransceiverCtrl側からsetIntervalの結果を渡す）
   */
  public setTimerId(id: NodeJS.Timeout | null): void {
    // 複数のタイマが動かないようにする
    if (this.timerId) {
      clearInterval(this.timerId);
    }
    this.timerId = id;
  }

  /**
   * Autoモードを開始する
   * 成功した場合は、autoStoreをOnにする
   * @param options Autoモード開始のオプション
   * @returns {Promise<boolean>} 成功した場合はtrue（途中で取り消された場合、エラーが起きた場合はfalse）
   */
  public async startAutoMode(options: StartAutoModeOptions = {}): Promise<boolean> {
    // 周波数の更新を停止
    // MEMO: 停止されていない場合があるので、複数のタイマが発動することをガード
    // MEMO: AutoOn時の周波数の初期設定中に、ドップラーシフトの周波数更新が競合するため、停止後に以降の処理を行う必要がある
    this.stopUpdateFreq();
    // 以降で追尾の有効期間が更新された場合は、開始を取り消されたとみなす
    const isActive = this.trackingSession.capture();
    this.isStarting = true;
    try {
      // Autoモード開始の事前条件をチェック
      if (!(await this.validateAutoModeStart())) {
        return false;
      }

      // 周波数の更新インターバルを取得
      this._autoTrackingIntervalMsec = await this.fetchAutoTrackingIntervalMsec();

      // AutoOn時は受信処理をスキップする（AutoOn処理中のモード変更などにおける無線機からの不要なデータ受信を無視する）
      this._isRecvProcSkip = true;
      const isStarted = isActive() && (await this.execStartAutoMode(options, isActive));

      if (!isActive()) {
        // 無線機にAutoの開始を連携した後の場合は、停止処理を行う
        if (this.isAutoStarted) {
          await this.execStopAutoMode();
        }
        return false;
      }
      if (isStarted) {
        // 取り消しの確認と同時に設定する（取り消された後に、Onに戻さないため）
        this.autoStore.tranceiverAuto = true;
        // 更新インターバルごとに周波数を更新するタイマを開始する
        void this.onStartUpdateFreqInterval(this._autoTrackingIntervalMsec);
      }
      return isStarted;
    } catch (e) {
      AppRendererLogger.error(`Autoの開始に失敗しました。${String(e)}`);
      // 無線機にAutoの開始を連携した後の可能性がある場合は、停止処理を行う
      if (this.isAutoStarted) {
        await this.execStopAutoMode();
      }
      return false;
    } finally {
      // 開始に失敗した場合も含めて、受信処理スキップを必ず解除する
      this._isRecvProcSkip = false;
      this.isStarting = false;
    }
  }

  /**
   * Autoモードの開始処理中の場合に、取り消す（開始処理は、falseを返して終了する）
   */
  public cancelStarting(): void {
    if (this.isStarting) {
      this.trackingSession.renew();
    }
  }

  /**
   * Autoモードを開始する（実行部）
   * @param options Autoモード開始のオプション
   * @param isActive 取り消されていない場合にtrueを返す関数
   * @returns {Promise<boolean>} 成功した場合はtrue
   */
  private async execStartAutoMode(options: StartAutoModeOptions, isActive: () => boolean): Promise<boolean> {
    const { applyDopplerShiftMode = true, onBeforeAutoOn } = options;

    // MEMO: 保持しているNoradIdは、ここでは更新しない。ActiveSatServiceHubは、衛星を差し替えてから通知するまでに時間がかかるため、
    //       その間に更新すると、通知を受けたときに衛星の変更と判定できず、補正値のリセットなどが行われない
    // Autoモード移行前の周波数を保持する
    this.saveFreqInAutoModeStart();

    // アクティブ衛星の周波数/運用モード/サテライトモード/トラッキングモードを取得
    const transceiverSetting = this.getActiveSatTransceiverSetting();

    // サテライトモードを設定して無線機へ反映する
    const result = await this.applySatelliteModeAtAutoStart(this.resolveSatelliteModeAtAutoStart(transceiverSetting));
    if (!result || !isActive()) {
      return false;
    }

    // サテライトモードのトラッキングモードを更新する
    this.applyTrackingModeAtAutoStart(transceiverSetting.satTrackMode);

    // 衛星設定の固定モードを初期値として設定する
    if (applyDopplerShiftMode) {
      this.state.dopplerShiftMode.value = transceiverSetting.dopplerShiftMode;
    }

    // 周波数と運用モードを設定し、Autoモード終了時の戻り先として周波数を保存する
    this.setFreqAndOpeModeInModeStart();
    this.saveFreqAfterModeStart();

    // 基準周波数更新とドップラーシフトフラグ初期化を行う
    this.prepareBaseFreqAndDopplerFlagsAtAutoStart();

    // ここから先で失敗した場合、取り消された場合は、停止処理が必要になる
    this.isAutoStarted = true;

    // 無線機へAuto開始を連携する前の処理（Beaconの引き継ぎなど）
    if (onBeforeAutoOn) {
      await onBeforeAutoOn();
      if (!isActive()) {
        return false;
      }
    }

    // Auto開始をメイン側に連携する
    await ApiTransceiver.transceiverInitAutoOn(
      TransceiverUtil.parseNumber(this.state.txFrequency.value),
      TransceiverUtil.parseNumber(this.state.rxFrequency.value),
      this.state.txOpeMode.value,
      this.state.rxOpeMode.value,
      transceiverSetting.toneHz
    );

    return true;
  }

  /**
   * Autoモード開始の事前条件を検証する
   */
  private async validateAutoModeStart(): Promise<boolean> {
    // AutoOnにできない状態の場合（無線機設定に未設定項目がある場合など）はトーストを表示して処理終了
    const appConfig = await ApiAppConfig.getAppConfig();
    if (!this.isValidTransceiverSetting(appConfig)) {
      return this.emitNoticeAndFail(Constant.GlobalEvent.NOTICE_INFO, I18nMsgs.SYSTEM_YET_TRANSCEIVER_CONFIG);
    }

    // 無線機接続が準備完了か確認する
    const isReady = await ApiTransceiver.isReady();
    if (!isReady.status) {
      return this.emitNoticeAndFail(Constant.GlobalEvent.NOTICE_ERR, I18nMsgs.SERIAL_NOT_CONNECTED_TRANSCEIVER);
    }

    return true;
  }

  /**
   * 通知を表示して失敗を返す
   */
  private emitNoticeAndFail(eventType: "NOTICE_INFO" | "NOTICE_ERR", messageKey: I18nMsgItem | null): false {
    emitter.emit(eventType, I18nUtil.getMsg(messageKey));
    return false;
  }

  /**
   * Autoモード移行前の周波数を保持する
   */
  private saveFreqInAutoModeStart(): void {
    this.state.savedTxFrequency.value = this.state.txFrequency.value;
    this.state.savedRxFrequency.value = this.state.rxFrequency.value;
  }

  /**
   * Auto開始時のサテライトモードを、衛星設定から決定する
   */
  private resolveSatelliteModeAtAutoStart(
    transceiverSetting: ReturnType<ActiveSatServiceHub["getActiveSatTransceiverSetting"]>
  ): SatelliteModeType {
    if (transceiverSetting.satelliteMode) {
      return Constant.Transceiver.SatelliteMode.SATELLITE;
    }
    if (!transceiverSetting.splitMode) {
      return Constant.Transceiver.SatelliteMode.UNSET;
    }

    // 上り/下りが同一バンドでない場合は、SPLITにせず通知する
    // MEMO: 衛星設定の画面では入力エラーになるため、設定ファイルを直接編集した場合などが該当する
    const uplinkHz = transceiverSetting.uplink?.uplinkHz ?? 0;
    const downlinkHz = transceiverSetting.downlink?.downlinkHz ?? 0;
    if (!TransceiverUtil.isSameAmateurBand(uplinkHz, downlinkHz)) {
      emitter.emit(Constant.GlobalEvent.NOTICE_INFO, I18nUtil.getMsg(I18nMsgs.TRANSCEIVER_SPLIT_BAND_MISMATCH));
      return Constant.Transceiver.SatelliteMode.UNSET;
    }

    return Constant.Transceiver.SatelliteMode.SPLIT;
  }

  /**
   * Auto開始時にサテライトモードを更新し、無線機へ反映する
   */
  private async applySatelliteModeAtAutoStart(newMode: SatelliteModeType): Promise<boolean> {
    this.state.satelliteMode.value = newMode;

    // 無線機にサテライトモードを設定する
    // MEMO: サテライトモードの変更時に無線機のモード取得が行われるため、完了を待ってから、AutoOn時のモード設定を行う
    const result = await this.sendSatelliteMode(newMode);

    // SPLIT、SATELLITEを設定できなかった場合（非対応機種、送信中など）は、画面のモードをOffに戻して通知する
    if (!result && newMode !== Constant.Transceiver.SatelliteMode.UNSET) {
      await this.resetFailedSatelliteMode(newMode);
      return false;
    }

    return result;
  }

  /**
   * サテライトモードを無線機に設定する
   * @returns 設定できなかった場合（エラーが起きた場合を含む）はfalse
   */
  public async sendSatelliteMode(newMode: SatelliteModeType): Promise<boolean> {
    try {
      return await ApiTransceiver.setSatelliteMode(newMode);
    } catch (e) {
      AppRendererLogger.error(`サテライトモードの設定に失敗しました。${String(e)}`);
      return false;
    }
  }

  /**
   * SPLIT、SATELLITEを無線機に設定できなかった場合に、画面と無線機のモードをOffに戻して通知する
   * @param failedMode 設定できなかったモード
   */
  public async resetFailedSatelliteMode(failedMode: SatelliteModeType): Promise<void> {
    this.state.satelliteMode.value = Constant.Transceiver.SatelliteMode.UNSET;
    const isSplit = failedMode === Constant.Transceiver.SatelliteMode.SPLIT;
    this.emitNoticeAndFail(
      Constant.GlobalEvent.NOTICE_ERR,
      isSplit ? I18nMsgs.TRANSCEIVER_SPLIT_FAILED : I18nMsgs.TRANSCEIVER_SATELLITE_FAILED
    );
    // 無線機が前のモード（SATELLITEなど）のままの場合があるため、Offにする
    await this.sendSatelliteMode(Constant.Transceiver.SatelliteMode.UNSET);
  }

  /**
   * Auto開始時にサテライトのトラッキングモードを更新する
   */
  private applyTrackingModeAtAutoStart(satTrackMode: string | null): void {
    // Reverseを明示的に指定している場合以外はNormal
    if (this.state.isSatelliteMode.value && satTrackMode === Constant.Transceiver.TrackingMode.REVERSE) {
      this.state.isSatTrackingModeNormal.value = false;
    } else {
      this.state.isSatTrackingModeNormal.value = true;
    }
  }

  /**
   * Auto開始時の基準周波数更新とドップラーシフトフラグ初期化を行う
   */
  private prepareBaseFreqAndDopplerFlagsAtAutoStart(): void {
    // 周波数の基準値を保持する（補正値を加味しない周波数）
    this.baseFreqMgr.updatePlainBaseFreq(this.state.txFrequency.value, this.state.rxFrequency.value);

    // 基準周波数を更新する（逆ヘテロダインの計算用、補正値を反映したもの）
    this.onCalcBaseFreqWithAdjust();

    // ドップラーシフトのフラグを初期化
    this.state.execRxDopplerShiftCorrection.value = false;
    this.state.execTxDopplerShiftCorrection.value = false;
  }

  /**
   * Autoモードを停止する
   * 停止した場合は、autoStoreをOffにする
   */
  public async stopAutoMode(): Promise<void> {
    // AutoOnでない場合は何もしない
    if (!this.autoStore.tranceiverAuto && !this.isAutoStarted) {
      return;
    }

    await this.execStopAutoMode();
  }

  /**
   * Autoモードを停止する（実行部）
   */
  private async execStopAutoMode(): Promise<void> {
    this.isAutoStarted = false;

    // Autoモードの周波数更新を停止する
    this.stopUpdateFreq();

    // Auto終了をメイン側に連携する
    // MEMO: 失敗した場合も、画面の状態は必ず戻す（無線機のトーンは、切断時の後始末でもOffになる）
    try {
      await ApiTransceiver.transceiverAutoOff();
    } catch (e) {
      AppRendererLogger.error(`無線機のAuto Offに失敗しました。${String(e)}`);
    }

    // Autoモード移行前の周波数を復元する
    this.restoreSavedFreq();

    // 呼び出し元によらず、停止した後にAuto Onの表示が残らないようにする
    this.autoStore.tranceiverAuto = false;
  }

  /**
   * Autoモードの周波数更新を停止する
   * 実行中の周波数更新は無効になり、本メソッドの呼び出し後に、画面と無線機に反映されることはない。
   * @returns タイマを停止した場合はtrue
   */
  public stopUpdateFreq(): boolean {
    this.trackingSession.renew();

    if (!this.timerId) {
      return false;
    }

    clearInterval(this.timerId);
    this.timerId = null;

    return true;
  }

  /**
   * Autoモード開始時に衛星設定の周波数と運用モードを設定する
   */
  private setFreqAndOpeModeInModeStart(): void {
    // アクティブ衛星の周波数/運用モードを取得
    const transceiverSetting = this.getActiveSatTransceiverSetting();

    const resolved = this.modeSettingResolver.resolveOnModeStart(transceiverSetting);
    this.applyResolvedModeState(resolved);
  }

  /**
   * モード解決結果を画面状態に反映し、必要な通知をトーストで表示する
   */
  private applyResolvedModeState(resolved: ModeResolvedState): void {
    // 解決結果に含まれる通知メッセージをすべてトーストで表示する
    resolved.noticeMessageKeys.forEach((messageKey) => {
      emitter.emit(Constant.GlobalEvent.NOTICE_INFO, I18nUtil.getMsg(messageKey));
    });

    // undefinedの場合は変更不要のため現状維持とする
    if (resolved.txFreq !== undefined) this.state.txFrequency.value = resolved.txFreq;
    if (resolved.rxFreq !== undefined) this.state.rxFrequency.value = resolved.rxFreq;
    if (resolved.txOpeMode !== undefined) this.state.txOpeMode.value = resolved.txOpeMode;
    if (resolved.rxOpeMode !== undefined) this.state.rxOpeMode.value = resolved.rxOpeMode;
  }

  /**
   * Autoモード開始時に設定した周波数を、Autoモード終了時の戻り先として保存する
   * MEMO: 従来の動作（Autoモード終了時は、Autoモード開始時に設定した周波数に戻る）を維持する
   */
  private saveFreqAfterModeStart(): void {
    this.state.savedTxFrequency.value = this.state.txFrequency.value;
    this.state.savedRxFrequency.value = this.state.rxFrequency.value;
  }

  /**
   * 保存済みの周波数を復元する
   */
  private restoreSavedFreq(): void {
    this.state.txFrequency.value = this.state.savedTxFrequency.value;
    this.state.rxFrequency.value = this.state.savedRxFrequency.value;
  }

  /**
   * 無線機の設定が完了しているか判定する
   */
  private isValidTransceiverSetting(appConfig: AppConfigModel): boolean {
    const invalid =
      // シリアルポートが未設定の場合
      CommonUtil.isEmpty(appConfig.transceiver.port) ||
      // 機種が未設定の場合
      CommonUtil.isEmpty(appConfig.transceiver.transceiverId) ||
      // ボーレートが未設定の場合
      CommonUtil.isEmpty(appConfig.transceiver.baudrateBps);

    return !invalid;
  }

  /**
   * ドップラーシフトの自動追尾の更新間隔を取得する
   */
  private async fetchAutoTrackingIntervalMsec(): Promise<number> {
    const appConfig = await ApiAppConfig.getAppConfig();
    return parseFloat(appConfig.transceiver.autoTrackingIntervalSec) * 1000;
  }

  /**
   * アクティブ衛星の無線設定を取得する
   */
  private getActiveSatTransceiverSetting() {
    return ActiveSatServiceHub.getInstance().getActiveSatTransceiverSetting();
  }

  /**
   * アクティブ衛星のNoradIDを取得する
   */
  private getActiveSatNorad(): string {
    const satelliteService = ActiveSatServiceHub.getInstance().getSatService();
    if (!satelliteService) {
      return "";
    }
    return satelliteService.getNoradId();
  }
}
