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
import type TransceiverModeSettingResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
import type { ModeResolvedState } from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import type { useStoreAutoState } from "@/renderer/store/useStoreAutoState.js";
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

  /** 実行中のAutoモードの停止処理 */
  private stopPromise: Promise<void> | null = null;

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
   */
  public constructor(
    private state: ModeCoordinatorState,
    private autoStore: ReturnType<typeof useStoreAutoState>,
    private modeSettingResolver: TransceiverModeSettingResolver,
    private baseFreqMgr: TransceiverBaseFreqMgr,
    private onCalcBaseFreqWithAdjust: () => void,
    private onStartUpdateFreqInterval: (intervalMs: number) => void | Promise<void>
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
    this.timerId = id;
  }

  /**
   * Autoモードを開始する
   * @param options Autoモード開始のオプション
   * @returns {Promise<boolean>} 成功した場合はtrue
   */
  public async startAutoMode(options: StartAutoModeOptions = {}): Promise<boolean> {
    // 停止処理の途中の場合は、開始後に周波数の復元などが行われないよう、完了を待つ
    await this.stopPromise;

    // Autoモード開始の事前条件をチェック
    if (!(await this.validateAutoModeStart())) {
      return false;
    }

    // 周波数更新準備を行う（更新間隔の取得と既存タイマ停止）
    await this.prepareAutoTracking();

    // AutoOn時は受信処理をスキップする（AutoOn処理中のモード変更などにおける無線機からの不要なデータ受信を無視する）
    this._isRecvProcSkip = true;
    try {
      return await this.execStartAutoMode(options);
    } finally {
      // 開始に失敗した場合も含めて、受信処理スキップを必ず解除する
      this._isRecvProcSkip = false;
    }
  }

  /**
   * Autoモードを開始する（実行部）
   * @param options Autoモード開始のオプション
   * @returns {Promise<boolean>} 成功した場合はtrue
   */
  private async execStartAutoMode(options: StartAutoModeOptions): Promise<boolean> {
    const { applyDopplerShiftMode = true, onBeforeAutoOn } = options;

    // アクティブ衛星のNoradIdを保持する
    this._currentNoradId = this.getActiveSatNorad();

    // Autoモード移行前の周波数を保持する
    this.saveFreqInAutoModeStart();

    // アクティブ衛星の周波数/運用モード/サテライトモード/トラッキングモードを取得
    const transceiverSetting = this.getActiveSatTransceiverSetting();

    // サテライトモードを設定して無線機へ反映する
    const result = await this.applySatelliteModeAtAutoStart(this.resolveSatelliteModeAtAutoStart(transceiverSetting));
    if (!result) {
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

    // 無線機へAuto開始を連携する前の処理（Beaconの引き継ぎなど）
    if (onBeforeAutoOn) {
      await onBeforeAutoOn();
    }

    // Auto開始をメイン側に連携する
    await ApiTransceiver.transceiverInitAutoOn(
      TransceiverUtil.parseNumber(this.state.txFrequency.value),
      TransceiverUtil.parseNumber(this.state.rxFrequency.value),
      this.state.txOpeMode.value,
      this.state.rxOpeMode.value,
      transceiverSetting.toneHz
    );

    this.isAutoStarted = true;

    // 更新インターバルごとに周波数を更新するタイマを開始する
    void this.onStartUpdateFreqInterval(this._autoTrackingIntervalMsec);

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
   * 周波数追尾の事前準備を行う
   */
  private async prepareAutoTracking(): Promise<void> {
    // 周波数の更新インターバルを取得
    this._autoTrackingIntervalMsec = await this.fetchAutoTrackingIntervalMsec();

    // 周波数の更新を停止
    // MEMO: 停止されていない場合があるので、複数のタイマが発動することをガード
    // MEMO: AutoOn時の周波数の初期設定中に、ドップラーシフトの周波数更新が競合するため、停止後に以降の処理を行う必要がある
    await this.stopUpdateFreq();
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
    // MEMO: satelliteMode.valueの更新時にwatchで isSatelliteMode.value が更新されるが、非同期でAPI呼び出しが行われる。
    //       サテライトモードの変更時に無線機のモード取得が行われるが、
    //       AutoOn時の無線機へのモード設定と同期が取れず、AutoOn時のモード設定が反映されない場合がある為、
    //       ここで明示的、同期的にサテライトモードを設定する。
    const result = await ApiTransceiver.setSatelliteMode(newMode);

    // SPLIT、SATELLITEを設定できなかった場合（非対応機種、送信中など）は、画面のモードをOffに戻して通知する
    if (!result && newMode !== Constant.Transceiver.SatelliteMode.UNSET) {
      this.state.satelliteMode.value = Constant.Transceiver.SatelliteMode.UNSET;
      const isSplit = newMode === Constant.Transceiver.SatelliteMode.SPLIT;
      return this.emitNoticeAndFail(
        Constant.GlobalEvent.NOTICE_ERR,
        isSplit ? I18nMsgs.TRANSCEIVER_SPLIT_FAILED : I18nMsgs.TRANSCEIVER_SATELLITE_FAILED
      );
    }

    return result;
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
   * @param isWaitUpdateFreq 実行中の周波数更新の完了を待つか（無線機との接続を続けて切断する場合など、待たずに進めるときはfalseを指定する）
   */
  public async stopAutoMode(isWaitUpdateFreq: boolean = true): Promise<void> {
    // AutoOnでない場合は何もしない
    if (!this.autoStore.tranceiverAuto && !this.isAutoStarted) {
      return;
    }
    this.isAutoStarted = false;

    const promise = this.execStopAutoMode(isWaitUpdateFreq);
    this.stopPromise = promise.catch(() => {});
    await promise;
  }

  /**
   * Autoモードを停止する（実行部）
   */
  private async execStopAutoMode(isWaitUpdateFreq: boolean): Promise<void> {
    // Auto終了をメイン側に連携する
    await ApiTransceiver.transceiverAutoOff();

    // Autoモードの周波数更新を停止する
    await this.stopUpdateFreq(isWaitUpdateFreq);

    // Autoモード移行前の周波数を復元する
    this.restoreSavedFreq();
  }

  /**
   * Autoモードの周波数更新タイマを停止する
   * @param isWait 実行中の周波数更新の完了を待つか
   */
  public async stopUpdateFreq(isWait: boolean = true): Promise<boolean> {
    if (!this.timerId) {
      return false;
    }

    clearInterval(this.timerId);
    this.timerId = null;

    // 本メソッド呼び出し後に周波数更新が動かないことを保証するため、周波数更新のインターバルと同じ時間だけ待機する
    if (isWait) {
      await CommonUtil.sleep(this._autoTrackingIntervalMsec);
    }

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
