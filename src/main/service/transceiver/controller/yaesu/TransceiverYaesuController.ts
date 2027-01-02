import Constant from "@/common/Constant.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import type { AppConfigTransceiver } from "@/common/model/AppConfigModel.js";
import { MessageModel } from "@/common/model/MessageModel.js";
import type { DownlinkType, SatelliteModeType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import { ApiResponse, type I18nMsgItem } from "@/common/types/types.js";
import TransceiverUtil from "@/common/util/TransceiverUtil.js";
import { fireIpcEvent } from "@/main/main.js";
import TransceiverLock from "@/main/service/transceiver/controller/TransceiverLock.js";
import TransceiverSerialControllerBase from "@/main/service/transceiver/controller/TransceiverSerialControllerBase.js";
import TransceiverWaitTimer from "@/main/service/transceiver/controller/TransceiverWaitTimer.js";
import type {
  TransceiverYaesuProtocol,
  YaesuNotify,
  YaesuRxStatus,
} from "@/main/service/transceiver/controller/yaesu/TransceiverYaesuProtocol.js";
import TransceiverYaesuSerialIo from "@/main/service/transceiver/controller/yaesu/TransceiverYaesuSerialIo.js";
import TransceiverYaesuState, {
  type YaesuReqItem,
} from "@/main/service/transceiver/controller/yaesu/TransceiverYaesuState.js";
import AppMainLogger from "@/main/util/AppMainLogger.js";
import CleanupUtil from "@/main/util/CleanupUtil.js";
import I18nUtil4Main from "@/main/util/I18nUtil4Main.js";

// 起動時に、無線機から一度も受信がない場合にタイムアウトとする時間（秒）
const RECV_TIMEOUT_SEC_FOR_BOOT = 2;

/**
 * YAESU無線機のコントローラ
 * - 制御の流れ（定期処理、状態管理、無線機側操作の検知、送信の一時停止）を担当する。
 * - 機種ごとのコマンド生成・応答解析は、TransceiverYaesuProtocol（FT-991、FT-897など）が担当する。
 */
export default class TransceiverYaesuController extends TransceiverSerialControllerBase {
  // 機種ごとのCAT制御
  private readonly protocol: TransceiverYaesuProtocol;
  // シリアルのストップビット
  private readonly stopBits: 1 | 2;

  // 無線機との送受信
  private readonly io: TransceiverYaesuSerialIo;
  // 無線機との送受信の排他制御用
  private readonly lock = new TransceiverLock();
  // 無線機側の操作があった場合に、RSTからの送信を一時停止するためのタイマー
  private readonly waitTimer = new TransceiverWaitTimer();
  // RST側と無線機側の周波数、モードの状態の保持
  private readonly state = new TransceiverYaesuState();

  // 通信管理ID（ログ出力用）
  private comId = 0;
  // 定期処理の実行回数
  private cycleCount = 0;
  // 定期処理のタイマー
  private sendAndRecvTimer: NodeJS.Timeout | null = null;
  // 起動時刻（秒）（起動時の応答タイムアウトの判定用）
  private startSec = 0;
  // 停止中、または停止済みか（停止を始めてから、次に開始するまでtrue）
  private isStopping = false;
  // 実行中の停止処理（停止が重ねて呼ばれた場合に、1回にまとめる）
  private stopPromise: Promise<void> | null = null;
  // Auto On中か（停止時に、Auto Offの処理が必要かの判定用）
  private isAutoOn = false;

  /**
   * @param transceiverConfig 無線機設定
   * @param protocol 機種ごとのCAT制御
   * @param stopBits シリアルのストップビット
   */
  public constructor(transceiverConfig: AppConfigTransceiver, protocol: TransceiverYaesuProtocol, stopBits: 1 | 2 = 1) {
    super(transceiverConfig);
    this.protocol = protocol;
    this.stopBits = stopBits;
    this.io = new TransceiverYaesuSerialIo({
      send: (bytes) => this.sendSerial(bytes),
      extractFrames: (buffer) => this.protocol.extractFrames(buffer),
      onNotify: (frame) => this.onNotifyFrame(frame),
      interCommandDelayMs: protocol.interCommandDelayMs,
    });
  }

  /**
   * デバイスの接続を開始する
   */
  public override async start(): Promise<ApiResponse<void>> {
    // 停止処理中の場合は、完了を待つ
    if (this.stopPromise) {
      await this.stopPromise;
    }
    this.isStopping = false;

    try {
      // ロック取得（開始処理の途中で停止された場合に、停止処理を待たせるため）
      await this.lock.acquire(-1);
      return await this.doStart();
    } finally {
      this.lock.release();
    }
  }

  /**
   * デバイスの接続を開始する（本体）
   */
  private async doStart(): Promise<ApiResponse<void>> {
    this.state.resetAll();
    this.io.reset();
    this.waitTimer.release();
    this.cycleCount = 0;
    this.isAutoOn = false;

    // シリアルオープン
    await this.openSerial(this.stopBits);

    // 起動時の応答タイムアウト制御用
    this.startSec = new Date().getTime() / 1000;

    // 無線機の初期化
    await this.protocol.init(this.io);

    // 開始処理の途中で停止された場合は、定期処理を開始しない（切断は、停止処理で行われる）
    if (this.isStopping) {
      return new ApiResponse(true);
    }

    // 現状の周波数、モードを取得し、画面に反映させる
    const rx = await this.protocol.readRx(this.io);
    if (rx) {
      this.applyRx(rx.freqHz, rx.modeText, true);
    }
    if (this.isStopping) {
      return new ApiResponse(true);
    }

    // 一定間隔で無線機の周波数、モードの設定／取得を行う
    const interval = parseFloat(this.transceiverConfig.autoTrackingIntervalSec) * 1000;
    this.sendAndRecvTimer = setInterval(() => {
      void this.onTimer();
    }, interval);

    AppMainLogger.info(`無線機の監視と送信準備完了。制御間隔：${this.transceiverConfig.autoTrackingIntervalSec}Sec`);

    return new ApiResponse(true);
  }

  /**
   * デバイスの切断などを行う
   * 停止が重ねて呼ばれた場合は、実行中の停止処理の完了を待つ。
   */
  public override async stop(): Promise<void> {
    if (!this.stopPromise) {
      this.stopPromise = this.doStop().finally(() => {
        this.stopPromise = null;
      });
    }
    await this.stopPromise;
  }

  /**
   * デバイスの切断などを行う（本体）
   * VFOを切り替えた状態で切断しないよう、実行中の処理の完了を待ってから、切断する。
   */
  private async doStop(): Promise<void> {
    AppMainLogger.info(`無線機の接続を停止します。`);
    this.isStopping = true;
    this.unsetCallback();

    // 定期処理を停止
    this.cancelTimer();

    try {
      // ロック取得（実行中の処理の完了を待つ。待機の上限を超えた場合は、完了を待たずに切断する）
      await this.lock.acquire(-1);

      if (this.isReady()) {
        await this.cleanupOnStop();
      }

      this.waitTimer.release();
      await super.stop();
    } finally {
      this.lock.release();
    }
  }

  /**
   * 停止時の、無線機の後始末を行う（トーンOff→モードOff→プロトコルの終了処理の順）
   * いずれかでエラーが起きた場合も、残りの処理と切断は必ず行う。
   */
  private async cleanupOnStop(): Promise<void> {
    await CleanupUtil.runSteps([
      {
        name: "トーンのOff",
        run: async () => {
          if (this.isAutoOn) {
            await this.autoOffExec();
          }
        },
      },
      {
        name: "SPLITのOff",
        run: async () => {
          if (this.state.isTxRxSeparated) {
            await this.protocol.setSplit(this.io, false);
          }
        },
      },
      // VFOの復帰、自動通知の無効化など
      { name: "終了処理", run: () => this.protocol.term(this.io) },
    ]);
    this.state.satelliteMode = Constant.Transceiver.SatelliteMode.UNSET;
  }

  /**
   * 無線機との接続が準備完了かどうかを返す
   */
  public override isReady(): boolean {
    if (!this.serial) {
      return false;
    }

    return this.serial.isOpen();
  }

  /**
   * シリアルデータの受信
   */
  protected override onRecv(data: Buffer): Promise<void> {
    this.io.onRecv(data);
    return Promise.resolve();
  }

  /**
   * AutoOn時の初期処理
   */
  public override async initAutoOn(
    txFreqHz: number,
    rxFreqHz: number,
    txModeText: string,
    rxModeText: string,
    toneHz: number | null
  ): Promise<void> {
    if (!this.isReady()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");
      return;
    }

    this.comId += 1;
    try {
      // ロック取得
      await this.lock.acquire(-1);
      if (this.isStopping) {
        AppMainLogger.debug(`無線機の接続を停止中のため、Auto On処理を行いません。`);
        return;
      }

      AppMainLogger.debug(
        `無線機Auto On処理を開始します。 Rx：${rxFreqHz}/${rxModeText} Tx：${txFreqHz}/${txModeText}`
      );
      this.isAutoOn = true;

      // Rxの周波数、運用モードを設定する
      if (rxFreqHz) {
        this.state.setReqRxFreqHz(rxFreqHz, true);
      }
      this.state.setReqRxMode(rxModeText, true);

      // 無線機側でVFOが切り替えられている場合などは書き込まず、要求を保持して、定期処理で送信する
      const { canWrite } = await this.checkVfo();
      if (canWrite) {
        await this.sendRx();
      }

      // サテライトモード、SPLITモードの場合は、Txの周波数、運用モード、トーンも設定する
      if (this.state.isTxRxSeparated && !this.isStopping) {
        if (txFreqHz) {
          this.state.setReqTxFreqHz(txFreqHz, true);
        }
        this.state.setReqTxMode(txModeText, true);
        if (canWrite) {
          await this.sendTx();
        }
        await this.setupTone(txModeText, toneHz, canWrite);
      }

      AppMainLogger.debug(`無線機AutoをOnにしました。`);
    } finally {
      this.lock.release();
    }
  }

  /**
   * AutoOff
   */
  public override async autoOff(): Promise<void> {
    if (!this.isReady()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");
      return;
    }

    try {
      // ロック取得
      await this.lock.acquire(-1);
      // memo: 停止の前に受け付けたAutoOffは、停止中でも最後まで行う（中断すると、トーンがOnのまま残るため）
      if (!this.isReady()) {
        AppMainLogger.debug(`無線機との接続が終了したため、Auto Off処理を行いません。`);
        return;
      }

      await this.autoOffExec();
    } finally {
      this.lock.release();
    }
  }

  /**
   * AutoOff（実行部）
   */
  private async autoOffExec(): Promise<void> {
    AppMainLogger.debug(`無線機Auto Off処理を開始します。`);
    this.isAutoOn = false;
    // トーンOff
    const { canWrite } = await this.checkVfo();
    await this.setTone(null, canWrite);
    AppMainLogger.debug(`無線機AutoをOffにしました。`);
  }

  /**
   * 無線機に周波数を設定する
   * memo: 設定したい値の保持のみが行われる。無線機への送信は一定時間間隔で別メソッドにて行われる。
   * @param {(UplinkType | DownlinkType)} freqModel 周波数設定
   * @param {boolean} isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public override setFreq(freqModel: UplinkType | DownlinkType, isForce: boolean = false): Promise<void> {
    // シリアル未接続の場合は処理終了
    if (!this.isReady()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");
      return Promise.resolve();
    }

    if ("uplinkHz" in freqModel && freqModel.uplinkHz) {
      this.state.setReqTxFreqHz(freqModel.uplinkHz, isForce);
    } else if ("downlinkHz" in freqModel && freqModel.downlinkHz) {
      this.state.setReqRxFreqHz(freqModel.downlinkHz, isForce);
    }
    return Promise.resolve();
  }

  /**
   * 無線機に運用モードを設定する
   * memo: 設定したい値の保持のみが行われる。無線機への送信は一定時間間隔で別メソッドにて行われる。
   * @param {(UplinkType | DownlinkType)} modeModel 運用モード設定
   */
  public override setMode(modeModel: UplinkType | DownlinkType): Promise<void> {
    // シリアル未接続の場合は処理終了
    if (!this.isReady()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");
      return Promise.resolve();
    }

    if ("uplinkMode" in modeModel) {
      AppMainLogger.debug(`Tx運用モード設定要求：${modeModel.uplinkMode}`);
      this.state.setReqTxMode(modeModel.uplinkMode);
    } else if ("downlinkMode" in modeModel) {
      AppMainLogger.debug(`Rx運用モード設定要求：${modeModel.downlinkMode}`);
      this.state.setReqRxMode(modeModel.downlinkMode);
    }
    return Promise.resolve();
  }

  /**
   * サテライトモードを設定する（SATELLITE、SPLITのいずれも、無線機のSPLIT機能で実現する）
   * @param {SatelliteModeType} satelliteMode サテライトモード（未設定／SATELLITE／SPLIT）
   */
  public override async setSatelliteMode(satelliteMode: SatelliteModeType): Promise<boolean> {
    // シリアル未接続の場合は処理終了
    if (!this.isReady()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");

      // レンダラ側へシリアルが未接続であることを通知（トースト表示される）
      this.fireSerialNotConnectedMsg();
      return false;
    }

    try {
      // ロック取得
      await this.lock.acquire(-1);
      if (this.isStopping) {
        AppMainLogger.debug(`無線機の接続を停止中のため、サテライトモードを設定しません。`);
        return false;
      }

      // 同じ値が既に設定されている場合はスキップ
      // memo: 待っている間に、先に要求された切り替えで変わる場合があるため、ロックの取得後に判定する
      if (this.state.satelliteMode === satelliteMode) {
        return true;
      }

      // サテライトモードの設定を保持する
      const prevSatelliteMode = this.state.satelliteMode;
      this.state.satelliteMode = satelliteMode;
      const isTxRxSeparated = this.state.isTxRxSeparated;

      // 無線機に設定する
      // memo: SATELLITEとSPLITの切り替えでは、無線機の状態は変わらないが、Rxの通知とTxの再送信のため、同じ処理を行う
      if (!(await this.protocol.setSplit(this.io, isTxRxSeparated))) {
        AppMainLogger.warn(`サテライトモードを無線機に設定できませんでした。 ${satelliteMode}`);
        this.state.satelliteMode = prevSatelliteMode;
        return false;
      }
      AppMainLogger.debug(`サテライトモード（RST→無線機） ${satelliteMode}`);

      // VFOずれは、モードごとに判定の方法が異なるため、検知し直す
      this.state.isVfoShifted = false;
      if (!isTxRxSeparated) {
        // トーンの再試行は、RxとTxを別々に扱うモードの間のみ行う
        this.state.pendingTone = null;
      }

      // RxとTxを別々に扱うモードになった場合は、Txの周波数、運用モードを次の定期処理で必ず送信する
      if (isTxRxSeparated) {
        this.state.resetLastSentTxFreqHz();
        if (this.state.getReqTxFreqHz()) {
          this.state.setReqTxFreqHz(this.state.getReqTxFreqHz(), true);
        }
        if (this.state.getReqTxMode()) {
          this.state.setReqTxMode(this.state.getReqTxMode(), true);
        }
      }

      // 現状の周波数、モードを取得し、画面に反映させる（サテライトモードのOn/Offによって、通知先（アップリンク／ダウンリンク）が変わるため）
      const { canWrite, rx } = this.isVfoCheckTarget()
        ? await this.checkVfo()
        : { canWrite: true, rx: await this.protocol.readRx(this.io) };
      if (rx && canWrite) {
        this.applyRx(rx.freqHz, rx.modeText, true);
      }
    } finally {
      this.lock.release();
    }

    return true;
  }

  /**
   * 定期処理のタイマー
   */
  private async onTimer(): Promise<void> {
    // 無線機との接続が準備完了でない場合は処理終了
    if (!this.isReady()) {
      // シリアル未接続メッセージをレンダラ側へ通知
      this.fireSerialNotConnectedMsg();
      // 定期処理を停止
      this.cancelTimer();
      return;
    }

    // 前回処理が終わっていない場合はスキップ
    if (this.lock.isLocked()) {
      return;
    }

    this.comId += 1;
    try {
      // ロック取得
      await this.lock.acquire(this.comId);
      if (this.isStopping) {
        return;
      }

      await this.sendAndRecvForLoop();
    } finally {
      this.lock.release();
    }
  }

  /**
   * 定期処理を停止する
   */
  private cancelTimer(): void {
    if (this.sendAndRecvTimer) {
      clearInterval(this.sendAndRecvTimer);
      this.sendAndRecvTimer = null;

      AppMainLogger.info(`無線機の監視とデータの送信を停止しました。`);
    }
  }

  /**
   * （定期処理）無線機への周波数、モードの設定と、無線機側の操作の検知を行う
   */
  private async sendAndRecvForLoop(): Promise<void> {
    // 起動時の応答タイムアウトの判定
    if (!(await this.checkRecvTimeout())) {
      return;
    }

    this.cycleCount += 1;

    // 無線機側の操作の後は、RSTから無線機への送信を一時停止する
    const isWaiting = this.waitTimer.isWaiting();
    // 自動通知（AI）で無線機側の操作を検知する機種は、一時停止中は何もしない（通知の受信で、一時停止の時間が更新される）
    if (isWaiting && this.protocol.supportsAutoInfo) {
      return;
    }

    // VFOを切り替えながら書き込む機種は、書き込みの前に、VFOずれを確認する
    if (this.isVfoCheckTarget()) {
      await this.sendAndRecvWithVfoCheck(isWaiting);
      return;
    }

    // RSTから無線機への送信（Rx、Tx）
    let isRxSent = false;
    if (!isWaiting) {
      isRxSent = await this.sendRx();
      await this.sendTxAndPendingTone();
    }
    if (this.isStopping) {
      return;
    }

    // 無線機側の操作の検知（定期読み取り）
    // memo: Rxを設定した直後の周期は、反映前の値を無線機側の操作と誤認しないよう、読み取りを行わない
    if (!isRxSent && this.cycleCount % this.protocol.pollEveryCycles === 0) {
      await this.protocol.refreshAutoInfo(this.io);
      const rx = await this.protocol.readRx(this.io);
      if (rx) {
        this.applyRx(rx.freqHz, rx.modeText, false);
      }
    }
  }

  /**
   * （定期処理）VFOずれを確認した上で、無線機への周波数、モード、トーンの設定と、無線機側の操作の検知を行う
   * VFOずれの検知中、送信中、読み取りの失敗時は、何も書き込まず、要求を保持して、次の周期に再試行する。
   * 無線機側の操作は、書き込みの前に検知する（ドップラーシフト補正などで毎周期Rxを書き込む間も、操作を上書きしないため）。
   * @param isWaiting 無線機側の操作の後の、送信の一時停止中か（読み取りのみ行う）
   */
  private async sendAndRecvWithVfoCheck(isWaiting: boolean): Promise<void> {
    const wasVfoShifted = this.state.isVfoShifted;
    const { canWrite, rx } = await this.checkVfo();
    if (!canWrite || !rx) {
      return;
    }

    // 無線機側で周波数が変更された場合は、未送信の要求より、無線機側の操作を優先する
    // memo: AutoOnなどの強制設定の要求がある場合と、VFOずれから復帰した周期は、RST側の要求を優先する
    if (!wasVfoShifted && !this.state.isReqRxFreqForce && this.isRxFreqOperated(rx.freqHz)) {
      this.state.cancelReqRxFreq();
    }
    this.applyRx(rx.freqHz, rx.modeText, false);

    // 一時停止中、または今回の読み取りで無線機側の操作を検知した場合は、書き込まない
    if (isWaiting || this.waitTimer.isWaiting()) {
      return;
    }

    await this.sendRx();
    await this.sendTxAndPendingTone();
  }

  /**
   * （定期処理）Txの要求と、保留しているトーンを、無線機へ送信する
   * 停止中の場合は、切断を待たせないよう、途中で終了する。
   */
  private async sendTxAndPendingTone(): Promise<void> {
    if (this.isStopping) {
      return;
    }
    await this.sendTx();

    if (this.state.pendingTone && !this.isStopping) {
      await this.setTone(this.state.pendingTone.toneHz, true);
    }
  }

  /**
   * 読み取ったRx周波数が、無線機側の操作で変更されたものか（最後に読み取った、または書き込んだ値と異なるか）を返す
   * アマチュアバンドをまたぐ変化は、VFOの切り替えの可能性があるため、対象としない。
   */
  private isRxFreqOperated(freqHz: number): boolean {
    const prevFreqHz = this.state.getRecvRxFreqHz();
    const recvFreqHz = this.roundFreq(freqHz);
    return prevFreqHz !== 0 && recvFreqHz !== prevFreqHz && !this.isVfoJump(prevFreqHz, recvFreqHz);
  }

  /**
   * VFOずれの確認が必要な状態か（VFOを切り替えながら書き込む機種で、SATELLITE、SPLITの場合のみ）
   */
  private isVfoCheckTarget(): boolean {
    return this.state.isTxRxSeparated && typeof this.protocol.isTransmitting === "function";
  }

  /**
   * 表示中のVFOを読み取り、無線機へ書き込んでよいかを確認する。VFOずれの検知、復帰もここで行う
   * @returns canWrite：書き込んでよい場合はtrue（確認が不要な機種・状態では、読み取りを行わず常にtrue）、rx：読み取った値
   */
  private async checkVfo(): Promise<{ canWrite: boolean; rx: YaesuRxStatus | null }> {
    if (!this.isVfoCheckTarget()) {
      return { canWrite: true, rx: null };
    }

    // SPLITモードでは、送信中に読み取ったTxの周波数を、バンドの違いで区別できないため、受信中のみ読み取る
    if (this.state.isSplitMode && (await this.protocol.isTransmitting?.(this.io)) !== false) {
      AppMainLogger.debug(`送信中、または送信状態を取得できないため、無線機の読み取りと設定を見送ります。`);
      return { canWrite: false, rx: null };
    }

    const rx = await this.protocol.readRx(this.io);
    if (!rx) {
      AppMainLogger.debug(`表示中のVFOを確認できないため、無線機への設定を見送ります。`);
      return { canWrite: false, rx: null };
    }

    // VFOずれの検知中は、Rx VFOに戻るまで書き込まない
    if (this.state.isVfoShifted) {
      const isRestored = this.state.isRxVfoFreq(rx.freqHz);
      if (isRestored) {
        this.onVfoRestored();
      }
      return { canWrite: isRestored, rx };
    }

    if (!this.state.isTxVfoFreq(rx.freqHz)) {
      return { canWrite: true, rx };
    }

    // 送信中は、SPLITにより、Tx VFOの周波数が返る可能性があるため、VFOずれとはしない
    // memo: 読み取りの直後に受信へ戻った場合の誤検知を防ぐため、受信中であることを確認した後に、読み取り直す
    if ((await this.protocol.isTransmitting?.(this.io)) === false) {
      const retry = await this.protocol.readRx(this.io);
      if (retry && this.state.isTxVfoFreq(retry.freqHz)) {
        this.onVfoShifted(retry.freqHz);
      }
    }
    return { canWrite: false, rx };
  }

  /**
   * VFOずれを検知した場合の処理
   */
  private onVfoShifted(freqHz: number): void {
    this.state.isVfoShifted = true;
    AppMainLogger.warn(
      `無線機のVFOが切り替えられたため、無線機への設定を停止します。Rx=${this.state.getRecvRxFreqHz()}Hz, 表示中=${freqHz}Hz`
    );
    this.fireNotice(Constant.GlobalEvent.NOTICE_ERR, I18nMsgs.TRANSCEIVER_VFO_SHIFTED);
  }

  /**
   * VFOずれから復帰した場合の処理
   */
  private onVfoRestored(): void {
    this.state.isVfoShifted = false;
    AppMainLogger.info(`無線機のVFOが元に戻ったため、無線機への設定を再開します。`);
    this.fireNotice(Constant.GlobalEvent.NOTICE_INFO, I18nMsgs.TRANSCEIVER_VFO_RESTORED);

    // 検知中に、無線機側でTx VFOの値が変更された可能性があるため、Txは必ず送信する
    // memo: Rxは、検知中の要求が保持されているため、要求がある場合のみ送信される
    if (this.state.getReqTxFreqHz()) {
      this.state.setReqTxFreqHz(this.state.getReqTxFreqHz(), true);
    }
    this.state.setReqTxMode(this.state.getReqTxMode(), true);
  }

  /**
   * 通知メッセージをレンダラ側へ通知する（トースト表示される）
   */
  private fireNotice(type: MessageModel["type"], msg: I18nMsgItem): void {
    fireIpcEvent("onNoticeMessage", new MessageModel(type, I18nUtil4Main.getMsg(msg)));
  }

  /**
   * Rxの周波数、運用モードの要求を、無線機へ送信する
   * @returns 周波数、または運用モードを送信した場合はtrue
   */
  private async sendRx(): Promise<boolean> {
    if (!this.state.isRxUpdate()) {
      return false;
    }

    if (!this.protocol.isFreqShiftedByMode) {
      const isFreqSent = await this.sendRxFreq();
      const isModeSent = await this.sendRxMode();
      return isFreqSent || isModeSent;
    }

    // 運用モードの変更で周波数が動く機種は、運用モード→周波数の順に送信する
    const isModeSent = await this.sendRxMode();
    if (isModeSent && !this.state.isReqRxFreqUpdate && this.state.getRecvRxFreqHz()) {
      // 運用モードのみの変更の場合は、変更前の周波数を設定し直す
      this.state.setReqRxFreqHz(this.state.getRecvRxFreqHz(), true);
    }
    const isFreqSent = await this.sendRxFreq();
    return isModeSent || isFreqSent;
  }

  /**
   * 要求を無線機へ送信し、送信できた場合は、要求を解除する
   * 送信に失敗した場合、および送信の完了を待つ間に新しい要求が届いた場合は、要求を残し、次の周期に送信する。
   * @returns 送信できた場合はtrue
   */
  private async sendReq(item: YaesuReqItem, send: () => Promise<boolean>): Promise<boolean> {
    const seq = this.state.beginSend(item);
    let isSent = false;
    try {
      isSent = await send();
    } finally {
      this.state.endSend(item, seq, isSent);
    }
    return isSent;
  }

  /**
   * Rxの周波数の要求を、無線機へ送信する
   * @returns 送信した場合はtrue
   */
  private async sendRxFreq(): Promise<boolean> {
    if (this.state.isReqRxFreqUpdate) {
      const freqHz = this.state.getReqRxFreqHz();
      AppMainLogger.debug(`${this.comId}：Rx周波数（RST→無線機） ${freqHz}`);
      if (await this.sendReq("rxFreq", () => this.protocol.setFreq(this.io, "RX", freqHz))) {
        // 無線機の分解能に丸めた値を、無線機側の値として保持する（次の読み取りで、変化と誤認しないため）
        const rounded = this.roundFreq(freqHz);
        this.state.setRecvRxFreqHz(rounded);
        this.state.markRxSent(rounded, null);
        return true;
      }
    }
    return false;
  }

  /**
   * Rxの運用モードの要求を、無線機へ送信する
   * @returns 送信した場合はtrue
   */
  private async sendRxMode(): Promise<boolean> {
    if (this.state.isReqRxModeUpdate) {
      const modeText = this.state.getReqRxMode();
      AppMainLogger.debug(`${this.comId}：Rx運用モード（RST→無線機） ${modeText}`);
      if (await this.sendReq("rxMode", () => this.protocol.setMode(this.io, "RX", modeText))) {
        this.state.markRxSent(null, modeText);
        return true;
      }
    }
    return false;
  }

  /**
   * Txの周波数、運用モードの要求を、無線機へ送信する（SATELLITE、SPLITの場合のみ）
   */
  private async sendTx(): Promise<void> {
    if (!this.state.isTxRxSeparated || !this.state.isTxUpdate()) {
      return;
    }

    if (!this.protocol.isFreqShiftedByMode) {
      await this.sendTxFreq();
      await this.sendTxMode();
      return;
    }

    // 運用モードの変更で周波数が動く機種は、運用モード→周波数の順に送信する
    if (this.state.isReqTxModeUpdate) {
      if (!(await this.sendTxMode())) {
        // 運用モードを設定できなかった場合（送信中など）は、次の周期に、両方を送信する
        return;
      }
      if (this.state.getReqTxFreqHz()) {
        // 運用モードのみの変更の場合も、周波数を設定し直す
        this.state.setReqTxFreqHz(this.state.getReqTxFreqHz(), true);
      }
    }
    await this.sendTxFreq();
  }

  /**
   * Txの周波数の要求を、無線機へ送信する
   */
  private async sendTxFreq(): Promise<void> {
    if (this.state.isReqTxFreqUpdate) {
      const freqHz = this.state.getReqTxFreqHz();
      // 前回送信した値からの変化が小さい場合は、送信しない（Tx周波数の設定が受信に影響する機種で、設定の頻度を抑えるため）
      const thresholdHz = this.protocol.getTxFreqSendThresholdHz(this.state.currentTxMode);
      if (!this.state.shouldSendTxFreq(thresholdHz)) {
        this.state.skipTxFreq();
      } else {
        AppMainLogger.debug(`${this.comId}：Tx周波数（RST→無線機） ${freqHz}`);
        if (await this.sendReq("txFreq", () => this.protocol.setFreq(this.io, "TX", freqHz))) {
          this.state.markTxFreqSent(freqHz, this.roundFreq(freqHz));
        }
      }
    }
  }

  /**
   * Txの運用モードの要求を、無線機へ送信する
   * @returns 送信した場合はtrue
   */
  private async sendTxMode(): Promise<boolean> {
    if (this.state.isReqTxModeUpdate) {
      const modeText = this.state.getReqTxMode();
      AppMainLogger.debug(`${this.comId}：Tx運用モード（RST→無線機） ${modeText}`);
      return await this.sendReq("txMode", () => this.protocol.setMode(this.io, "TX", modeText));
    }
    return false;
  }

  /**
   * TONE設定を無線機に送信する
   */
  private async setupTone(modeText: string | null, toneHz: number | null, canWrite: boolean): Promise<void> {
    // 運用モードがTONE設定可能なモードでない場合（FM、FM-D以外の場合）はTONE Offを送信して処理終了
    // memo: FM、FM-DでのみTONE設定が可能なため
    if (modeText !== Constant.Transceiver.OpeMode.FM && modeText !== Constant.Transceiver.OpeMode.FM_D) {
      await this.setTone(null, canWrite);
      return;
    }

    AppMainLogger.debug(`TONE設定（RST→無線機） ${toneHz ? toneHz : "Off"}`);
    await this.setTone(toneHz ? toneHz : null, canWrite);
  }

  /**
   * トーンを無線機に設定する
   * SATELLITE、SPLITで、設定できなかった場合は、保留し、定期処理で再試行する。
   * @param canWrite 無線機へ書き込んでよいか
   */
  private async setTone(toneHz: number | null, canWrite: boolean): Promise<void> {
    const isDone = canWrite && (await this.protocol.setTone(this.io, toneHz));
    this.state.pendingTone = !isDone && this.state.isTxRxSeparated ? { toneHz } : null;
  }

  /**
   * 無線機から受信したRxの周波数、運用モードを処理する
   * 無線機側の操作で変更されたと判断した場合は、RST側へ通知し、RSTから無線機への送信を一時停止する。
   * @param freqHz 周波数（Hz）。通知されていない場合はnull
   * @param modeText 運用モード。通知されていない場合、およびRSTで扱えないモードの場合はnull
   * @param isInitial 起動時、およびサテライトモード切替時の取得か（変化の有無によらず通知し、一時停止はしない）
   */
  private applyRx(freqHz: number | null, modeText: string | null, isInitial: boolean): void {
    let isFreqChanged = false;
    let isModeChanged = false;
    let rxFreqHz = this.state.getRecvRxFreqHz();

    // 周波数
    // memo: RST側から周波数の設定要求がある場合は、RST側を優先し、無線機からの受信データは無視する。
    if (freqHz !== null && freqHz > 0 && !this.state.isReqRxFreqUpdate) {
      const recvFreqHz = this.roundFreq(freqHz);

      // 前回の値から、アマチュアバンドをまたぐ変化があった場合は、無線機側でVFOが切り替えられたとみなし、反映しない
      if (!isInitial && this.isVfoJump(this.state.getRecvRxFreqHz(), recvFreqHz)) {
        AppMainLogger.warn(
          `無線機のVFOが切り替えられた可能性があるため、無線機から取得した周波数を反映しません。前回=${this.state.getRecvRxFreqHz()}Hz, 今回=${recvFreqHz}Hz`
        );
        return;
      }

      if (isInitial) {
        isFreqChanged = true;
      } else if (recvFreqHz !== this.state.getRecvRxFreqHz() && !this.state.isEchoOfSentRxFreq(recvFreqHz)) {
        isFreqChanged = true;
      }
      this.state.setRecvRxFreqHz(recvFreqHz);
      rxFreqHz = recvFreqHz;
    }

    // 運用モード
    // memo: RST側から運用モードの設定要求がある場合は、RST側を優先し、無線機からの受信データは無視する。
    if (modeText && !this.state.isReqRxModeUpdate) {
      const resolved = this.protocol.resolveRecvMode(modeText, this.state.currentRxMode);
      if (isInitial) {
        isModeChanged = true;
      } else if (resolved !== this.state.currentRxMode && !this.state.isEchoOfSentRxMode(resolved)) {
        isModeChanged = true;
      }
      this.state.currentRxMode = resolved;
    }

    if (isFreqChanged) {
      AppMainLogger.debug(`${this.comId}：Rx周波数（無線機→RST） ${rxFreqHz}`);
      this.notifyFreq(rxFreqHz);
      if (!isInitial) {
        // 無線機側の操作の場合は、レンダラ側のドップラーシフト補正を待機させ、RSTからの送信を一時停止する
        this.notifyDopplerShiftWaiting();
        this.waitTimer.start(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      }
    }
    if (isModeChanged) {
      AppMainLogger.debug(`${this.comId}：Rx運用モード（無線機→RST） ${this.state.currentRxMode}`);
      this.notifyMode(this.state.currentRxMode);
      if (!isInitial) {
        this.waitTimer.start(Constant.Transceiver.TRANSCEIVE_MODE_WAIT_MS);
      }
    }
  }

  /**
   * 無線機から取得した周波数が、無線機側でVFOが切り替えられたことによる変化かを判定する
   * 前回の値、およびRSTが直近に要求したRx周波数のいずれとも、アマチュアバンドが異なる場合は、VFOが切り替えられたとみなす。
   * memo: RSTが別のバンドの周波数を設定した直後の読み取りを、VFOの切り替えと誤認しないため、RSTの要求値も比較する。
   */
  private isVfoJump(prevFreqHz: number, recvFreqHz: number): boolean {
    // 前回の値が未取得の場合は判定しない
    if (!prevFreqHz) {
      return false;
    }

    const recvBand = TransceiverUtil.analizeAmateurBandRange(recvFreqHz);
    if (recvBand === TransceiverUtil.analizeAmateurBandRange(prevFreqHz)) {
      return false;
    }

    const reqFreqHz = this.state.getReqRxFreqHz();
    if (reqFreqHz && recvBand === TransceiverUtil.analizeAmateurBandRange(reqFreqHz)) {
      return false;
    }

    return true;
  }

  /**
   * 周波数を、無線機のCAT周波数の分解能に丸める
   */
  private roundFreq(freqHz: number): number {
    const resolution = this.protocol.freqResolutionHz;
    return Math.round(freqHz / resolution) * resolution;
  }

  /**
   * 無線機から受信した周波数をレンダラ側へ通知する
   * サテライトモードOffの場合はアップリンク、SATELLITE、SPLITの場合はダウンリンクとして通知する。
   */
  private notifyFreq(freqHz: number): void {
    if (!this.freqCallback) {
      return;
    }

    const res = new ApiResponse<UplinkType | DownlinkType>(true);
    if (this.state.isTxRxSeparated) {
      res.data = { downlinkHz: freqHz, downlinkMode: "" } as DownlinkType;
    } else {
      res.data = { uplinkHz: freqHz, uplinkMode: "" } as UplinkType;
    }
    this.freqCallback(res);
  }

  /**
   * 無線機から受信した運用モードをレンダラ側へ通知する
   * サテライトモードOffの場合はアップリンク、SATELLITE、SPLITの場合はダウンリンクとして通知する。
   */
  private notifyMode(modeText: string): void {
    if (!this.modeCallback) {
      return;
    }

    const res = new ApiResponse<UplinkType | DownlinkType>(true);
    if (this.state.isTxRxSeparated) {
      res.data = { downlinkHz: null, downlinkMode: modeText } as DownlinkType;
    } else {
      res.data = { uplinkHz: null, uplinkMode: modeText } as UplinkType;
    }
    this.modeCallback(res);
  }

  /**
   * 応答待ちではないフレーム（自動通知）の受信
   */
  private onNotifyFrame(frame: Buffer): void {
    const notifies: YaesuNotify[] = this.protocol.parseNotify(frame);
    for (const notify of notifies) {
      switch (notify.type) {
        case "FREQ":
          this.applyRx(notify.freqHz, null, false);
          break;
        case "MODE":
          this.applyRx(null, notify.modeText, false);
          break;
        case "ERROR":
          AppMainLogger.warn(`無線機からエラー応答を受信しました。 ${frame.toString("ascii")}`);
          break;
      }
    }
  }

  /**
   * 起動時の応答タイムアウトチェック
   * 起動から一定時間が経過しても、無線機から一度も受信がない場合は、定期処理とシリアル接続を停止し、
   * レンダラ側へ受信タイムアウトを通知する（ボーレートの設定違い、無線機の電源Offなどが想定される）。
   * @returns タイムアウトしていない場合はtrue
   */
  private async checkRecvTimeout(): Promise<boolean> {
    // 既にデータ受信済みであればOK
    if (this.io.hasReceived()) {
      return true;
    }

    // タイムアウト前の場合はOK
    const nowSec = new Date().getTime() / 1000;
    if (this.startSec + RECV_TIMEOUT_SEC_FOR_BOOT > nowSec) {
      return true;
    }

    // タイムアウト
    AppMainLogger.warn(
      `無線機への接続開始から${RECV_TIMEOUT_SEC_FOR_BOOT}秒経過しましたが、無線機から応答がないため、無線機の監視を停止します。`
    );

    // 定期処理を停止し、シリアルを切断する
    this.cancelTimer();
    await super.stop();

    // コールバック呼び出し
    this.notifyRecvTimeoutError();

    return false;
  }
}
