import Constant from "@/common/Constant.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import type { AppConfigModel } from "@/common/model/AppConfigModel.js";
import type { DownlinkType, SatelliteModeType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import type { ApiResponse } from "@/common/types/types.js";
import TransceiverUtil from "@/common/util/TransceiverUtil.js";
import ApiAppConfig from "@/renderer/api/ApiAppConfig.js";
import ApiTransceiver from "@/renderer/api/ApiTransceiver.js";
import I18nUtil from "@/renderer/common/util/I18nUtil.js";
import TransceiverBeaconCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverBeaconCoordinator.js";
import TransceiverDopplerWaitCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverDopplerWaitCoordinator.js";
import TransceiverFreqCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverFreqCoordinator.js";
import TransceiverModeCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverModeCoordinator.js";
import TransceiverSyncCoordinator from "@/renderer/components/organisms/TransceiverCtrl/coordinators/TransceiverSyncCoordinator.js";
import TransceiverBaseFreqMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBaseFreqMgr.js";
import TransceiverBeaconMgr from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverBeaconMgr.js";
import TransceiverTrackingSession from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTrackingSession.js";
import TransceiverTransitionQueue from "@/renderer/components/organisms/TransceiverCtrl/managers/TransceiverTransitionQueue.js";
import TransceiverDopplerModeResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverDopplerModeResolver.js";
import TransceiverModeSettingResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeSettingResolver.js";
import TransceiverModeStateResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverModeStateResolver.js";
import TransceiverOpeModeResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverOpeModeResolver.js";
import TransceiverRecvFreqResolver from "@/renderer/components/organisms/TransceiverCtrl/resolvers/TransceiverRecvFreqResolver.js";
import { useModeStateManager } from "@/renderer/components/organisms/TransceiverCtrl/useSatelliteModeStateManager.js";
import ActiveSatServiceHub from "@/renderer/service/ActiveSatServiceHub.js";
import { useStoreAutoState } from "@/renderer/store/useStoreAutoState.js";
import AppRendererLogger from "@/renderer/util/AppRendererLogger.js";
import emitter from "@/renderer/util/EventBus.js";
import type { Ref } from "vue";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";

/**
 * 無線機を制御する
 * @param {Ref<Date>} currentDate 現在日時
 * @returns {*} 無線機制御設定
 */
const useTransceiverCtrl = (currentDate: Ref<Date>) => {
  // アップリンク周波数
  const txFrequency = ref<string>("2430.000.000");
  // ダウンリンク周波数
  const rxFrequency = ref<string>("0480.000.000");
  // Tx周波数補正値
  const txFrequencyAdjustment = ref<string>("+000.000");
  // Rx周波数補正値
  const rxFrequencyAdjustment = ref<string>("+000.000");
  // Tx、Rx基準周波数（補正値反映）
  const txBaseFreq = ref<number>(0.0);
  const rxBaseFreq = ref<number>(0.0);
  // 基準送受信周波数の和
  const baseFreqSum = ref<number>(0.0);
  // アップリンク周波数の変化量
  const diffTxFrequency = ref<number>(0.0);
  // ダウンリンク周波数の変化量
  const diffRxFrequency = ref<number>(0.0);
  // アップリンク運用モード
  const txOpeMode = ref<string>(Constant.Transceiver.OpeMode.UNSET);
  // ダウンリンク運用モード
  const rxOpeMode = ref<string>(Constant.Transceiver.OpeMode.UNSET);
  // サテライトモード
  const satelliteMode = ref<string>(Constant.Transceiver.SatelliteMode.UNSET);
  // サテライトモード判定（SATELLITEの場合のみtrue。SPLITは含まない）
  const isSatelliteMode = ref<boolean>(false);
  // RxとTxを別々に扱うか（SATELLITE／SPLITの場合にtrue）
  const isTxRxSeparated = ref<boolean>(false);
  // サテライトモードのトラッキングモード
  const isSatTrackingModeNormal = ref<boolean>(true);
  // Autoモード終了時に戻すTx周波数を保持する変数
  const savedTxFrequency = ref<string>("");
  // Autoモード終了時に戻すRx周波数を保持する変数
  const savedRxFrequency = ref<string>("");
  // ビーコンモード
  const isBeaconMode = ref<boolean>(false);
  // アクティブ衛星にビーコン設定があるかどうか
  const isBeaconModeAvailable = ref<boolean>(false);
  // Beaconボタンを押せるかどうか（ビーコン設定あり、かつサテライトモードON）
  const canUseBeacon = computed(() => isBeaconModeAvailable.value && isSatelliteMode.value);
  // ドップラーシフトモード（衛星固定、受信固定、送信固定）
  const dopplerShiftMode = ref<string>(Constant.Transceiver.DopplerShiftMode.FIXED_SAT);
  // Txをドップラー補正するか
  const execTxDopplerShiftCorrection = ref<boolean>(false);
  // Rxをドップラー補正するか
  const execRxDopplerShiftCorrection = ref<boolean>(false);

  // AutoモードのOnOff管理
  const autoStore = useStoreAutoState();
  // サテライトモード切替時の状態保存/復元管理
  const { save, load } = useModeStateManager();

  // TxをRxにそろえてSPLITにした後、無線機からのRxの通知を待っているか
  let isTxAlignPending = false;

  // 直前のupdateFreq()でドップラーシフト待機中だったかどうか（ダイヤル操作終了の検出用）
  let wasDopplerWaiting = false;

  const modeStateResolver = new TransceiverModeStateResolver(
    {
      rxFrequency,
      rxOpeMode,
      txOpeMode,
      isSatTrackingModeNormal,
      isSatelliteMode,
      isTxRxSeparated,
    },
    autoStore,
    save,
    load
  );
  // 無線機からの運用モード受信値を画面状態へ反映
  const opeModeResolver = new TransceiverOpeModeResolver({
    txOpeMode,
    rxOpeMode,
  });
  // サテライトモードOFF時のTx/Rx同期管理
  const syncCoordinator = new TransceiverSyncCoordinator({
    txFrequency,
    rxFrequency,
    txOpeMode,
    rxOpeMode,
  });
  // ドップラーシフト待機状態と待機タイマの管理
  const dopplerWaitCoordinator = new TransceiverDopplerWaitCoordinator(autoStore);
  // 追尾の有効期間の管理（停止した後に、実行中だった周波数更新の結果を反映しないため）
  const trackingSession = new TransceiverTrackingSession();
  // モードの切り替えを1つずつ行うための管理
  // MEMO: 本フックが公開するメソッドとイベントハンドラは、この中で処理を行う。処理の中からは、実行部（exec～）を呼ぶ
  const transitionQueue = new TransceiverTransitionQueue();
  // 基準周波数（補正値なし）の管理
  const baseFreqMgr = new TransceiverBaseFreqMgr();
  // Beacon ON 前の状態とビーコンのRx基準周波数の管理
  const beaconMgr = new TransceiverBeaconMgr();
  // モードごとの周波数・運用モード管理
  const modeSettingResolver = new TransceiverModeSettingResolver();
  // ドップラーシフトモードから補正要否フラグ管理
  const dopplerModeResolver = new TransceiverDopplerModeResolver();
  // 周波数の初期化・送信・ドップラー補正更新
  const freqCoordinator = new TransceiverFreqCoordinator(
    {
      txFrequency,
      rxFrequency,
      txBaseFreq,
      rxBaseFreq,
    },
    currentDate
  );

  /**
   * 周波数更新インターバルを開始する
   * @param {number} intervalMs 時間間隔[単位：ミリ秒]
   */
  async function startUpdateFreqInterval(intervalMs: number) {
    const isActive = trackingSession.capture();
    const appConfig = await ApiAppConfig.getAppConfig();
    // 設定の取得を待つ間に停止された場合は、開始しない
    if (!isActive()) {
      return;
    }
    coordinator.setTimerId(
      setInterval(() => {
        void updateFreq(appConfig);
      }, intervalMs)
    );
  }

  // Auto/Satellite モード遷移シーケンスの管理
  const coordinator = new TransceiverModeCoordinator(
    {
      txFrequency,
      rxFrequency,
      txOpeMode,
      rxOpeMode,
      satelliteMode,
      isSatelliteMode,
      isSatTrackingModeNormal,
      dopplerShiftMode,
      savedTxFrequency,
      savedRxFrequency,
      execTxDopplerShiftCorrection,
      execRxDopplerShiftCorrection,
      txFrequencyAdjustment,
      rxFrequencyAdjustment,
    },
    autoStore,
    modeSettingResolver,
    baseFreqMgr,
    calcBaseFreqWithAdjust,
    startUpdateFreqInterval,
    trackingSession
  );

  // 無線機からの周波数受信値を画面状態と基準周波数へ反映
  const recvFreqResolver = new TransceiverRecvFreqResolver(
    {
      rxFrequency,
      satelliteMode,
      txFrequencyAdjustment,
      rxFrequencyAdjustment,
      txBaseFreq,
      rxBaseFreq,
      isBeaconMode,
    },
    autoStore,
    baseFreqMgr,
    currentDate,
    () => coordinator.autoTrackingIntervalMsec,
    calcBaseFreqWithAdjust,
    getBaseFreqSum,
    beaconMgr,
    trackingSession
  );

  // Beaconモードの開始・停止とAuto開始時の引き継ぎの管理
  const beaconCoordinator = new TransceiverBeaconCoordinator(
    {
      txFrequency,
      rxFrequency,
      rxOpeMode,
      dopplerShiftMode,
      isBeaconMode,
      isSatelliteMode,
      txBaseFreq,
      rxBaseFreq,
      txFrequencyAdjustment,
      rxFrequencyAdjustment,
    },
    autoStore,
    beaconMgr,
    baseFreqMgr,
    modeSettingResolver,
    currentDate,
    {
      stopTracking: () => Promise.resolve(coordinator.stopUpdateFreq()),
      restartTracking: () => startUpdateFreqInterval(coordinator.autoTrackingIntervalMsec),
      calcBaseFreqWithAdjust,
      applyDopplerShiftNow: async () => {
        updateDopplerShiftCorrectionFlags();
        await applyDopplerShiftCorrections(trackingSession.capture());
      },
      getAutoTrackingIntervalMsec: () => coordinator.autoTrackingIntervalMsec,
    }
  );

  /**
   * 表示中の衛星グループが変更された場合のイベントハンドラ
   */
  async function onChangeSatGrp() {
    await transitionQueue.run(execOnChangeSatGrp);
  }

  /**
   * 表示中の衛星グループが変更された場合の処理（実行部）
   */
  async function execOnChangeSatGrp() {
    // 衛星の変更（NoradIdで判定する）と、無線設定の変更を判定する
    const isSatChanged = coordinator.syncCurrentNoradIdFromActiveSat();
    const isSettingChanged = coordinator.syncTransceiverSettingFromActiveSat();

    isBeaconModeAvailable.value = confirmBeaconModeAvailable();

    // Beacon中の場合
    if (isBeaconMode.value) {
      // 衛星も無線設定も変わらない場合（概要のみの保存、最小仰角の変更など）は、Beaconと追尾を継続する
      if (!isSatChanged && !isSettingChanged) {
        return;
      }

      // 衛星または無線設定が変わった場合は、Beaconを強制OFFにする（この後にAutoを開始し直すため、周期処理は再開しない）
      await beaconCoordinator.stop({ restartTracking: false });
    }

    // 衛星が変更された場合は補正値をリセットする
    if (isSatChanged) {
      resetFreqAdj();
    }

    // Autoモード中の場合は、新しい衛星であらためてAutoモードを開始する
    // MEMO: 同一衛星の設定更新（衛星設定の保存、最小仰角の更新など）でも呼ばれるため、
    //       固定モードは衛星が変更された場合のみ設定する（手動選択した固定モードを維持する）
    if (autoStore.tranceiverAuto) {
      const isStarted = await execStartAutoMode(isSatChanged);

      // 開始できなかった場合（SPLIT、SATELLITEを設定できないなど）は、追尾が止まったままAuto Onの表示が残らないよう、AutoをOffにする
      if (!isStarted) {
        await execStopAutoMode();
      }
    }
  }

  /**
   * ビーコンモードが利用可能かどうかを確認する
   * @returns {boolean} ビーコンモードが利用可能かどうか
   */
  function confirmBeaconModeAvailable(): boolean {
    // アクティブ衛星の周波数/運用モードを取得
    const transceiverSetting = ActiveSatServiceHub.getInstance().getActiveSatTransceiverSetting();

    return modeSettingResolver.canUseBeaconMode(transceiverSetting);
  }

  /**
   * Autoモード中はアクティブ衛星で周波数/運用モードを更新する
   * @param applyDopplerShiftMode 衛星設定の固定モードをメイン画面へ設定するか
   */
  async function startAutoMode(applyDopplerShiftMode: boolean = true): Promise<boolean> {
    return await transitionQueue.run(() => execStartAutoMode(applyDopplerShiftMode));
  }

  /**
   * Autoモードを開始する（実行部）
   */
  async function execStartAutoMode(applyDopplerShiftMode: boolean): Promise<boolean> {
    if (isBeaconMode.value) {
      const transceiverSetting = ActiveSatServiceHub.getInstance().getActiveSatTransceiverSetting();

      // 衛星設定のサテライトモードが無効の場合は、Beaconを使えないため、Auto開始前にBeaconを停止する
      if (!transceiverSetting.satelliteMode) {
        await beaconCoordinator.stop({ restartTracking: false });
        return coordinator.startAutoMode({ applyDopplerShiftMode });
      }

      // Beaconを引き継いでAutoを開始する（固定モードは衛星固定のまま、Rxはビーコン側にする）
      return coordinator.startAutoMode({
        applyDopplerShiftMode: false,
        onBeforeAutoOn: () => beaconCoordinator.resumeOnAutoStart(),
      });
    }

    return coordinator.startAutoMode({ applyDopplerShiftMode });
  }

  /**
   * Autoモードを停止する（Beacon中の場合は先にBeaconを停止する）
   */
  async function stopAutoMode() {
    requestStopAuto();
    await transitionQueue.run(execStopAutoMode);
  }

  /**
   * 実行中のAutoの開始処理と周波数更新を、すぐに無効にする（先に要求された処理の完了を待つ間に、進まないようにするため）
   */
  function requestStopAuto(): void {
    coordinator.cancelStarting();
    coordinator.stopUpdateFreq();
  }

  /**
   * Autoモードを停止する（実行部）
   */
  async function execStopAutoMode(): Promise<void> {
    if (isBeaconMode.value) {
      await beaconCoordinator.stop({ restartTracking: false });
    }
    await coordinator.stopAutoMode();
  }

  /**
   * BeaconモードのON/OFFを切り替える
   */
  async function toggleBeaconMode(): Promise<void> {
    await transitionQueue.run(async () => {
      if (isBeaconMode.value) {
        await beaconCoordinator.stop();
        return;
      }
      await beaconCoordinator.start();
    });
  }

  /**
   * サテライトモードを変更する（Beacon中の場合は、Beacon ON 前の状態に戻してから変更する）
   * @param newMode 変更後のサテライトモード
   */
  async function changeSatelliteMode(newMode: string): Promise<void> {
    await transitionQueue.run(() => execChangeSatelliteMode(newMode));
  }

  /**
   * サテライトモードを変更する（実行部）
   */
  async function execChangeSatelliteMode(newMode: string): Promise<void> {
    // 変化がない場合は何もしない（先に要求された変更を待つ間に、続けてボタンが押された場合など）
    if (satelliteMode.value === newMode) {
      return;
    }

    if (isBeaconMode.value) {
      await beaconCoordinator.stop();
    }
    isTxAlignPending = false;

    // SPLITは同一バンド内での運用のため、RxとTxのバンドが異なる場合はそのまま切り替えない
    if (newMode === Constant.Transceiver.SatelliteMode.SPLIT && !isRxTxSameBand()) {
      if (autoStore.tranceiverAuto) {
        // Auto On中は、衛星設定の周波数を変えられないため、SPLITを飛ばしてOffにする
        emitter.emit(Constant.GlobalEvent.NOTICE_INFO, I18nUtil.getMsg(I18nMsgs.TRANSCEIVER_SPLIT_BAND_MISMATCH));
        satelliteMode.value = Constant.Transceiver.SatelliteMode.UNSET;
        return;
      }

      // Auto Off中は、TxをRxにそろえる
      // MEMO: IC-9700は、サテライトモードと通常のVFOの周波数を別々に保持しているため、SPLITにするとRxが別の値に変わる場合がある。
      //       そのため、切り替え後に無線機から通知されるRxにも、もう一度そろえる（alignTxWithRecvRx）
      alignTxWithRx();
      isTxAlignPending = true;
    }
    satelliteMode.value = newMode;
  }

  /**
   * Txの周波数、運用モードを、Rxと同じ値にする
   */
  function alignTxWithRx(): void {
    txFrequency.value = rxFrequency.value;
    txOpeMode.value = rxOpeMode.value;
  }

  /**
   * TxをRxにそろえてSPLITにした後、最初に無線機から通知されたRxに、Txをそろえる（以降のRxの変更には連動させない）
   * @param res 無線機からの周波数の通知
   */
  function alignTxWithRecvRx(res: ApiResponse<UplinkType | DownlinkType>): void {
    if (!isTxAlignPending || !res.status || !res.data || !("downlinkHz" in res.data)) {
      return;
    }
    isTxAlignPending = false;

    if (satelliteMode.value === Constant.Transceiver.SatelliteMode.SPLIT && !autoStore.tranceiverAuto) {
      alignTxWithRx();
    }
  }

  /**
   * 画面のRxとTxの周波数が、同じアマチュアバンドかどうかを返す
   */
  function isRxTxSameBand(): boolean {
    return TransceiverUtil.isSameAmateurBand(
      TransceiverUtil.parseNumber(rxFrequency.value),
      TransceiverUtil.parseNumber(txFrequency.value)
    );
  }

  /**
   * 画面で選択したサテライトモードを無線機に設定する
   * SPLIT、SATELLITEを設定できなかった場合（非対応機種、送信中など）は、画面のモードをOffに戻して通知する
   */
  async function sendSatelliteMode(newMode: SatelliteModeType): Promise<void> {
    const isOff = newMode === Constant.Transceiver.SatelliteMode.UNSET;

    // Auto開始処理中のSPLIT、SATELLITEは、TransceiverModeCoordinatorが設定と失敗時の処理を行う（失敗の通知が重複しないようにする）
    if (!isOff && coordinator.isRecvProcSkip) {
      return;
    }

    const result = await ApiTransceiver.setSatelliteMode(newMode);
    if (result || isOff) {
      return;
    }
    // 無線機に設定できていないため、Rxは通知されない
    isTxAlignPending = false;

    // 無線機が未接続の場合は、画面の選択のみ変更できるようにする
    const isReady = await ApiTransceiver.isReady();
    if (!isReady.status || satelliteMode.value !== newMode) {
      return;
    }

    satelliteMode.value = Constant.Transceiver.SatelliteMode.UNSET;
    const isSplit = newMode === Constant.Transceiver.SatelliteMode.SPLIT;
    emitter.emit(
      Constant.GlobalEvent.NOTICE_ERR,
      I18nUtil.getMsg(isSplit ? I18nMsgs.TRANSCEIVER_SPLIT_FAILED : I18nMsgs.TRANSCEIVER_SATELLITE_FAILED)
    );
  }

  /**
   * 無線機の設定を初期化する
   */
  async function initTransceiver() {
    // 無線機のサテライトモードを初期化する
    await ApiTransceiver.setSatelliteMode(Constant.Transceiver.SatelliteMode.UNSET);
  }

  /**
   * Rx周波数差分変更時の処理
   */
  function onDiffRxFrequencyChanged(newDiffFrequency: number) {
    if (newDiffFrequency === 0.0) {
      return;
    }

    // Beacon中は、ビーコンのRx基準周波数にのみ反映し、Txは連動させない
    // MEMO: ビーコンは送受信周波数の和（Sum）の関係にないため
    if (isBeaconMode.value) {
      beaconMgr.shiftBeaconRxBaseFreq(newDiffFrequency);
      diffRxFrequency.value = 0.0;
      return;
    }

    rxBaseFreq.value = TransceiverUtil.subtractFrequencies(rxBaseFreq.value, diffRxFrequency.value);

    if (!isSatelliteMode.value) {
      // SATELLITE以外の場合は、Txを連動させずに中断する
      // MEMO: SPLITの上りと下りは独立した周波数のため、Rxの微調整でTxをずらさない
      diffRxFrequency.value = 0.0;
      return;
    }

    if (isSatTrackingModeNormal.value) {
      // トラッキングモードがNORMALの場合、アップリンク周波数とダウンリンク周波数の変化量を同一方向に同じステップで変化させる
      txFrequency.value = TransceiverUtil.formatWithDot(
        TransceiverUtil.subtractFrequencies(TransceiverUtil.parseNumber(txFrequency.value), diffRxFrequency.value)
      );
      // ドップラーシフトの基準周波数に画面で操作した変化量を反映する
      txBaseFreq.value = TransceiverUtil.subtractFrequencies(txBaseFreq.value, diffRxFrequency.value);
    } else {
      // トラッキングモードがREVERSEの場合、アップリンク周波数とダウンリンク周波数の変化量を逆方向に同じステップで変化させる
      txFrequency.value = TransceiverUtil.formatWithDot(
        TransceiverUtil.addFrequencies(TransceiverUtil.parseNumber(txFrequency.value), diffRxFrequency.value)
      );
      // ドップラーシフトの基準周波数に画面で操作した変化量を反映する
      txBaseFreq.value = TransceiverUtil.addFrequencies(txBaseFreq.value, diffRxFrequency.value);
    }
    diffRxFrequency.value = 0.0;
  }

  // ──────────────────────────────────────────────
  // モード遷移 watch
  // ──────────────────────────────────────────────

  /**
   * サテライトモード設定が変更された場合に、isSatelliteMode、isTxRxSeparatedを更新する
   */
  watch(
    satelliteMode,
    (newMode, oldMode) => {
      modeStateResolver.onSatelliteModeChanged(newMode, oldMode);
    },
    { immediate: true }
  );

  /**
   * サテライトモード設定が変更された場合に、無線機へ設定する
   */
  watch(satelliteMode, async (newMode) => {
    await sendSatelliteMode(newMode as SatelliteModeType);
  });

  // ──────────────────────────────────────────────
  // Tx I/O送信 watch
  // ──────────────────────────────────────────────

  /**
   * Tx周波数が変更された場合
   */
  watch(txFrequency, async (newFrequency) => {
    await freqCoordinator.sendTxFreq(TransceiverUtil.parseNumber(newFrequency));
  });

  /**
   * 画面でTx補正値が変更された場合
   */
  watch(txFrequencyAdjustment, async (_newFreq) => {
    // 基準周波数を更新する
    calcBaseFreqWithAdjust();

    await freqCoordinator.sendTxFreq(TransceiverUtil.parseNumber(txFrequency.value));
  });

  /**
   * 画面でTx周波数が変更された場合
   */
  watch(diffTxFrequency, (newDiffFrequency) => {
    if (newDiffFrequency === 0.0) {
      // 変化量が0の場合は何もしない
      return;
    }

    // 画面で変更したTxを、無線機から通知されたRxで上書きしない
    isTxAlignPending = false;

    // ドップラーシフト基準周波数に画面で変更された変化量を反映する
    txBaseFreq.value = TransceiverUtil.subtractFrequencies(txBaseFreq.value, diffTxFrequency.value);
    // 周波数の変化量を初期化する
    diffTxFrequency.value = 0.0;
  });

  /**
   * Tx運用モードが変更された場合
   */
  watch(txOpeMode, async (newTxOpeMode) => {
    // 無線機にTx運用モードを設定する
    await ApiTransceiver.setTransceiverMode({
      uplinkHz: null,
      uplinkMode: newTxOpeMode,
    });
  });

  // ──────────────────────────────────────────────
  // Rx I/O送信 watch
  // ──────────────────────────────────────────────

  /**
   * Rx周波数が変更された場合
   */
  watch(rxFrequency, async (newFreq) => {
    // RxとTxを別々に扱わない場合（Off）はなにもしない
    if (!isTxRxSeparated.value) {
      return;
    }

    await freqCoordinator.sendRxFreq(TransceiverUtil.parseNumber(newFreq));
  });

  /**
   * 画面でRx補正値が変更された場合に、補正値を反映した周波数を無線機に送信する
   */
  watch(rxFrequencyAdjustment, async (_newFreq) => {
    // RxとTxを別々に扱わない場合（Off）はなにもしない
    if (!isTxRxSeparated.value) {
      return;
    }

    // 基準周波数を更新する
    calcBaseFreqWithAdjust();

    await freqCoordinator.sendRxFreq(TransceiverUtil.parseNumber(rxFrequency.value));
  });

  /**
   * 画面でRx周波数が変更された場合
   */
  watch(diffRxFrequency, (newDiffFrequency) => {
    onDiffRxFrequencyChanged(newDiffFrequency);
  });

  /**
   * Rx運用モードが変更された場合
   */
  watch(rxOpeMode, async (newRxOpeMode) => {
    // RxとTxを別々に扱わない場合（Off）はなにもしない
    if (!isTxRxSeparated.value) {
      return;
    }

    // 無線機にRx運用モードを設定する
    await ApiTransceiver.setTransceiverMode({
      downlinkHz: null,
      downlinkMode: newRxOpeMode,
    });
  });

  // ──────────────────────────────────────────────
  // Tx/Rx 同期 watch
  // ──────────────────────────────────────────────

  /**
   * Rx周波数を同期する
   * SATELLITE／SPLITの場合はTx周波数を同期しない
   * Offの場合はTx周波数を同期する
   * Rxから先に更新する
   */
  watch([satelliteMode, txFrequency] as const, ([newSatelliteMode, newTxFrequency]) => {
    syncCoordinator.syncRxFrequency(newSatelliteMode, newTxFrequency);
  });
  watch([satelliteMode, rxFrequency] as const, ([newSatelliteMode, newRxFrequency]) => {
    syncCoordinator.syncTxFrequency(newSatelliteMode, newRxFrequency);
  });

  /**
   * Rx運用モードを同期する
   * SATELLITE／SPLITの場合はTx運用モードを同期しない
   * Offの場合はTx運用モードを同期する
   * Rxから先に更新する
   */
  watch([satelliteMode, txOpeMode] as const, ([newSatelliteMode, newTxOpeMode]) => {
    syncCoordinator.syncRxOpeMode(newSatelliteMode, newTxOpeMode);
  });
  watch([satelliteMode, rxOpeMode] as const, ([newSatelliteMode, newRxOpeMode]) => {
    syncCoordinator.syncTxOpeMode(newSatelliteMode, newRxOpeMode);
  });

  /**
   * 周波数の更新を行う
   */
  async function updateFreq(appConfig: AppConfigModel) {
    // Autoモード中でない場合は何もしない
    if (!autoStore.tranceiverAuto) {
      wasDopplerWaiting = false;
      return;
    }
    const isActive = trackingSession.capture();

    // 人工衛星がドップラーシフトが有効となる範囲外の場合は処理終了
    // MEMO: 範囲外に出た時点で待機状態は意味を失うため、待機中フラグも合わせてリセットする
    //       （リセットしないと、次に範囲内に戻った際に無関係な過去の操作に起因する固定側再送信が誤発火する）
    if (!(await freqCoordinator.isWithinDopplerShiftActiveRange(appConfig))) {
      wasDopplerWaiting = false;
      return;
    }

    // 応答を待つ間に追尾が停止された場合は処理終了
    if (!isActive()) {
      return;
    }

    // ドップラーシフト待機フラグが有効の場合は処理を中断する
    if (dopplerWaitCoordinator.isWaiting) {
      wasDopplerWaiting = true;
      return;
    }

    // ドップラーシフト補正を実行するかどうかのフラグを更新
    updateDopplerShiftCorrectionFlags();

    // ダイヤル操作終了直後は、無線機側でズレた可能性のある固定側の周波数をRST側の値で上書き送信する
    if (wasDopplerWaiting) {
      await resendFixedSideFreqToTransceiver(isActive);
      wasDopplerWaiting = false;
    }

    // ドップラーシフト補正を実行する
    await applyDopplerShiftCorrections(isActive);

    logDopplerShiftResult();
  }

  /**
   * 送信固定モードの固定側（Tx）の周波数を無線機へ再送信する
   * ダイヤル操作（Rx側）によりSum維持のためTx基準周波数が更新されても、
   * Txは周期処理の対象外のため画面表示・無線機側とも反映されないままとなる。
   * そのため、ダイヤル操作終了直後に明示的に算出して無線機へ送信する。
   * RST側の周波数表示自体は変化する場合があるが、無線機側は前回送信時の値のまま変化していない可能性があるため、
   * 通常の送信では同一値として送信がスキップされないよう、無線機への送信を強制する（isForce: true）
   *
   * 受信固定モードの固定側（Rx）は、ダイヤル操作時に`applyRxFromTransceiver`で直接画面表示へ反映済みであり、
   * 周期処理の対象外のためダイヤル操作終了後も値が変化しない。そのため再送信は不要（現在時刻のドップラー式で
   * 再算出すると、ダイヤル操作からの経過時間の分だけ実際の値からズレてしまうため、あえて何もしない）。
   * Tx側は周期処理の対象（execTxDopplerShiftCorrection: true）のため、直後の`applyDopplerShiftCorrections()`で
   * 更新されたTx基準周波数から自動的に反映される。
   *
   * SPLITでは、ダイヤル操作でTxの基準周波数が変わらないため、再送信しない
   * （再送信すると、固定しているTxがその時点のドップラー量だけ動いてしまう）。
   * @param isActive 追尾が停止されていない場合にtrueを返す関数
   */
  async function resendFixedSideFreqToTransceiver(isActive: () => boolean) {
    if (satelliteMode.value === Constant.Transceiver.SatelliteMode.SPLIT) {
      return;
    }

    if (!execTxDopplerShiftCorrection.value) {
      await freqCoordinator.updateTxFreqByInvertingHeterodyne(coordinator.autoTrackingIntervalMsec, isActive);
      if (!isActive()) {
        return;
      }
      AppRendererLogger.debug(`ダイヤル操作終了検知：固定側(Tx)の周波数を再送信します。 ${txFrequency.value}`);
      await freqCoordinator.sendTxFreq(TransceiverUtil.parseNumber(txFrequency.value), true);
    }
  }

  /**
   * ドップラーシフト補正を実行するかどうかのフラグを更新する
   */
  function updateDopplerShiftCorrectionFlags() {
    const flags = dopplerModeResolver.resolveCorrectionFlags(dopplerShiftMode.value);
    execTxDopplerShiftCorrection.value = flags.execTxDopplerShiftCorrection;
    execRxDopplerShiftCorrection.value = flags.execRxDopplerShiftCorrection;
  }

  /**
   * ドップラーシフト補正を実行する
   * @param isActive 追尾が停止されていない場合にtrueを返す関数
   */
  async function applyDopplerShiftCorrections(isActive: () => boolean) {
    // 受信固定/送信固定（サテライトモードON時）は、固定側のドップラー変化分を反対側に反映する
    // MEMO: 衛星固定の式のままだと、固定側のドップラー変化分だけ受信キャリアがドリフトする
    // MEMO: ビーコンモード中のRxはトランスポンダのSum関係にないため、この算出は適用せず従来の算出経路を使う
    // MEMO: SPLITの上りと下りもSum関係にないため、同様に適用しない
    if (isSatelliteMode.value && !isBeaconMode.value) {
      const adjustRx = TransceiverUtil.parseNumber(rxFrequencyAdjustment.value);
      const adjustTx = TransceiverUtil.parseNumber(txFrequencyAdjustment.value);
      // 画面操作（ホイール等）で更新された基準周波数を反映するため、baseFreqMgrではなく画面の基準周波数から補正値を除いた値を使う
      const plainBaseFreqs = {
        plainRxBaseFreq: rxBaseFreq.value - adjustRx,
        plainTxBaseFreq: txBaseFreq.value - adjustTx,
      };

      if (dopplerShiftMode.value === Constant.Transceiver.DopplerShiftMode.FIXED_RX) {
        await freqCoordinator.updateTxFreqKeepingRxFixed(
          plainBaseFreqs,
          adjustRx,
          adjustTx,
          coordinator.autoTrackingIntervalMsec,
          isActive
        );
        return;
      }
      if (dopplerShiftMode.value === Constant.Transceiver.DopplerShiftMode.FIXED_TX) {
        await freqCoordinator.updateRxFreqKeepingTxFixed(
          plainBaseFreqs,
          adjustRx,
          adjustTx,
          coordinator.autoTrackingIntervalMsec,
          isActive
        );
        return;
      }
    }

    // SATELLITE／SPLITの場合、ダウンリンク周波数をドップラーシフト補正して更新する
    // Beacon中は、ビーコンのRx基準周波数を基準にする
    if (isTxRxSeparated.value && execRxDopplerShiftCorrection.value) {
      const rxBase = isBeaconMode.value ? beaconMgr.getBeaconRxBaseFreq() : rxBaseFreq.value;
      await freqCoordinator.updateRxFreqWithDopplerShift(coordinator.autoTrackingIntervalMsec, rxBase, isActive);
    }

    // アップリンク周波数をドップラーシフト補正して更新する
    if (execTxDopplerShiftCorrection.value) {
      await freqCoordinator.updateTxFreqByInvertingHeterodyne(coordinator.autoTrackingIntervalMsec, isActive);
    }
  }

  /**
   * ドップラーシフト補正結果のデバッグログを出力する
   */
  function logDopplerShiftResult() {
    // 以下は、コメントアウトしても良い。2025年11月時点ではデバッグログとして出力しておく。
    const nowRxFreq = TransceiverUtil.parseNumber(rxFrequency.value);
    const nowTxFreq = TransceiverUtil.parseNumber(txFrequency.value);
    const adjustRxFreq = TransceiverUtil.parseNumber(rxFrequencyAdjustment.value);
    const adjustTxFreq = TransceiverUtil.parseNumber(txFrequencyAdjustment.value);
    const shiftRx = rxBaseFreq.value - nowRxFreq;
    const shiftTx = txBaseFreq.value - nowTxFreq;
    AppRendererLogger.debug(
      `ドップラーシフト補正後:Rx=${nowRxFreq} Tx=${nowTxFreq}` +
        ` シフト値：Rx=${shiftRx} Tx=${shiftTx}` +
        ` 補正値：Rx=${adjustRxFreq} Tx=${adjustTxFreq}` +
        ` 基準周波数:${getBaseFreqSum()}=${rxBaseFreq.value}+${txBaseFreq.value}`
    );
  }

  /**
   * 無線機設定の画面が開かれた場合に、Autoを停止し、サテライトモードをOffに戻す（Beacon中の場合はBeaconも停止する）
   * MEMO: 無線機設定の画面を開くと無線機との接続が切断され、再接続後の無線機はOffになるため
   */
  async function resetForTransceiverSetting(): Promise<void> {
    requestStopAuto();
    await transitionQueue.run(async () => {
      // トーンは、SATELLITE、SPLITで使用したバンド、VFOに設定されているため、モードをOffにする前にAutoを停止する
      // MEMO: 無線機の後始末は、切断時にメイン側でも行われる。ここでは、画面の状態をそろえる
      await execStopAutoMode();
      await execChangeSatelliteMode(Constant.Transceiver.SatelliteMode.UNSET);
    });
  }

  /**
   * 無線機設定の画面が開かれた場合のイベントハンドラ
   * @param waits 無線機との切断の前に、完了を待つ処理の追加先
   */
  function onTransceiverSettingOpened(waits: Promise<void>[]): void {
    waits.push(resetForTransceiverSetting());
  }

  /**
   * 衛星が選択された場合のイベントハンドラ
   * Autoの開始処理中、開始の順番待ち中の場合は、AutoをOffのままにする（Auto On中の停止は、autoStoreの変更により行われる）
   */
  function onActiveSatSelected(): void {
    coordinator.cancelStarting();
    transitionQueue
      .run(async () => {
        if (autoStore.tranceiverAuto) {
          await execStopAutoMode();
        }
      })
      .catch((error: unknown) => {
        AppRendererLogger.error(`衛星の選択時に、Autoの停止に失敗しました。${String(error)}`);
      });
  }

  emitter.on(Constant.GlobalEvent.TRANSCEIVER_SETTING_OPENED, onTransceiverSettingOpened);
  emitter.on(Constant.GlobalEvent.ACTIVE_SAT_SELECTED, onActiveSatSelected);
  onUnmounted(() => {
    emitter.off(Constant.GlobalEvent.TRANSCEIVER_SETTING_OPENED, onTransceiverSettingOpened);
    emitter.off(Constant.GlobalEvent.ACTIVE_SAT_SELECTED, onActiveSatSelected);
  });

  onMounted(async () => {
    // 無線機の設定を初期化する
    await initTransceiver();

    // 初期表示時にAppConfigから無線機周波数を取得する
    await freqCoordinator.initFreq();

    // 表示中の衛星グループが変更された場合のコールバックを設定
    await onChangeSatGrp();
    ActiveSatServiceHub.getInstance().addOnChangeActiveSat(onChangeSatGrp);

    // 無線機からの周波数データ(トランシーブ)受信があった場合はドップラーシフトを待機する
    void ApiTransceiver.dopplerShiftWaitingCallback((res: ApiResponse<boolean>) => {
      dopplerWaitCoordinator.setupWaiting(res).catch((error: unknown) => {
        AppRendererLogger.error(`ドップラーシフト待機設定に失敗しました。${String(error)}`);
      });
    });

    // 無線機で周波数が変更された場合
    void ApiTransceiver.onChangeTransceiverFrequency(async (res: ApiResponse<UplinkType | DownlinkType>) => {
      // Tx、またはRxの周波数をRST側に反映する（AutoOn処理中は、無線機からの不要なデータ受信を無視する）
      await recvFreqResolver.applyFromTransceiver(res, coordinator.isRecvProcSkip);
      alignTxWithRecvRx(res);
    });

    // 無線機の運用モードのイベントハンドラ
    // 受信した無線機の運用モードでtxOpeMode,rxOpeModeを更新する
    void ApiTransceiver.onChangeTransceiverMode((res: ApiResponse<UplinkType | DownlinkType>) => {
      // 受信処理スキップ状態の場合は処理を終了する（AutoOn処理中のモード変更などにおける無線機からの不要なデータ受信を無視する）
      if (coordinator.isRecvProcSkip) {
        return;
      }

      opeModeResolver.applyFromTransceiver(res);
    });

    // 無線機周波数保存イベントを受けて設定ファイルに現在の無線機周波数を保存する
    void ApiTransceiver.onSaveTransceiverFrequency(async () => {
      const config = await ApiAppConfig.getAppConfig();
      config.transceiver.txFrequency = txFrequency.value;
      config.transceiver.rxFrequency = rxFrequency.value;
      await ApiAppConfig.storeAppConfig(config);
    });
  });

  /**
   * 現在の衛星の送受信周波数の和を取得する（逆ヘテロダインの計算用、補正値が反映されたもの）
   */
  function getBaseFreqSum(): number {
    return baseFreqSum.value;
  }

  /**
   * 基準周波数に補正値を反映する
   */
  function calcBaseFreqWithAdjust() {
    // 画面で設定された補正値を反映した周波数を基準周波数に設定
    const calculated = baseFreqMgr.calcBaseFreqWithAdjust(txFrequencyAdjustment.value, rxFrequencyAdjustment.value);
    txBaseFreq.value = calculated.txBaseFreq;
    rxBaseFreq.value = calculated.rxBaseFreq;
    baseFreqSum.value = calculated.baseFreqSum;
  }

  /**
   * 周波数の補正値をリセットする
   */
  function resetFreqAdj() {
    txFrequencyAdjustment.value = "+000.000";
    rxFrequencyAdjustment.value = "+000.000";
  }

  return {
    startAutoMode,
    stopAutoMode,
    txFrequency,
    rxFrequency,
    diffTxFrequency,
    diffRxFrequency,
    txFrequencyAdjustment,
    rxFrequencyAdjustment,
    txOpeMode,
    rxOpeMode,
    satelliteMode,
    isSatelliteMode,
    isSatTrackingModeNormal,
    isBeaconMode,
    canUseBeacon,
    toggleBeaconMode,
    changeSatelliteMode,
    dopplerShiftMode,
    execTxDopplerShiftCorrection,
    execRxDopplerShiftCorrection,
  };
};

export default useTransceiverCtrl;
