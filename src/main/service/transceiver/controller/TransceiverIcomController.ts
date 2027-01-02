import CommonUtil from "@/common/CommonUtil.js";
import Constant from "@/common/Constant.js";
import { synchronized } from "@/common/decorator/synchronized.js";
import { AppConfigTransceiver } from "@/common/model/AppConfigModel.js";
import { DownlinkType, SatelliteModeType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import { ApiResponse } from "@/common/types/types.js";
import TransceiverUtil from "@/common/util/TransceiverUtil.js";
import TransceiverIcomCmdMaker, { CivCommand } from "@/main/service/transceiver/controller/TransceiverIcomCmdMaker.js";
import TransceiverIcomRecvParser from "@/main/service/transceiver/controller/TransceiverIcomRecvParser.js";
import {
  getIcomSplitSpec,
  getIcomSplitTxThresholdHz,
  type IcomSplitSpec,
} from "@/main/service/transceiver/controller/TransceiverIcomSplitSpec.js";
import TransceiverIcomState from "@/main/service/transceiver/controller/TransceiverIcomState.js";
import TransceiverLock from "@/main/service/transceiver/controller/TransceiverLock.js";
import TransceiverSerialControllerBase from "@/main/service/transceiver/controller/TransceiverSerialControllerBase.js";
import TransceiverWaitTimer from "@/main/service/transceiver/controller/TransceiverWaitTimer.js";
import AppMainLogger from "@/main/util/AppMainLogger.js";
import CleanupUtil from "@/main/util/CleanupUtil.js";

// 受信タイムアウト（秒）（起動時）
const RECV_TIEOUT_SEC_FOR_BOOT = 2;
// 受信タイムアウト（ミリ秒）（通常のデータ受信時）
const RECV_TIMEOUT_MSEC = 100;
// 無線機へのコマンド送信リトライ回数
const MAX_CMD_SEND_RETRY_COUNT = 3;

// 送受信制御用・コマンド種別
type CommandType =
  | "GET_FREQ"
  | "GET_MODE"
  | "GET_DATA_MODE"
  | "GET_BAND"
  | "GET_TX_STATUS"
  | "GET_SATELLITE_MODE"
  | "SET_FREQ"
  | "SET_MODE"
  | "SET_DATA_MODE"
  | "SWITCH"
  | "SET_TONE"
  // OK/NGの応答だけを待つ設定（SPLIT用）。待機中に受信したトランシーブのデータを、応答と取り違えないようにする
  | "SET_ACK";
// 送受信制御用・無線機から応答があるコマンド種別
const responsiveCmds = [
  "GET_FREQ",
  "GET_MODE",
  "GET_DATA_MODE",
  "GET_BAND",
  "GET_TX_STATUS",
  "GET_SATELLITE_MODE",
  "SET_MODE",
  "SET_DATA_MODE",
  "SWITCH",
  "SET_ACK",
];

// 受信コールバックの制御用
type RecvCallBackType = {
  reqCommandType: CommandType;
  isResponsive: boolean;
};

/**
 * ICOM無線機のコントローラ
 */
export default class TransceiverIcomController extends TransceiverSerialControllerBase {
  // 無線機との送受信の排他制御用
  private lock = new TransceiverLock();

  // 通信管理ID
  private comId = 0;

  // 無線機の操作タイマー（setInterval向け）
  private sendAndRecvTimer: NodeJS.Timeout | null = null;

  // ICOM無線機のCI-Vアドレス
  private civAddress: number = 0;

  // コマンド生成
  private cmdMaker: TransceiverIcomCmdMaker;

  // SPLITの機種ごとの仕様（SPLITに対応していない機種の場合はnull）
  private readonly splitSpec: IcomSplitSpec | null;

  // 無線機から受信したデータ
  private recvBuffer = "";

  // 無線機からの受信コールバック制御用
  private recvCallbackType: RecvCallBackType | null = null;
  private recvCallback: ((recvData: string, recvCmdType: string) => void) | null = null;

  // RST側と無線機側の周波数、モードの状態の保持
  private state = new TransceiverIcomState();

  // 受信タイムアウト制御用
  private startSec = 0;
  private isReceived = false;

  // 無線機からのデータ(トランシーブ)受信があった場合に、RSTからの送信を一時停止するためのタイマー
  private waitTimer = new TransceiverWaitTimer();

  // 停止処理中か（停止処理中は、新しい処理を受け付けず、実行中の処理は区切りのよいところで終了する）
  private isStopping = false;
  // 実行中の停止処理
  private stopPromise: Promise<void> | null = null;
  // Auto On中か（停止時に、Auto Offの処理が必要かの判定用）
  private isAutoOn = false;
  // SPLITでAuto Onにしたときの、Txのトーン（Auto On中にSPLITへ戻した場合に、設定し直すため。トーンOffの場合はnull）
  private splitAutoToneHz: number | null = null;

  public constructor(transceiverConfig: AppConfigTransceiver) {
    super(transceiverConfig);
    this.state.resetAll();
    this.civAddress = parseInt(transceiverConfig.civAddress.toLowerCase(), 16);
    this.cmdMaker = new TransceiverIcomCmdMaker(this.civAddress, transceiverConfig.transceiverId);
    this.splitSpec = getIcomSplitSpec(transceiverConfig.transceiverId);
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
      // ロック取得（初期化の途中で、モードの切り替えなどが行われないようにするため。途中で停止された場合に、停止処理を待たせるため）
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
    this.recvCallbackType = null;
    this.recvCallback = null;
    this.isAutoOn = false;

    // シリアルオープン
    await this.openSerial();

    // タイムアウト制御用
    this.startSec = new Date().getTime() / 1000;
    this.isReceived = false;

    // 無線機の初期化
    await this.initTranceiver();

    // 初期化の途中で停止された場合は、定期処理を開始しない（切断は、停止処理で行われる）
    if (this.isStopping) {
      return new ApiResponse(true);
    }

    // 一定間隔で無線機の周波数設定／取得コマンドを送信する
    // メインバンドの処理を設定値（autoTrackingIntervalSec）秒ごとに行う。
    // 無線機側の周波数変更操作への影響を最小限にするため、サブバンドへの切り替えはメインの処理前に一瞬だけ行う
    const interval = parseFloat(this.transceiverConfig.autoTrackingIntervalSec) * 1000;
    this.sendAndRecvTimer = setInterval(() => {
      void (async () => {
        // 無線機との接続が準備完了でない場合は処理終了
        if (!this.isReady()) {
          // シリアル未接続メッセージをレンダラ側へ通知
          this.fireSerialNotConnectedMsg();
          // 定期コマンド送信を停止
          this.cancelTimer();
          return;
        }

        // 無線機からの周波数データ(トランシーブ)受信があった場合はドップラーシフトを待機する
        if (this.waitTimer.isWaiting()) {
          // AppMainLogger.debug(`定期送受信 スキップ（無線機への送信を一時停止中）`);
          return;
        }

        // 前回処理が終わっていない場合はスキップ
        if (this.lock.isLocked()) {
          return;
        }

        this.comId += 1;
        const comId = this.comId;

        try {
          // ロック取得
          await this.lock.acquire(comId);
          if (this.isStopping) {
            return;
          }

          // SPLITモードの場合は、メインバンドのVFO A/Bのみを使用する
          if (this.state.isSplitMode) {
            await this.sendAndRecvForSplit(comId);
            return;
          }

          // 前回のSPLITモードの終了時に、無線機のSPLITをOffにできていない場合は、先にOffにする
          if (!this.state.isSatelliteMode && !(await this.retrySplitOff())) {
            return;
          }

          // サテライトモードの場合のみ、サブの処理を一瞬だけ実行
          if (this.state.isSatelliteMode) {
            await this.sendAndRecvForLoop(comId, false);
          }

          // メインの処理を実行
          await this.sendAndRecvForLoop(comId, true);
        } finally {
          this.lock.release();
        }
      })();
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
   * 実行中の処理の完了を待ち、無線機の後始末をしてから切断する。切断が終わるまで、他の処理は書き込まない。
   */
  private async doStop(): Promise<void> {
    AppMainLogger.info(`無線機の接続を停止します。`);
    this.isStopping = true;

    // 定期コマンド送信を停止
    this.cancelTimer();

    try {
      // ロック取得（実行中の処理の完了を待つ。待機の上限を超えた場合は、完了を待たずに切断する）
      await this.lock.acquire(-1);

      // memo: 応答の受信にコールバックの設定が必要なため、コールバックの解除より先に行う
      if (this.isReady()) {
        await this.cleanupOnStop();
      }

      this.unsetCallback();
      await super.stop();

      // 周波数データ(トランシーブ)受信時のタイマーを停止
      this.waitTimer.release();

      this.state.endRxReadPending();
    } finally {
      this.lock.release();
    }
  }

  /**
   * 停止時の、無線機の後始末を行う（トーンOff→モードOffの順。トーンは、モードごとに使用するバンド、VFOに設定されているため）
   * いずれかでエラーが起きた場合も、残りの処理と切断は必ず行う。
   * memo: 送信中などでOffにできなかったSPLITは、次の接続時の初期化でOffにする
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
        name: "SPLIT、SATELLITEのOff",
        run: async () => {
          if (this.state.isSplitMode || this.state.isSplitOffPending) {
            await this.sendSplitOff(true);
          } else if (this.state.isSatelliteMode) {
            await this.sendAndWaitOk(this.cmdMaker.makeSetSatelliteMode(false));
          }
        },
      },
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
   * AutoOn時の初期処理
   */
  public override async initAutoOn(
    txFreqHz: number,
    rxFreqHz: number,
    txModeText: string,
    rxModeText: string,
    toneHz: number | null
  ): Promise<void> {
    try {
      // ロック取得
      await this.lock.acquire(-1);
      if (this.isStopping) {
        AppMainLogger.debug(`無線機の接続を停止中のため、Auto On処理を行いません。`);
        return;
      }

      // AutoOn時の初期処理を実行する
      this.isAutoOn = true;
      this.splitAutoToneHz = null;
      await this.initAutoOnExec(txFreqHz, rxFreqHz, txModeText, rxModeText, toneHz);
    } finally {
      this.lock.release();
    }
  }

  /**
   * AutoOn時の初期処理（実行部）
   */
  private async initAutoOnExec(
    txFreqHz: number,
    rxFreqHz: number,
    txModeText: string,
    rxModeText: string,
    toneHz: number | null
  ): Promise<void> {
    AppMainLogger.debug(`無線機Auto On処理を開始します。 Rx：${rxFreqHz}/${rxModeText} Tx：${txFreqHz}/${txModeText}`);

    if (this.state.isSplitMode) {
      await this.initAutoOnForSplit(txFreqHz, rxFreqHz, txModeText, rxModeText, toneHz);
      AppMainLogger.debug(`無線機AutoをOnにしました。`);
      return;
    }

    // RST側の周波数を保存する（バンド入れ替え判定で必要）
    this.state.setReqRxFreqHz(rxFreqHz);
    this.state.setReqTxFreqHz(txFreqHz);

    // RST側のモードを保存する（バンド入れ替え判定で必要）
    const [txModeValue, txDataMode] = this.getValFromModeText(txModeText);
    this.state.setReqTxMode(txModeValue, txDataMode, true);

    const [rxModeValue, rxDataMode] = this.getValFromModeText(rxModeText);
    this.state.setReqRxMode(rxModeValue, rxDataMode, true);

    // 無線機のSPLITのOffを保留している場合は、先にOffにする
    // memo: 送信中などでOffにできない場合は、書き込むと送信周波数が変わるおそれがあるため、要求を保持して、Offにした後の定期処理で設定する
    if (this.state.isSplitOffPending) {
      // 保持している値と同一の場合も、必ず設定する
      this.state.setReqRxFreqHz(rxFreqHz, true);
      if (!(await this.retrySplitOff())) {
        AppMainLogger.debug(`SPLITのOffを保留しているため、Rxの設定は、Offにした後の定期処理で行います。`);
        return;
      }
    }

    // メインバンドの周波数を元に、必要であればメインとサブの周波数帯の入れ替えを行う
    await this.switchBandIfNeed();

    // RST側の周波数とモードを無線機に送信する
    // memo: バンド入れ替え後のこの段階では、まだRST側の設定を反映していないため、RST側の周波数とモードを初回設定値として反映する
    // メインバンドに切り替える
    await this.switchMainBand();

    // メインバンド（Rx）の周波数を設定する
    await this.sendFreq(rxFreqHz);
    AppMainLogger.debug(`Rx周波数（RST→無線機） ${rxFreqHz}`);

    // メインバンド（Rx）のモードを設定する
    if (rxModeValue) {
      AppMainLogger.debug(`Rx運用モード（RST→無線機） ${rxModeText}`);
      const cmdData = this.cmdMaker.makeSetOpeMode(rxModeValue);
      await this.sendAndSyncRecv(cmdData, "SET_MODE");
    }

    // メインバンド（Rx）のデータモードを設定する
    AppMainLogger.debug(`Rxデータモード（RST→無線機） ${this.state.currentRxDataMode}`);
    const cmdData = this.cmdMaker.makeSetDataMode(this.state.currentRxDataMode);
    await this.sendAndSyncRecv(cmdData, "SET_DATA_MODE");

    // サブバンド
    // サテライトモードの場合は、サブバンド（Tx）の周波数とモードも設定する
    if (this.state.isSatelliteMode) {
      // サブバンドに切り替える
      await this.switchSubBand();

      // サブバンド（Tx）の周波数を設定する
      await this.sendFreq(txFreqHz);
      AppMainLogger.debug(`Tx周波数（RST→無線機） ${txFreqHz}`);

      // サブバンド（Tx）のモードを設定する
      if (txModeValue) {
        const cmdData = this.cmdMaker.makeSetOpeMode(txModeValue);
        await this.sendAndSyncRecv(cmdData, "SET_MODE");
        AppMainLogger.debug(`Tx運用モード（RST→無線機） ${txModeText}`);
      }

      // サブバンド（Tx）のデータモードを設定する
      const cmdData = this.cmdMaker.makeSetDataMode(this.state.currentTxDataMode);
      await this.sendAndSyncRecv(cmdData, "SET_DATA_MODE");
      AppMainLogger.debug(`Txデータモード（RST→無線機） ${this.state.currentTxDataMode}`);

      // サブバンド（Tx）のトーン設定
      await this.setupTone(txModeText, toneHz);
    }

    AppMainLogger.debug(`無線機AutoをOnにしました。`);
  }

  /**
   * AutoOff
   */
  public override async autoOff(): Promise<void> {
    try {
      // ロック取得
      await this.lock.acquire(-1);
      // memo: 停止の前に受け付けたAutoOffは、停止中でも最後まで行う（中断すると、トーンがOnのまま残るため）
      if (!this.isReady()) {
        AppMainLogger.debug(`無線機と接続していないため、Auto Off処理を行いません。`);
        return;
      }

      // AutoOff処理を実行する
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

    // SPLITモードの場合は、トーンを設定したVFO BのトーンをOffにする
    if (this.state.isSplitMode) {
      await this.autoOffForSplit();
      AppMainLogger.debug(`無線機AutoをOffにしました。`);
      return;
    }

    // 無線機のSPLITのOffを保留している場合は、先にOffにする（あわせて、VFO BのトーンをOffにする）
    // memo: 送信中などでOffにできない場合は、バンドを切り替えると送信に影響するため何も書き込まず、Offにするときに行う
    if (this.state.isSplitOffPending) {
      this.state.isToneOffPending = true;
      if (!(await this.retrySplitOff())) {
        AppMainLogger.debug(`SPLITのOffを保留しているため、トーンのOffは、SPLITをOffにするときに行います。`);
        return;
      }
    }

    // サブ・トーンOff
    // memo: サテライトモードOffの状態でもサブバンド側のTONEがOnのママになる場合があるため、サブ側のTONEもOffにする
    await this.switchSubBand();
    await this.sendToneOff();

    // メイン・トーンOff
    await this.switchMainBand();
    await this.sendToneOff();

    AppMainLogger.debug(`無線機AutoをOffにしました。`);
  }

  /**
   * 無線機の初期化を行う
   */
  private async initTranceiver() {
    // VFO-Aに切り替え
    const cmdData = this.cmdMaker.makeSwitchVfoA();
    await this.sendAndSyncRecv(cmdData, "SWITCH");

    // トランシーブOn
    await this.sendAndSyncRecv(this.cmdMaker.makeSetTranceive(0x01), "SWITCH");
    if (this.isStopping) {
      return;
    }

    // SPLIT Off（前回の異常終了などで、無線機がSPLITのままになっている場合のため）
    if (this.splitSpec) {
      // memo: 無応答の場合に初期化が長引くと、起動時の受信タイムアウトと判定されやすくなるため、ここではリトライしない
      const res = await this.sendAndSyncRecv(this.cmdMaker.makeSetSplit(false), "SET_ACK");
      // 送信中などで受け付けられなかった場合、および応答がない場合は、定期処理で再試行する
      this.state.isSplitOffPending = res.substring(8, 10) !== "fb";

      // 無線機がSATELLITEのままの場合（前回の終了時の状態が残っている場合など）は、SATELLITEもOffにする
      // memo: SATELLITE中は、SPLITのOffを受け付けない、または通常のVFOのSPLITに反映されない可能性があるため、SPLITもOffにし直す
      if (res !== "TIMEOUT") {
        const isRadioSatellite = await this.fetchIsRadioSatelliteMode();
        // memo: 取得できない場合は、SATELLITEのままの可能性があるため保留し、定期処理で取得し直す
        if (isRadioSatellite !== false) {
          this.state.isSplitOffPending = true;
        }
        if (this.state.isSplitOffPending && isRadioSatellite !== null) {
          await this.sendSplitOff();
        }
      }
    }

    if (this.isStopping) {
      return;
    }

    // サテライトモードOff
    // memo: 接続処理でロックを取得しているため、実行部を直接呼ぶ
    await this.setSatelliteModeExec(Constant.Transceiver.SatelliteMode.UNSET);

    // 現状の周波数、モードを取得し、画面に反映させる
    await this.getFreqFromIcom();
    await this.getModeFromIcom();
  }

  /**
   * 無線機側の周波数データを取得する
   */
  private async getFreqFromIcom() {
    // サテライトモードの場合は、サブ側のデータ取得も取得する
    if (this.state.isSatelliteMode) {
      // サブ側のデータ取得
      await this.switchSubBand();
      // サブ・周波数の取得
      const recvDataSubFreq = await this.sendAndSyncRecv(this.cmdMaker.makeGetFreq(), "GET_FREQ");
      this.state.setRecvTxFreqHz(TransceiverIcomRecvParser.parseFreq(recvDataSubFreq));
      AppMainLogger.debug(`Tx周波数取得要求 （無線機→RST） ${recvDataSubFreq}`);
    }

    // メイン側のデータ取得
    await this.switchMainBand();
    // メイン・周波数の取得
    const recvDataMainFreq = await this.sendAndSyncRecv(this.cmdMaker.makeGetFreq(), "GET_FREQ");
    this.state.setRecvRxFreqHz(TransceiverIcomRecvParser.parseFreq(recvDataMainFreq));
    AppMainLogger.debug(`Rx周波数取得要求 （無線機→RST） ${recvDataMainFreq}`);
  }

  /**
   * 無線機側の運用モード、データモードを取得する
   */
  private async getModeFromIcom() {
    AppMainLogger.debug(`無線機側の運用モード、データモードの取得要求を行います。`);

    // サテライトモードの場合は、サブ側のデータ取得も取得する
    if (this.state.isSatelliteMode) {
      // サブ側のデータ取得
      await this.switchSubBand();
      // サブ・周波数の取得
      const recvDataSubFreq = await this.sendAndSyncRecv(this.cmdMaker.makeGetFreq(), "GET_FREQ");
      this.state.setRecvTxFreqHz(TransceiverIcomRecvParser.parseFreq(recvDataSubFreq));
      AppMainLogger.debug(`Tx周波数 取得要求（RST→無線機）`);
      // サブ・運用モードの取得
      const recvSubMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetMode(), "GET_MODE");
      AppMainLogger.debug(`Tx運用モード 取得要求（RST→無線機）`);
      await this.handleRecvData(recvSubMode);
      // サブ・データモードの取得
      const recvSubDataMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetDataMode(), "GET_DATA_MODE");
      AppMainLogger.debug(`Txデータモード 取得要求（RST→無線機）`);
      await this.handleRecvData(recvSubDataMode);
    }

    // メイン側のデータ取得
    await this.switchMainBand();
    // メイン・周波数の取得
    const recvDataMainFreq = await this.sendAndSyncRecv(this.cmdMaker.makeGetFreq(), "GET_FREQ");
    this.state.setRecvRxFreqHz(TransceiverIcomRecvParser.parseFreq(recvDataMainFreq));
    AppMainLogger.debug(`Rx周波数 取得要求（RST→無線機）`);
    // メイン・運用モードの取得
    const recvMainMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetMode(), "GET_MODE");
    AppMainLogger.debug(`Rx運用モード 取得要求（RST→無線機）`);
    await this.handleRecvData(recvMainMode);
    // メイン・データモードの取得
    const recvMainDataMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetDataMode(), "GET_DATA_MODE");
    AppMainLogger.debug(`Rxデータモード 取得要求（RST→無線機）`);
    await this.handleRecvData(recvMainDataMode);
  }

  /**
   * 定期コマンド送信を停止
   */
  private cancelTimer() {
    // 定期コマンド送信を停止
    if (this.sendAndRecvTimer) {
      clearInterval(this.sendAndRecvTimer);
      this.sendAndRecvTimer = null;

      AppMainLogger.info(`無線機の監視とデータの送信を停止しました。`);
    }
  }

  /**
   * （メインループ向け）無線機と送受信を行う
   * @param isProcMain メインバンド側の処理か？
   * @returns
   */
  @synchronized()
  private async sendAndRecvForLoop(comId: number, isProcMain: boolean) {
    // メインバンドの周波数の設定／取得、およびモードの設定／取得を行う
    if (isProcMain) {
      await this.sendAndRecvForMainForLoop(comId);
    }

    // サテライトモードでない場合は、処理終了（サブバンドの処理は不要）
    if (!this.state.isSatelliteMode) {
      return;
    }

    // サブバンドの周波数の設定／取得、およびモードの設定／取得を行う
    if (!isProcMain) {
      await this.sendAndRecvForSubForLoop();
    }
  }

  /**
   * （メインループ向け）メインバンドの周波数の設定／取得、およびモードの設定／取得を行う
   */
  private async sendAndRecvForMainForLoop(comId: number) {
    // メイン（Rx）の周波数、モードの更新がない場合は処理終了
    if (!this.state.isRxUpdate()) {
      return;
    }

    // メインへ切り替え
    const isMainSwitched = await this.switchMainBand();

    // メインバンドの周波数を元に、必要であればメインとサブの周波数帯の入れ替えを行う
    // memo: SPLITモードの場合は、入れ替えの後にVFOとSPLITの再設定が必要なため、sendAndRecvForSplitで行う
    if (!this.state.isSplitMode) {
      await this.switchBandIfNeed();
    }

    // 無線機へ送信するRx周波数の設定
    if (this.state.isReqRxFreqUpdate) {
      // memo: 送信の完了を待つ間に新しい要求が届く場合があるため、送信する値を、開始時に控えておく
      const seq = this.state.beginSend("rxFreq");
      const freqHz = this.state.getReqRxFreqHz();
      AppMainLogger.debug(`${comId}：Rx周波数（RST→無線機） ${freqHz}`);
      await this.sendFreq(freqHz);
      this.state.endSend("rxFreq", seq);
      if (this.state.isSplitMode) {
        // 次回以降のバンド入れ替えの判定で、設定前の古い周波数を使用しないようにする
        this.state.markRxFreqSent(freqHz);
      }
    } else if (this.state.isRecvRxFreqUpdate) {
      // Rx周波数を無線機から取得
      // memo: RST側から設定した直後は、基本的に同じ値が返ってくるため、周波数の取得は行わない
      AppMainLogger.debug(`sendAndRecvForMainForLoop Rx周波数取得要求`);

      // 読み取り待ちからの読み取りでは、先にレンダラのドップラーシフト補正を待機させる。
      // 読み取ったRxがレンダラで基準周波数へ反映される前に、レンダラの周期処理が古い基準周波数で要求を出し、
      // 読み取り待ちの解除後に受け付けられてしまうのを防ぐため
      if (this.state.isRxReadPending) {
        this.notifyDopplerShiftWaiting();
      }

      const recvDataMainFreq = await this.sendAndSyncRecv(this.cmdMaker.makeGetFreq(), "GET_FREQ");
      await this.handleRecvData(recvDataMainFreq);

      // 有効なRxを処理できたか（メインバンドへ切り替わり、GET_FREQの応答があり、かつ追加のGET_BANDでメインバンドと判定できたか）
      // memo: 切り替えやGET_BANDがタイムアウトすると、取得値がTxとして通知される、またはTx値をRxと誤判定するため、
      //       Rxは取得できていないものとして扱う
      const isRxReceived = isMainSwitched && recvDataMainFreq !== "TIMEOUT" && this.state.isMain;
      if (!isRxReceived && this.state.isRxReadPending) {
        // 読み取り待ち中に有効なRx応答を得られなかった場合は、保留を維持して次の周期で再試行する
        // （RSTの古い周波数要求で、無線機側のRxを上書きしないため）
        const isGiveUp = this.state.failRxRead();
        AppMainLogger.warn(
          isGiveUp
            ? `Rx周波数の読み取りに失敗し続けたため、読み取り待ちを解除します。`
            : `Rx周波数の読み取りに失敗したため、次の周期で再試行します。`
        );
      } else if (!isRxReceived && this.state.isSplitMode) {
        // SPLITモードでは、Rxと確認できない値は画面に反映していないため、次の周期で再試行する
        AppMainLogger.warn(`Rx周波数の読み取りに失敗したため、次の周期で再試行します。`);
      } else {
        this.state.isRecvRxFreqUpdate = false;
        // 有効なRx応答を処理できたため、読み取り待ちを解除する
        this.state.endRxReadPending();
      }
    }

    // 無線機へ送信する運用モードの設定
    if (this.state.isReqRxModeUpdate) {
      // memo: 送信の完了を待つ間に新しい要求が届く場合があるため、送信する値を、開始時に控えておく
      const seq = this.state.beginSend("rxMode");
      const opeMode = this.state.getReqRxMode();
      const dataMode = this.state.getReqRxDataMode();
      AppMainLogger.debug(`${comId}: Rx運用モード（RST→無線機） ${opeMode}`);
      // 運用モードを無線機に設定
      const cmdData = this.cmdMaker.makeSetOpeMode(opeMode);
      await this.sendAndSyncRecvWithRetry(cmdData, "SET_MODE", MAX_CMD_SEND_RETRY_COUNT);

      // データモードを無線機に設定
      const cmdDataMode = this.cmdMaker.makeSetDataMode(dataMode);
      await this.sendAndSyncRecvWithRetry(cmdDataMode, "SET_DATA_MODE", MAX_CMD_SEND_RETRY_COUNT);

      this.state.endSend("rxMode", seq);
    } else {
      // 運用モードを無線機から取得
      // memo: RST側から設定した直後は、基本的に同じ値が返ってくるため、運用モードの取得は行わない
      const recvMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetMode(), "GET_MODE");
      await this.handleRecvData(recvMode);
      // データモードを無線機から取得
      const recvDataMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetDataMode(), "GET_DATA_MODE");
      await this.handleRecvData(recvDataMode);
    }
  }

  /**
   * （メインループ向け）サブバンドの周波数の設定／取得、およびモードの設定／取得を行う
   */
  private async sendAndRecvForSubForLoop() {
    // サブ（Tx）の周波数、モードの更新がない場合は処理終了
    if (!this.state.isTxUpdate()) {
      return;
    }

    // サブバンドへ切り替え
    await this.switchSubBand();

    // 無線機へ送信するTx周波数の設定
    if (this.state.isReqTxFreqUpdate) {
      // memo: 送信の完了を待つ間に新しい要求が届く場合があるため、送信する値を、開始時に控えておく
      const seq = this.state.beginSend("txFreq");
      const freqHz = this.state.getReqTxFreqHz();
      AppMainLogger.debug(`Tx周波数（RST→無線機） ${freqHz}`);
      await this.sendFreq(freqHz);
      this.state.endSend("txFreq", seq);
    } else if (this.state.isRecvTxFreqUpdate) {
      // Tx周波数を無線機から取得
      // memo: RST側から設定した直後は、基本的に同じ値が返ってくるため、周波数の取得は行わない
      AppMainLogger.debug(`sendAndRecvForSubForLoop Tx周波数取得要求`);
      const recvDataSubFreq = await this.sendAndSyncRecv(this.cmdMaker.makeGetFreq(), "GET_FREQ");
      await this.handleRecvData(recvDataSubFreq);
      this.state.isRecvTxFreqUpdate = false;
    }

    // 無線機へ送信する運用モードの設定
    if (this.state.isReqTxModeUpdate) {
      // memo: 送信の完了を待つ間に新しい要求が届く場合があるため、送信する値を、開始時に控えておく
      const seq = this.state.beginSend("txMode");
      const opeMode = this.state.getReqTxMode();
      const dataMode = this.state.getReqTxDataMode();
      // 運用モードを無線機に設定
      const cmdData = this.cmdMaker.makeSetOpeMode(opeMode);
      await this.sendAndSyncRecvWithRetry(cmdData, "SET_MODE", MAX_CMD_SEND_RETRY_COUNT);

      // データモードを無線機に設定
      const cmdDataMode = this.cmdMaker.makeSetDataMode(dataMode);
      await this.sendAndSyncRecvWithRetry(cmdDataMode, "SET_DATA_MODE", MAX_CMD_SEND_RETRY_COUNT);

      this.state.endSend("txMode", seq);
    } else {
      // 運用モードを無線機から取得
      // memo: 運用モードの送信時以外は、運用モードの取得は必ず行う。
      // memo: RST側から設定した直後は、基本的に同じ値が返ってくるため、運用モードの取得は行わない。
      AppMainLogger.debug(`sendAndRecvForSubForLoop Tx運用モード取得要求`);
      const recvMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetMode(), "GET_MODE");
      await this.handleRecvData(recvMode);

      // データモードを無線機から取得
      const recvDataMode = await this.sendAndSyncRecv(this.cmdMaker.makeGetDataMode(), "GET_DATA_MODE");
      await this.handleRecvData(recvDataMode);
    }
  }

  /**
   * 周波数の設定コマンドを送信する
   * 現在のバンド（メイン、サブ）に対して設定が行われます。
   */
  private async sendFreq(freq: number): Promise<void> {
    // 周波数が未設定の場合は処理終了する
    if (!CommonUtil.isNumber(freq)) {
      return;
    }

    // データ送信
    const cmdData = this.cmdMaker.makeSetFreq(freq);
    await this.sendAndSyncRecv(cmdData, "SET_FREQ");
  }

  /**
   * 無線機に周波数を設定するコマンドを送信する
   * @param {(UplinkType | DownlinkType)} freqModel 周波数設定
   * @param {boolean} isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public override setFreq(freqModel: UplinkType | DownlinkType, isForce: boolean = false): Promise<void> {
    // シリアル未接続の場合は処理終了
    if (!this.serial?.isOpen()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");
      return Promise.resolve();
    }

    // Rx周波数の読み取り待ち中は、RST側の周波数要求が古い値となるため破棄する
    if (this.state.isRxReadPending) {
      AppMainLogger.debug(`Rx周波数の読み取り待ちのため、RSTからの周波数要求を破棄します。`);
      return Promise.resolve();
    }

    if ("uplinkHz" in freqModel && freqModel.uplinkHz) {
      // アップリンク周波数を取得する
      this.state.setReqTxFreqHz(freqModel.uplinkHz, isForce);
    } else if ("downlinkHz" in freqModel && freqModel.downlinkHz) {
      // ダウンリンク周波数を取得する
      this.state.setReqRxFreqHz(freqModel.downlinkHz, isForce);
    }
    return Promise.resolve();
  }

  /**
   * 無線機に運用モードを設定する
   * memo: 設定したい値の設定のみが行われる。無線機への送信は一定時間間隔で別メソッドにて行われる。
   * @param {(UplinkType | DownlinkType)} modeModel 運用モード設定
   */
  public override setMode(modeModel: UplinkType | DownlinkType): Promise<void> {
    // シリアル未接続の場合は処理終了
    if (!this.serial?.isOpen()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");
      return Promise.resolve();
    }

    if ("uplinkMode" in modeModel) {
      // アップリンクモードを取得する
      const mode = modeModel.uplinkMode;
      const [modeValue, dataMode] = this.getValFromModeText(mode);

      // 運用モードの値が取得できない場合は処理終了
      if (modeValue === null) {
        return Promise.resolve();
      }

      // 無線機に設定したいモードをセット
      AppMainLogger.debug(`Tx運用モード設定要求：${mode}(${modeValue}/${dataMode})`);
      this.state.setReqTxMode(modeValue, dataMode);
    } else if ("downlinkMode" in modeModel) {
      // ダウンリンクモードを取得する
      const mode = modeModel.downlinkMode;
      const [modeValue, dataMode] = this.getValFromModeText(mode);

      // 運用モードの値が取得できない場合は処理終了
      if (modeValue === null) {
        return Promise.resolve();
      }

      // 無線機に設定したいモードをセット
      AppMainLogger.debug(`Rx運用モード設定要求：${mode}(${modeValue}/${dataMode})`);
      this.state.setReqRxMode(modeValue, dataMode);
    }
    return Promise.resolve();
  }

  /**
   * RSTと無線機の「メイン」バンドのRx周波数を元に、必要であればバンドの入れ替えを行う
   * memo: 入れ替えないと、要求と無線機のバンド帯が異なる場合に、周波数設定ができない。
   * memo: サブバンドTx側は参照しないので注意。
   */
  private async switchBandIfNeed(): Promise<boolean> {
    // サテライトモード、SPLITモードでない場合は入れ替え不要
    if (!this.state.isTxRxSeparated) {
      return false;
    }

    const rstRxFreqHz = this.state.getReqRxFreqHz();
    const icomRxFreqHz = this.state.getRecvRxFreqHz();

    // 周波数が未設定の場合は入れ替え不要
    if (rstRxFreqHz === 0 || icomRxFreqHz === 0) {
      return false;
    }

    // RSTとICOMのバンド帯を取得
    const rstRxBandRange = TransceiverUtil.analizeAmateurBandRange(rstRxFreqHz);
    const icomRxBandRange = TransceiverUtil.analizeAmateurBandRange(icomRxFreqHz);

    // 周波数がアマチュアバンド帯でない場合は入れ替えしない
    if (CommonUtil.isEmpty(rstRxBandRange)) {
      AppMainLogger.warn(`RST側のRx周波数がアマチュアバンド帯外です。 RST=${rstRxFreqHz}Hz`);
      return false;
    }
    if (CommonUtil.isEmpty(icomRxBandRange)) {
      AppMainLogger.warn(`ICOM側のRx周波数がアマチュアバンド帯外です。 RST=${icomRxFreqHz}Hz`);
      return false;
    }

    // RSTと無線機が同じバンド帯の場合は、入れ替え不要
    if (rstRxBandRange === icomRxBandRange) {
      return false;
    }

    AppMainLogger.info(
      `RSTと無線機のバンドが異なるため、無線機のメイン/サブバンドを反転させます。 RST=${rstRxFreqHz}Hz, ICOM=${icomRxFreqHz}Hz`
    );

    // メインとサブのバンドを入れ替える
    const cmdData = this.cmdMaker.makeSetInvertBand();
    await this.sendAndSyncRecv(cmdData, "SWITCH");

    // 入れ替え後の周波数、モードの取得
    await this.getFreqFromIcom();
    await this.getModeFromIcom();

    return true;
  }

  /**
   * サテライトモードを設定するコマンドを送信する
   * @param {SatelliteModeType} satelliteMode サテライトモード（未設定／SATELLITE／SPLIT）
   */
  public override async setSatelliteMode(satelliteMode: SatelliteModeType): Promise<boolean> {
    // シリアル未接続の場合は処理終了
    if (!this.serial?.isOpen()) {
      AppMainLogger.warn("シリアル未接続のため、処理を終了します。");

      // レンダラ側へシリアルが未接続であることを通知（トースト表示される）
      this.fireSerialNotConnectedMsg();
      return false;
    }

    try {
      // ロック取得（複数のコマンドを続けて送信するため、定期処理と重ならないようにする）
      await this.lock.acquire(-1);
      if (this.isStopping || !this.isReady()) {
        AppMainLogger.debug(`無線機の接続を停止中のため、サテライトモードを設定しません。`);
        return false;
      }
      return await this.setSatelliteModeExec(satelliteMode);
    } finally {
      this.lock.release();
    }
  }

  /**
   * サテライトモードを設定するコマンドを送信する（実行部）
   */
  private async setSatelliteModeExec(satelliteMode: SatelliteModeType): Promise<boolean> {
    // 同じ値が既に設定されている場合はスキップ
    if (this.state.satelliteMode === satelliteMode) {
      return true;
    }

    if (satelliteMode === Constant.Transceiver.SatelliteMode.SPLIT) {
      return await this.enterSplitMode();
    }

    // SPLITモードから切り替える場合（前回のSPLITのOffを保留している場合を含む）は、先に無線機のSPLITをOffにする
    if (this.state.isSplitMode || this.state.isSplitOffPending) {
      // Offにできない場合（送信中など）は、サテライトモードOffの状態にして終了する（SPLITのままSATELLITEにしない）
      // memo: 保留したSPLITのOffと、その後の周波数、モードの取得は、サテライトモードOffの状態の定期処理で行う
      if (!(await this.sendSplitOff())) {
        this.state.satelliteMode = Constant.Transceiver.SatelliteMode.UNSET;
        this.state.endRxReadPending();
        if (satelliteMode === Constant.Transceiver.SatelliteMode.SATELLITE) {
          AppMainLogger.warn(`無線機のSPLITをOffにできないため、SATELLITEモードにしません。`);
          return false;
        }
        return true;
      }
    }

    // サテライトモードの設定を保持する
    this.state.satelliteMode = satelliteMode;
    this.state.endRxReadPending();

    // データ送信
    const isSatellite = this.state.isSatelliteMode;
    const isDone = await this.sendAndWaitOk(this.cmdMaker.makeSetSatelliteMode(isSatellite));
    if (isDone) {
      AppMainLogger.debug(`サテライトモード（RST→無線機） ${isSatellite}`);
    } else {
      AppMainLogger.warn(`サテライトモードを無線機に設定できませんでした。 ${isSatellite}`);
      this.state.satelliteMode = Constant.Transceiver.SatelliteMode.UNSET;
      // 無線機がSATELLITEのままの可能性があるため、SPLITのOffとあわせて、定期処理でOffにする
      if (this.splitSpec) {
        this.state.isSplitOffPending = true;
        return !isSatellite;
      }
    }

    // サテライトモードの周波数、モードを取得する
    await this.getFreqFromIcom();
    await this.getModeFromIcom();

    return isDone || !isSatellite;
  }

  /**
   * 無線機へデータの送信、応答受信を行う（リトライ付き）
   * @returns 受信データ、または"FAILED"
   */
  private async sendAndSyncRecvWithRetry(
    cmdData: Uint8Array,
    targetCmdType: CommandType,
    maxRetry: number
  ): Promise<string> {
    for (let attempt = 1; attempt <= maxRetry; attempt++) {
      const res = await this.sendAndSyncRecv(cmdData, targetCmdType);
      if (res !== "TIMEOUT") {
        return res;
      }

      AppMainLogger.info(`コマンド${targetCmdType}の送信がタイムアウトしました。リトライします。${attempt + 1}回目`);
    }

    // すべての試行がタイムアウトとなった
    AppMainLogger.warn(`${targetCmdType}の送信に失敗しました。リトライ${maxRetry}回`);
    return "FAILED";
  }

  /**
   * 無線機へデータの送信、応答受信を行う
   * - 応答を待つかは、targetCmdTypeによって要否が決定される。
   * - RST内で排他的に処理を行うため、synchronizedを付与している。
   * - 排他処理のため、コールバック（this.recvCallbackType と this.recvCallback）はクラス内で１つのみ保持。
   * @param cmdData コマンド
   * @param targetCmdType 送信コマンド種別
   * @returns 受信データ、または"TIMEOUT"
   */
  @synchronized()
  private async sendAndSyncRecv(cmdData: Uint8Array, targetCmdType: CommandType): Promise<string> {
    return new Promise((resolve, _reject) => {
      let timeout: NodeJS.Timeout;

      const resetCallback = () => {
        this.recvCallbackType = null;
        clearTimeout(timeout);
      };

      void (async () => {
        try {
          if (!(await this.checkRecvTimeout())) {
            resolve("TIMEOUT");
            return;
          }

          // データ受信
          const onData = (recvData: string, recvCmdType: string) => {
            if (!this.recvCallbackType) {
              resetCallback();
              resolve(recvData);
              return;
            }

            // AppMainLogger.debug(`onData: recv=${recvCmdType}, data=${recvData}`);

            // 待ち受けがGET系だが、他のデータが飛んできた場合は無視
            if (targetCmdType.startsWith("GET") && recvCmdType !== targetCmdType) {
              return;
            }

            // 待ち受けがOK/NGのみの場合、他のデータが飛んできたら無視
            if (targetCmdType === "SET_ACK" && recvCmdType !== "SET_OK" && recvCmdType !== "SET_NG") {
              return;
            }

            // 送信に対する受信が来たので、応答を返す
            resetCallback();
            resolve(recvData);
          };

          // コールバック制御データの作成
          this.recvCallbackType = this.makeRecvCallback(targetCmdType);
          this.recvCallback = null;
          // 応答アリのコマンドの場合は、コールバックを設定する
          if (this.recvCallbackType.isResponsive) {
            this.recvCallback = onData;
          }

          // 応答ありのコマンドはタイムアウト設定を行う
          if (this.recvCallbackType.isResponsive) {
            timeout = setTimeout(() => {
              // 応答タイムアウトは発生しうるためログ出力を行い、処理は継続する
              // MEMO: 必要に応じてコメント解除してください
              // AppMainLogger.warn(
              //   `無線機からの応答タイムアウトが発生しました。 ${targetCmdType} コマンド：${Buffer.from(cmdData).toString("hex")}`
              // );

              resetCallback();
              // タイムアウト応答
              resolve("TIMEOUT");
            }, RECV_TIMEOUT_MSEC);
          }

          // AppMainLogger.debug(`データ送信（RST→無線機） ${targetCmdType} ${Buffer.from(cmdData).toString("hex")}`);

          // データ送信
          await super.sendSerial(cmdData);

          // 応答なしのコマンドは、送信後に処理を終了する
          if (!this.recvCallbackType.isResponsive) {
            resetCallback();
            resolve("");
          }
        } catch (e) {
          // 送信失敗時もPromiseがpendingのまま残らないよう、タイムアウト扱いとして解決する
          AppMainLogger.warn(`${targetCmdType}のデータ送信に失敗しました。 ${String(e)}`);
          resetCallback();
          resolve("TIMEOUT");
        }
      })();
    });
  }

  /**
   * 受信コールバックの制御データを作成する
   */
  private makeRecvCallback(reqCommandType: CommandType): RecvCallBackType {
    return {
      reqCommandType,
      // 送信に対して応答があるコマンドか？
      isResponsive: responsiveCmds.includes(reqCommandType),
    };
  }

  /**
   * シリアルデータの受信
   * @param {Buffer} data 受信データ
   */
  protected override onRecv = async (data: Buffer) => {
    if (!this.freqCallback || !this.modeCallback) {
      return;
    }

    // 受信済みとする
    this.isReceived = true;

    // 受信データを１バイトごとに処理する
    for (let i = 0; i < data.length; i++) {
      // 受信データを16進数文字列に変換して、受信バッファに蓄積
      this.recvBuffer += data[i].toString(16).padStart(2, "0").toLowerCase();

      // 受信データの終端が"fd"でない場合は、次のバイトを処理する
      if (!this.recvBuffer.endsWith("fd")) {
        continue;
      }

      // プリアンブル以降を読む（先頭に"00"がついている場合があるので、そこは読み捨てる）
      // memo: この時点で受信バッファからデータを抽出、確保しないと、次の受信データが非同期で受信バッファに追加されるので注意
      const trimedData = TransceiverIcomRecvParser.trimRecvData(this.recvBuffer);
      // 受信バッファをクリア
      this.recvBuffer = "";

      // コールバックが設定されている場合は、ディスパッチにてコールバックを呼び出し
      if (this.recvCallbackType) {
        this.dispatchRecvData(trimedData);
      } else {
        // 無線機起点で受信したデータの場合
        await this.handleRecvData(trimedData);
      }
    }
  };

  /**
   * 無線機から受信したデータを処理する
   * @param {string} trimedData 受信データ
   */
  private dispatchRecvData(trimedData: string) {
    if (!this.recvCallback) {
      return;
    }

    // 対象の無線機からの応答でない場合は無視（ターゲットのCI-Vアドレスで判定）
    const target = trimedData.substring(6, 8);
    if (target !== this.civAddress.toString(16)) {
      return;
    }

    // コマンド部により処理を切り替え
    const resultCmd = trimedData.substring(8, 10);
    switch (resultCmd) {
      // セット系はコマンド部にFB（OK）、FA（NG）が返ってくる
      case "fb":
        //
        this.recvCallback(trimedData, "SET_OK");
        return;
      case "fa":
        this.recvCallback(trimedData, "SET_NG");
        return;

      // 周波数データの設定（トランシーブ）
      case "00":
      // 表示周波数の取得
      // falls through
      case "03":
        if (trimedData.length === 22) {
          this.recvCallback(trimedData, "GET_FREQ");
        }
        return;

      // 運用モードの設定（トランシーブ）
      case "01":
      // 運用モードの取得
      // falls through
      case "04":
        if (trimedData.length === 16) {
          this.recvCallback(trimedData, "GET_MODE");
        }
        return;
      // バンドの取得
      case "07":
        if (trimedData.length === 16) {
          this.recvCallback(trimedData, "GET_BAND");
        }
        return;
      // データモードの取得
      case "1a":
        if (trimedData.length === 18) {
          this.recvCallback(trimedData, "GET_DATA_MODE");
        }
        return;
      // 送信状態の取得
      case "1c":
        if (trimedData.length === 16) {
          this.recvCallback(trimedData, "GET_TX_STATUS");
        }
        return;
      // サテライトモードなどの取得（サブコマンド部で判定する）
      case "16":
        break;
      default:
        AppMainLogger.warn(`処理対象外のデータが受信されました。${trimedData}`);
    }

    // サブコマンド部により処理を切り替え
    const resultSubCmd = trimedData.substring(8, 12);
    switch (resultSubCmd) {
      // サテライトモードの取得
      case "165a":
        this.recvCallback(trimedData, "GET_SATELLITE_MODE");
        return;
    }

    // 上記以外
    this.recvCallback(trimedData, "");
  }

  /**
   * 無線機から受信したデータを処理する
   * @param {string} trimedData 受信データ
   */
  private async handleRecvData(trimedData: string) {
    // コールバックが未設定の場合は処理終了
    if (!this.isDopplerShiftWaitingCallback) {
      return;
    }

    // 対象の無線機からの応答でない場合は無視（ターゲットのCI-Vアドレスで判定）
    const target = trimedData.substring(6, 8);
    if (target !== this.civAddress.toString(16)) {
      return;
    }

    // 無線機からの周波数データ(トランシーブ)受信があった場合の戻り値
    const res = new ApiResponse<boolean>(true);

    // コマンド部により処理を切り替え
    const cmd = trimedData.substring(8, 10);

    // SPLITモードでは、受信に戻ったときに、無線機から送信前と同じRx周波数が通知される。
    // ダイヤル操作とみなすと、送信中に進んだドップラーシフトの分だけ、画面側の基準周波数がずれるため、値が変わらない通知は無視する
    if (this.state.isSplitMode && cmd === "00" && this.isSameRxFreq(trimedData)) {
      AppMainLogger.debug(`Rx周波数が変わらないトランシーブのデータのため、反映しません。`);
      return;
    }

    // SPLITモードの場合は、トランシーブのデータがRx（メインバンドのVFO A）のものであることを確認する
    if (this.state.isSplitMode && (cmd === "00" || cmd === "01") && !(await this.isSplitRxTransceive())) {
      return;
    }

    // トランシーブ関連のコマンド処理
    // 現在のバンド（メイン、サブ）を無線機から取得する
    // memo: 無線機側の操作でトランシーブが受信されるが、RST側で保持しているMain/Sub状態と異なるバンド側の操作である場合があるため
    switch (cmd) {
      // 周波数データ（00：トランシーブ）
      case "00":
      // 運用モードの設定（01:トランシーブ）
      // falls through
      case "01":
        this.state.isMain = await this.isCurrentMainBand();
        AppMainLogger.debug(`選択バンド（Main/Sub）を無線機と同期しました。 isMain=${this.state.isMain}`);
    }

    // 通信管理IDをインクリメント
    this.comId += 1;
    const comId = this.comId;

    // 受信データ処理
    switch (cmd) {
      // 周波数データの設定（トランシーブ）
      case "00":
        // 表示周波数の取得
        if (trimedData.length === 22) {
          AppMainLogger.debug(`${comId}：トランシーブ受信 周波数データ（00）`);
          // 無線機から受信した周波数データを処理する
          await this.procRecvFreqData(comId, trimedData);
        }

        if (this.state.isSatelliteMode) {
          if (this.state.isMain) {
            // メインバンド（Rx）の操作に移った場合は、Rx値を受信済みのため読み取り待ちを解除する
            this.state.endRxReadPending();
          } else {
            // サブバンド（Tx）のダイヤル操作ではRxも変化するが、Rxはトランシーブで通知されない。
            // 待機解除後にRxを無線機から読み取るまで、RST側の古い周波数要求で上書きしないよう保留状態にする
            this.state.startRxReadPending();
          }
        }

        res.data = true;
        this.isDopplerShiftWaitingCallback(res);

        // 無線機への周波数の送信を一時停止する
        // MEMO: 無線機のダイアルなどでの周波数変更時、
        //       RSTから周波数の変更を行うと無線機での操作と混線状態になることを防止するため、一時停止が必要
        this.waitTimer.start(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
        return;

      // 表示周波数の取得
      case "03":
        if (trimedData.length === 22) {
          AppMainLogger.debug(`${comId}：取得受信 表示周波数（03）`);
          // 無線機から受信した周波数データを処理する
          await this.procRecvFreqData(comId, trimedData);
        }
        res.data = false;
        this.isDopplerShiftWaitingCallback(res);
        this.waitTimer.release();
        return;

      // 運用モードの設定（01:トランシーブ）
      case "01": {
        if (trimedData.length !== 16) {
          return;
        }

        // 無線機から受信した運用モードデータを処理する
        AppMainLogger.debug(`${comId}：トランシーブ受信 運用モード（01）`);
        const { currentRxOpeMode: prevOpeMode, currentRxDataMode: prevDataMode } = this.state;
        await this.procRecvOpeMode(comId, trimedData);

        // SPLITモードで、受信に戻ったときに通知される、送信前と同じ運用モードは、無線機側の操作とみなさない
        if (
          this.state.isSplitMode &&
          this.state.currentRxOpeMode === prevOpeMode &&
          this.state.currentRxDataMode === prevDataMode
        ) {
          return;
        }

        res.data = false;
        this.isDopplerShiftWaitingCallback(res);

        // 無線機への周波数の送信一時停止状態にする
        // MEMO: 無線機のモード変更時、RSTからバンド切り替えが発生すると、
        //       意図したバンドのモード設定操作が困難となることを防止するため、一時停止が必要
        this.waitTimer.start(Constant.Transceiver.TRANSCEIVE_MODE_WAIT_MS);
        return;
      }
      // 運用モードの設定（04:要求に対する応答）
      case "04":
        if (trimedData.length !== 16) {
          return;
        }

        // 無線機から受信した運用モードデータを処理する
        AppMainLogger.debug(`${comId}：取得受信 運用モード（04）`);
        await this.procRecvOpeMode(comId, trimedData);

        res.data = false;
        this.isDopplerShiftWaitingCallback(res);
        this.waitTimer.release();
        return;
      // データモードの取得
      case "1a":
        if (trimedData.length !== 18) {
          return;
        }

        // 無線機から受信したデータモードを処理する
        AppMainLogger.debug(`${comId}：取得受信 データモード（1a）`);
        this.procRecvDataMode(comId, trimedData);

        res.data = false;
        this.isDopplerShiftWaitingCallback(res);
        this.waitTimer.release();
        return;
    }

    // サブコマンド部を含めた処理切り替え
    const resultSubCmd = trimedData.substring(8, 12);
    switch (resultSubCmd) {
      // サテライトモードの取得
      case "165a": /// IC910以外
      case "1a07": /// IC910
        // TODO: 画面にサテライトモードを返す
        return;
    }
  }

  /**
   * 無線機から受信した周波数データを処理する
   * @param {number} comId 通信管理ID
   * @param {string} recvData 受信データ
   */
  private async procRecvFreqData(comId: number, recvData: string) {
    if (!this.freqCallback) {
      return;
    }

    // 受信データをパースして周波数部を読み取る
    const freqHz = TransceiverIcomRecvParser.parseFreq(recvData);
    const res = new ApiResponse<UplinkType | DownlinkType>(true);

    // 現在のバンドを再取得
    // memo: 無線機側でメイン／サブの切り替えが行われている可能性があるため、更新ターゲットを再取得する
    this.state.isMain = await this.isCurrentMainBand();

    // SPLITモードで、メインバンドと確認できない場合は反映しない（RxでTxを上書きしないようにする）
    if (this.state.isSplitMode && !this.state.isMain) {
      AppMainLogger.debug(`${comId}：メインバンドと確認できないため、周波数を反映しません。 ${freqHz}`);
      return;
    }

    // サテライトモード、SPLITモードの場合
    if (this.state.isTxRxSeparated) {
      if (this.state.isMain) {
        // メインバンドの受信データをRx周波数とする
        res.data = { downlinkHz: freqHz, downlinkMode: "" } as DownlinkType;
        this.state.setRecvRxFreqHz(freqHz);
        AppMainLogger.debug(`${comId}：Rx周波数 （無線機→RST） ${freqHz} isMain=${this.state.isMain}`);
      } else {
        // サブバンドは受信データをTx周波数とする
        res.data = { uplinkHz: freqHz, uplinkMode: "" } as UplinkType;
        this.state.setRecvTxFreqHz(freqHz);
        AppMainLogger.debug(`${comId}：Tx周波数 （無線機→RST） ${freqHz} isMain=${this.state.isMain}`);
      }
    } else {
      // サテライトモードがOFFの場合は、受信データをアップリンク周波数とする
      res.data = { uplinkHz: freqHz, uplinkMode: "" } as UplinkType;
      this.state.setRecvTxFreqHz(freqHz);
      AppMainLogger.debug(`${comId}：Tx周波数 （無線機→RST） ${freqHz} isMain=${this.state.isMain} サテライトOff`);
    }

    // 周波数のコールバック呼び出し
    this.freqCallback(res);
  }

  /**
   * 無線機から受信した運用モードデータを処理する
   * @param {string} recvData 受信データ
   */
  private async procRecvOpeMode(comId: number, recvData: string) {
    if (!this.modeCallback) {
      return;
    }

    const res = new ApiResponse<UplinkType | DownlinkType>(true);
    // 無線機から受信したデータから運用モードを取得する
    const recvModeText = TransceiverIcomRecvParser.parseMode(recvData);
    if (!recvModeText) {
      // 運用モードが取得できない場合は処理を終了する
      return;
    }
    const [recvMode] = this.getValFromModeText(recvModeText);

    // メイン側の状態でRx運用モード更新要求がある場合は処理終了
    // memo: RST側から運用モード設定要求がある場合は、RST側を優先し、無線機からの受信データは無視する。
    if (this.state.isMain && this.state.isReqRxModeUpdate) {
      AppMainLogger.debug(
        `${comId}: Rx運用モード更新要求があるため無線機→RSTの反映をスキップします。受信：${recvModeText} 送信待ち:${this.state.getReqRxMode()}/${this.state.getReqRxDataMode()}`
      );
      return;
    }
    // サブ側の状態でTx運用モード更新要求がある場合は処理終了
    // memo: RST側から運用モード設定要求がある場合は、RST側を優先し、無線機からの受信データは無視する。
    if (!this.state.isMain && this.state.isReqTxModeUpdate) {
      AppMainLogger.debug(
        `${comId}: Tx運用モード更新要求があるため無線機→RSTの反映をスキップします。受信：${recvModeText} 送信待ち:${this.state.getReqTxMode()}/${this.state.getReqTxDataMode()}`
      );
      return;
    }

    // 現在のデータモードを無線機から取得する
    // memo: 運用モードとデータモードは別コマンドで取得する必要があるため
    await this.fetchCurrentDataMode();

    // SPLITモードで、メインバンドと確認できない場合は反映しない（RxでTxを上書きしないようにする）
    if (this.state.isSplitMode && !this.state.isMain) {
      AppMainLogger.debug(`${comId}：メインバンドと確認できないため、運用モードを反映しません。 ${recvModeText}`);
      return;
    }

    // サテライトモード、SPLITモードの場合
    if (this.state.isTxRxSeparated) {
      if (this.state.isMain) {
        if (this.state.currentRxOpeMode === recvMode) {
          AppMainLogger.debug(`${comId}: 同一スキップ Rx運用モード（無線機→RST）`);
          return;
        }

        this.state.currentRxOpeMode = recvMode;
        const modeText = this.makeModeText(this.state.currentRxOpeMode, this.state.currentRxDataMode);
        // 運用モードのMAINバンド設定フラグがFALSEの場合は受信データをダウンリンクの運用モードとする
        res.data = {
          downlinkHz: null,
          downlinkMode: modeText,
        } as DownlinkType;

        AppMainLogger.debug(`${comId}: Rx運用モード（無線機→RST） ${modeText}`);
      } else {
        if (this.state.currentTxOpeMode === recvMode) {
          AppMainLogger.debug(`${comId}: 同一スキップ Tx運用モード（無線機→RST）`);
          return;
        }

        this.state.currentTxOpeMode = recvMode;
        const modeText = this.makeModeText(this.state.currentTxOpeMode, this.state.currentTxDataMode);
        // 運用モードのMAINバンド設定フラグがTRUEの場合は受信データをアップリンクの運用モードとする
        res.data = {
          uplinkHz: null,
          uplinkMode: modeText,
        } as UplinkType;

        AppMainLogger.debug(`${comId}: Tx運用モード（無線機→RST） ${modeText}`);
      }

      // サテライトモードがOFFの場合は受信データをアップリンクの運用モードとする
    } else {
      this.state.currentTxOpeMode = recvMode;
      const modeText = this.makeModeText(this.state.currentTxOpeMode, this.state.currentTxDataMode);
      res.data = {
        uplinkHz: null,
        uplinkMode: modeText,
      } as UplinkType;

      AppMainLogger.debug(`${comId}: Tx運用モード（無線機→RST） ${modeText}`);
    }

    // 運用モードのコールバック呼び出し
    this.modeCallback(res);
  }

  /**
   * 無線機から受信した運用モードデータを処理する
   * @param {string} recvData 受信データ
   */
  private procRecvDataMode(comId: number, recvData: string) {
    if (!this.modeCallback) {
      return;
    }

    const res = new ApiResponse<UplinkType | DownlinkType>(true);
    // 無線機から受信したデータからデータモードを取得する
    const recvDataMode = TransceiverIcomRecvParser.parseDataMode(recvData);
    if (!recvDataMode) {
      // データモードが取得できない場合は処理を終了する
      return;
    }

    // メイン側の状態でRx運用モード更新要求がある場合は処理終了
    // memo: RST側から運用モード設定要求がある場合は、RST側を優先し、無線機からの受信データは無視する。
    if (this.state.isMain && this.state.isReqRxModeUpdate) {
      AppMainLogger.debug(
        `${comId}: Rxデータモード更新要求があるため無線機→RSTの反映をスキップします。 受信データモード：${recvDataMode} 送信待ち:${this.state.getReqRxMode()}/${this.state.getReqRxDataMode()}`
      );
      return;
    }
    // サブ側の状態でTx運用モード更新要求がある場合は処理終了
    // memo: RST側から運用モード設定要求がある場合は、RST側を優先し、無線機からの受信データは無視する。
    if (!this.state.isMain && this.state.isReqTxModeUpdate) {
      AppMainLogger.debug(
        `${comId}: Txデータモード更新要求があるため無線機→RSTの反映をスキップします。 受信データモード：${recvDataMode} 送信待ち:${this.state.getReqTxMode()}/${this.state.getReqTxDataMode()}`
      );
      return;
    }

    // SPLITモードで、メインバンドと確認できない場合は反映しない（RxでTxを上書きしないようにする）
    if (this.state.isSplitMode && !this.state.isMain) {
      return;
    }

    // サテライトモード、SPLITモードの場合
    if (this.state.isTxRxSeparated) {
      if (this.state.isMain) {
        if (this.state.currentRxDataMode === recvDataMode) {
          // AppMainLogger.debug(`${comId}: 同一スキップ Rxデータモード（無線機→RST）`);
          return;
        }

        this.state.currentRxDataMode = recvDataMode;
        const modeText = this.makeModeText(this.state.currentRxOpeMode, this.state.currentRxDataMode);
        // 運用モードのMAINバンド設定フラグがFALSEの場合は受信データをダウンリンクの運用モードとする
        res.data = {
          downlinkHz: null,
          downlinkMode: modeText,
        } as DownlinkType;

        AppMainLogger.debug(`${comId}: Rxデータモード（無線機→RST） ${modeText}`);
      } else {
        if (this.state.currentTxDataMode === recvDataMode) {
          // AppMainLogger.debug(`${comId}: 同一スキップ Txデータモード（無線機→RST）`);
          return;
        }

        this.state.currentTxDataMode = recvDataMode;
        const modeText = this.makeModeText(this.state.currentTxOpeMode, this.state.currentTxDataMode);
        // 運用モードのMAINバンド設定フラグがTRUEの場合は受信データをアップリンクの運用モードとする
        res.data = {
          uplinkHz: null,
          uplinkMode: modeText,
        } as UplinkType;

        AppMainLogger.debug(`${comId}: Txデータモード（無線機→RST） ${modeText}`);
      }

      // サテライトモードがOFFの場合は受信データをアップリンクの運用モードとする
    } else {
      this.state.currentTxDataMode = recvDataMode;
      const modeText = this.makeModeText(this.state.currentTxOpeMode, this.state.currentTxDataMode);
      res.data = {
        uplinkHz: null,
        uplinkMode: modeText,
      } as UplinkType;

      AppMainLogger.debug(`${comId}: Txデータモード（無線機→RST） ${modeText}`);
    }

    // 運用モードのコールバック呼び出し
    this.modeCallback(res);
  }

  /**
   * 現在のバンドがメインバンドかを判定する
   */
  private async isCurrentMainBand() {
    // IC-910の場合は、現在のバンドの取得コマンドが存在しないので、RST側で保持している値を返す
    // memo: この場合、無線機側で選択バンドを変更した場合、RST側のバンド選択状態がズレる。何とかしたいがどうしようもないと思われる。
    if (this.transceiverConfig.transceiverId === Constant.Transceiver.TransceiverId.ICOM_IC910) {
      return this.state.isMain;
    }

    const cmdData = this.cmdMaker.makeGetBand();
    const res = await this.sendAndSyncRecv(cmdData, "GET_BAND");

    return TransceiverIcomRecvParser.parseCurrentBand(res) === CivCommand.Band.MAIN;
  }

  /**
   * 現在のデータモードを無線機から取得する
   */
  private async fetchCurrentDataMode() {
    // 現在のバンドを再取得
    this.state.isMain = await this.isCurrentMainBand();

    // データモードの取得
    const recvData = await this.sendAndSyncRecv(this.cmdMaker.makeGetDataMode(), "GET_DATA_MODE");
    const recvDataMode = TransceiverIcomRecvParser.parseDataMode(recvData);
    if (!recvDataMode) {
      // データモードが取得できない場合は処理を終了する
      return;
    }

    // 現在のバンドに応じてデータモードを保持する
    if (this.state.isMain) {
      this.state.currentRxDataMode = recvDataMode;
    } else {
      this.state.currentTxDataMode = recvDataMode;
    }
  }

  /**
   * データ受信タイムアウトチェック
   * memo: 少なくともIC-9700においては、無線機が電源Offでも、電源が接続されている場合は、送信コマンドをそのまま返してくるので、
   *       本処理でのタイムアウトチェックは、無線機が電源に接続されていない場合にのみ有効となる。
   */
  private async checkRecvTimeout(): Promise<boolean> {
    // 既にデータ受信済みであればOK
    if (this.isReceived) {
      return true;
    }

    // タイムアウト前の場合はOK
    const nowSec = new Date().getTime() / 1000;
    if (this.startSec + RECV_TIEOUT_SEC_FOR_BOOT > nowSec) {
      return true;
    }

    // タイムアウト
    AppMainLogger.warn(
      `無線機へのモード取得開始から${RECV_TIEOUT_SEC_FOR_BOOT}秒経過しましたが、無線機から応答がないため、無線機のモードの取得を停止します。`
    );

    // タイマーを停止
    this.cancelTimer();
    await super.stop();

    // コールバック呼び出し
    this.notifyRecvTimeoutError();

    return false;
  }

  /**
   * 運用モード値、データモード値元に、RSTの画面表示用のモード値に変換する
   * @returns RSTの運用モード値
   */
  private makeModeText(opeMode: string, dataMode: string): string | null {
    switch (opeMode) {
      case "00":
        if (dataMode === "01") {
          return Constant.Transceiver.OpeMode.LSB_D;
        }
        return Constant.Transceiver.OpeMode.LSB;
      case "01":
        if (dataMode === "01") {
          return Constant.Transceiver.OpeMode.USB_D;
        }
        return Constant.Transceiver.OpeMode.USB;
      case "02":
        return Constant.Transceiver.OpeMode.AM;
      case "03":
        return Constant.Transceiver.OpeMode.CW;
      case "04":
        return Constant.Transceiver.OpeMode.RTTY;
      case "05":
        if (dataMode === "01") {
          return Constant.Transceiver.OpeMode.FM_D;
        }
        return Constant.Transceiver.OpeMode.FM;
      case "17":
        return Constant.Transceiver.OpeMode.DV;
      default:
        return null;
    }
  }

  /**
   * 指定のモード文字列から運用モードとデータモードのCI-Vコマンド値を返す
   * @param {string} opeMode 運用モード
   * @returns {(string | null)} 運用モードのCI-Vコマンド値
   */
  private getValFromModeText(opeMode: string | null): [string, string] {
    // 運用モードがnullの場合はLSBをデフォ値として返す
    if (!opeMode) {
      AppMainLogger.warn(`運用モードがnullのため、デフォルト値としてLSBを返します。`);
      return ["00", CivCommand.DataMode.OFF];
    }

    switch (opeMode) {
      case Constant.Transceiver.OpeMode.LSB:
        return ["00", CivCommand.DataMode.OFF];
      case Constant.Transceiver.OpeMode.LSB_D:
        return ["00", CivCommand.DataMode.ON];
      case Constant.Transceiver.OpeMode.USB:
        return ["01", CivCommand.DataMode.OFF];
      case Constant.Transceiver.OpeMode.USB_D:
        return ["01", CivCommand.DataMode.ON];
      case Constant.Transceiver.OpeMode.AM:
        return ["02", CivCommand.DataMode.OFF];
      case Constant.Transceiver.OpeMode.CW:
        return ["03", CivCommand.DataMode.OFF];
      case Constant.Transceiver.OpeMode.RTTY:
        return ["04", CivCommand.DataMode.OFF];
      case Constant.Transceiver.OpeMode.FM:
        return ["05", CivCommand.DataMode.OFF];
      case Constant.Transceiver.OpeMode.FM_D:
        return ["05", CivCommand.DataMode.ON];
      case Constant.Transceiver.OpeMode.DV:
        return ["17", CivCommand.DataMode.OFF];
      default:
        // 該当なしの場合はLSBをデフォ値として返す
        AppMainLogger.warn(`運用モードが不定のため、デフォルト値としてLSBを返します。`);
        return ["00", CivCommand.DataMode.OFF];
    }
  }

  /**
   * TONE設定を無線機に送信する
   */
  private async setupTone(modeText: string | null, toneHz: number | null): Promise<void> {
    // 運用モードがTONE設定可能なモードでない場合（FM、FM-D以外の場合）はTONE Offを送信して処理終了
    // memo: FM、FM-DでのみTONE設定が可能なため
    if (modeText !== Constant.Transceiver.OpeMode.FM && modeText !== Constant.Transceiver.OpeMode.FM_D) {
      await this.sendToneOff();
      return;
    }

    // TONE周波数の設定/未設定に従い、TONE On/Offを無線機に設定する
    AppMainLogger.debug(`TONE On/Off設定（RST→無線機） ${toneHz ? "On" : "Off"} isMain=${this.state.isMain}`);
    const toneOnOffCmd = this.cmdMaker.makeSetToneCmd(toneHz ? true : false);
    await this.sendAndSyncRecv(toneOnOffCmd, "SET_TONE");

    // TONEが未設定の場合は処理終了
    if (!toneHz) {
      return;
    }

    // TONEが設定されている場合は、TONE周波数を無線機に設定する
    AppMainLogger.debug(`TONE周波数設定（RST→無線機） ${toneHz} isMain=${this.state.isMain}`);
    const toneFreqCmd = this.cmdMaker.makeSetToneFreqCmd(toneHz);
    await this.sendAndSyncRecv(toneFreqCmd, "SET_TONE");
  }

  /**
   * TONE Offを無線機に送信する
   */
  private async sendToneOff(): Promise<void> {
    AppMainLogger.debug(`TONE On/Off設定（RST→無線機） Off`);
    const toneOnOffCmd = this.cmdMaker.makeSetToneCmd(false);
    await this.sendAndSyncRecv(toneOnOffCmd, "SET_TONE");
  }

  /**
   * メインバンドへ制御を切り替える
   * @returns メインバンドに切り替わっている場合はtrue（切り替えコマンドが成功応答（FB）でなかった場合はfalse）
   */
  private async switchMainBand(): Promise<boolean> {
    if (this.state.isMain) return true;

    AppMainLogger.debug(`制御切り替え メインバンドへ`);
    this.state.isMain = true;
    const res = await this.sendAndSyncRecv(this.cmdMaker.makeSwitchToMainBand(), "SWITCH");
    // コマンド部がFB（OK）以外は、タイムアウトやNG（FA）などで切り替えを確認できていない
    if (res.substring(8, 10) !== "fb") {
      // メインバンド状態を戻して、次回切り替えを再試行できるようにする
      // memo: IC-910はバンドを無線機に問い合わせられず、この値を現在のバンドとして扱うため
      this.state.isMain = false;
      return false;
    }

    return true;
  }

  /**
   * サブバンドへ制御を切り替える
   */
  private async switchSubBand() {
    if (!this.state.isMain) return;

    AppMainLogger.debug(`制御切り替え サブバンドへ`);
    this.state.isMain = false;
    await this.sendAndSyncRecv(this.cmdMaker.makeSwitchToSubBand(), "SWITCH");
  }

  /**
   * 無線機をSPLITモードにする
   * 受信（Rx）はメインバンドのVFO A、送信（Tx）はVFO Bを使用する。
   * @returns SPLITにできなかった場合はfalse（非対応の機種、送信中、無線機の応答なしなど）
   */
  private async enterSplitMode(): Promise<boolean> {
    if (!this.splitSpec) {
      AppMainLogger.warn(`SPLITに対応していない機種のため、SPLITモードにしません。`);
      return false;
    }

    // 送信中にVFOを切り替えると、送信周波数が変わってしまうため、受信中であることを確認する
    // memo: 送信状態を取得できない場合は、SPLITモード中の制御ができないため、失敗とする
    const isTransmitting = await this.fetchIsTransmitting();
    if (isTransmitting !== false) {
      AppMainLogger.warn(
        isTransmitting === null
          ? `無線機の送信状態を取得できないため、SPLITモードにしません。`
          : `無線機が送信中のため、SPLITモードにしません。`
      );
      return false;
    }

    this.state.satelliteMode = Constant.Transceiver.SatelliteMode.SPLIT;
    this.state.endRxReadPending();
    this.state.isVfoASelected = false;
    this.state.isSplitOn = false;
    this.state.isSplitOffPending = false;
    if (this.isAutoOn && this.splitAutoToneHz !== null) {
      // Auto On中にSPLITに戻る場合は、SPLITを終了したときにOffにしたトーンを、定期処理で設定し直す
      this.state.pendingTone = { toneHz: this.splitAutoToneHz };
    } else {
      // SPLITに戻る場合は、保留しているトーンのOffを、定期処理で行う
      this.state.pendingTone = this.state.isToneOffPending ? { toneHz: null } : null;
    }
    this.state.endToneOffPending();
    // 必ずメインバンドへの切り替えを送信する
    this.state.isMain = false;

    // サテライトモード中はVFO Bを使用できないため、RSTの状態にかかわらずOffにする
    const isReady =
      (await this.sendAndWaitOk(this.cmdMaker.makeSetSatelliteMode(false))) && (await this.setupSplitBand());
    if (!isReady) {
      AppMainLogger.warn(`無線機をSPLITに設定できませんでした。`);
      // 途中で失敗しており、無線機がSATELLITE、SPLITのどちらの状態か分からないため、両方をOffにする（できない場合は、定期処理で再試行する）
      this.state.isSplitOffPending = true;
      const isOff = await this.sendSplitOff();
      this.state.satelliteMode = Constant.Transceiver.SatelliteMode.UNSET;
      // memo: Offにできていない場合は、Offにした後の定期処理で読み取る
      if (isOff) {
        await this.getFreqFromIcom();
        await this.getModeFromIcom();
      }
      return false;
    }
    AppMainLogger.debug(`SPLITモード（RST→無線機） On`);

    // 現在のRxを画面に反映させる
    // memo: 前回と同じ値でも、通知先がRxに変わるため、必ず通知されるようにする
    this.state.currentRxOpeMode = "";
    await this.getModeFromIcom();
    this.state.isRecvRxFreqUpdate = true;

    // Txは、次の定期処理で必ず送信する
    this.state.requestTxResend();

    return true;
  }

  /**
   * SPLITで使用するバンド、VFOを準備する
   * @returns メインバンドのVFO Aを選択し、SPLITをOnにできた場合はtrue
   */
  private async setupSplitBand(): Promise<boolean> {
    if (!(await this.switchMainBand())) {
      return false;
    }
    await this.getFreqFromIcom();
    // memo: 入れ替え後のバンドのVFOとSPLITは、この後のensureSplitReadyで設定する
    await this.switchBandIfNeed();
    return await this.ensureSplitReady();
  }

  /**
   * メインバンドのVFO Aを選択し、SPLITがOnの状態にする（既にその状態の場合は何も送信しない）
   * @returns できなかった場合はfalse（次の周期で再試行する）
   */
  private async ensureSplitReady(): Promise<boolean> {
    if (!(await this.switchMainBand())) {
      return false;
    }
    if (!this.state.isVfoASelected) {
      this.state.isVfoASelected = await this.sendAndWaitOk(this.cmdMaker.makeSwitchVfoA());
    }
    if (this.state.isVfoASelected && !this.state.isSplitOn) {
      this.state.isSplitOn = await this.sendAndWaitOk(this.cmdMaker.makeSetSplit(true));
    }
    return this.state.isVfoASelected && this.state.isSplitOn;
  }

  /**
   * VFO Aを選択し、無線機のSPLITをOffにする
   * 送信中、または送信状態を取得できない場合は、送信周波数が変わるおそれがあるため行わない。
   * できなかった場合は、定期処理で再試行する。再試行では、無線機がSATELLITEの場合は、先にSATELLITEをOffにする。
   * @param isStopping 接続の停止時か（再試行の機会がないため、SATELLITEかの取得、トーンのOffに失敗しても、SPLITのOffを行う）
   * @returns SPLITをOffにできた場合はtrue
   */
  private async sendSplitOff(isStopping = false): Promise<boolean> {
    // VFO Bに残っているトーン（Auto On中にSPLITを終了する場合、送信中などでOffにできなかった場合）は、SPLITをOffにするときにOffにする
    if (this.state.pendingTone?.toneHz === null || this.state.isSplitToneOn) {
      this.state.isToneOffPending = true;
    }
    this.state.pendingTone = null;

    // memo: 停止時は再試行の機会がないため、一時的な無応答では保留にならないよう、リトライする
    const res = await this.sendAndSyncRecvWithRetry(
      this.cmdMaker.makeGetTxStatus(),
      "GET_TX_STATUS",
      MAX_CMD_SEND_RETRY_COUNT
    );
    const isTransmitting = TransceiverIcomRecvParser.parseIsTransmitting(res);
    if (isTransmitting !== false) {
      AppMainLogger.warn(
        isTransmitting === null
          ? `無線機の送信状態を取得できないため、SPLITのOffを保留します。`
          : `無線機が送信中のため、SPLITのOffを保留します。`
      );
      this.state.isSplitOffPending = true;
      return false;
    }

    // 無線機がSATELLITEの場合は、SPLITを設定できないため、先にSATELLITEをOffにする
    if (this.state.isSplitOffPending) {
      const isRadioSatellite = await this.fetchIsRadioSatelliteMode();
      if (isRadioSatellite === null && !isStopping) {
        AppMainLogger.warn(`無線機がSATELLITEかを取得できないため、SPLITのOffを保留します。`);
        return false;
      }
      if (isRadioSatellite) {
        if (!(await this.sendAndWaitOk(this.cmdMaker.makeSetSatelliteMode(false)))) {
          AppMainLogger.warn(`無線機のSATELLITEをOffにできないため、SPLITのOffを保留します。`);
          return false;
        }
        AppMainLogger.debug(`サテライトモード（RST→無線機） false`);
      }
    }

    // 保留しているトーンのOffを行う（トーンは、SPLITで使用したVFO Bに設定されている）
    if (this.state.isToneOffPending) {
      const isTried = await this.doOnVfoB(async () => {
        if (await this.sendAndWaitOk(this.cmdMaker.makeSetToneCmd(false))) {
          this.state.endToneOffPending();
        }
      });
      if (this.state.isToneOffPending) {
        // 送信が始まった場合は、失敗の回数に含めず、次の周期に再試行する
        if (!isTried || (!isStopping && !this.state.failToneOff())) {
          AppMainLogger.warn(`トーンをOffにできないため、SPLITのOffを保留します。`);
          this.state.isSplitOffPending = true;
          return false;
        }
        AppMainLogger.warn(`トーンをOffにできませんでした。SPLITのOffを優先します。`);
        this.state.endToneOffPending();
      }
    }

    const isVfoASelected = await this.sendAndWaitOk(this.cmdMaker.makeSwitchVfoA());
    const isSplitOff = await this.sendAndWaitOk(this.cmdMaker.makeSetSplit(false));
    this.state.isSplitOffPending = !isVfoASelected || !isSplitOff;
    if (this.state.isSplitOffPending) {
      AppMainLogger.warn(`無線機のSPLITをOffにできませんでした。`);
      return false;
    }

    AppMainLogger.debug(`SPLITモード（RST→無線機） Off`);
    return true;
  }

  /**
   * （メインループ向け）保留している無線機のSPLITのOffを再試行する
   * @returns 保留がない、またはOffにできた場合はtrue（falseの場合は、無線機のSPLITが解除されていないため、読み書きを行わないこと）
   */
  private async retrySplitOff(): Promise<boolean> {
    if (!this.state.isSplitOffPending) {
      return true;
    }
    if (!this.isReceived && !(await this.checkFirstRecv())) {
      return false;
    }
    if (!(await this.sendSplitOff())) {
      return false;
    }
    // 保留中はTx側（VFO B）の値を読み取っている可能性があるため、読み取り直す
    this.state.isRecvRxFreqUpdate = true;
    return true;
  }

  /**
   * 接続後に一度も受信していない場合（無線機の電源Offなど）に、無線機が応答するかを、無線機の状態を変えないコマンドで確認する
   * memo: 起動時の受信タイムアウトの時間を過ぎてから送信すると、タイムアウトと判定されてシリアルが切断されるため、
   *       以降は、画面からの設定要求がある場合のみ確認する（タイムアウトとして通知される）
   * @returns 無線機から受信した場合はtrue
   */
  private async checkFirstRecv(): Promise<boolean> {
    const isBeforeTimeout = new Date().getTime() / 1000 < this.startSec + RECV_TIEOUT_SEC_FOR_BOOT;
    if (isBeforeTimeout || this.state.isReqRxFreqUpdate || this.state.isReqRxModeUpdate) {
      await this.fetchIsTransmitting();
    }
    return this.isReceived;
  }

  /**
   * （メインループ向け）SPLITモードで、無線機と送受信を行う
   * 送信中、または送信状態を取得できない場合は、読み書きを行わず、要求を保持して次の周期に再試行する。
   */
  private async sendAndRecvForSplit(comId: number): Promise<void> {
    // 処理するものがない場合は、何も送信しない
    const isReady = this.state.isVfoASelected && this.state.isSplitOn;
    if (isReady && !this.state.isRxUpdate() && !this.isSplitTxUpdate()) {
      return;
    }

    if ((await this.fetchIsTransmitting()) !== false) {
      AppMainLogger.debug(`${comId}：送信中、または送信状態を取得できないため、無線機の制御を見送ります。`);
      return;
    }

    if (!(await this.ensureSplitReady())) {
      return;
    }

    // Rx（VFO A）
    if (this.state.isRxUpdate()) {
      if (await this.switchBandIfNeed()) {
        // 入れ替え後のバンドには、VFO、SPLIT、Txが設定されていないため、設定し直す
        this.state.isVfoASelected = false;
        this.state.isSplitOn = false;
        this.state.requestTxResend();
        if (!(await this.ensureSplitReady())) {
          return;
        }
      }
      await this.sendAndRecvForMainForLoop(comId);
    }

    // Tx（VFO B）
    await this.sendTxForSplit(comId);
  }

  /**
   * SPLITモードで、無線機へ送信するTxの項目があるかを返す
   */
  private isSplitTxUpdate(): boolean {
    return this.state.isReqTxFreqUpdate || this.state.isReqTxModeUpdate || this.state.pendingTone !== null;
  }

  /**
   * SPLITモードで、Tx（VFO B）の周波数、運用モード、トーンを送信する
   */
  private async sendTxForSplit(comId: number): Promise<void> {
    if (!this.splitSpec) {
      return;
    }

    // 前回送信した値からの変化が小さい場合は、送信しない
    const thresholdHz = getIcomSplitTxThresholdHz(this.splitSpec, this.state.getReqTxMode());
    if (this.state.isReqTxFreqUpdate && !this.state.shouldSendTxFreq(thresholdHz)) {
      this.state.isReqTxFreqUpdate = false;
    }

    // VFOを切り替えずに設定できる機種
    if (this.splitSpec.canWriteUnselectedVfo) {
      await this.sendTxFreqForSplit(comId, async (freqHz) => {
        return await this.sendAndWaitOk(this.cmdMaker.makeSetUnselectedVfoFreq(freqHz));
      });
      await this.sendTxModeForSplit(comId, async (opeMode, dataMode) => {
        return await this.sendAndWaitOk(this.cmdMaker.makeSetUnselectedVfoMode(opeMode, dataMode));
      });
      // トーンは、選択中のVFOにしか設定できない
      if (this.state.pendingTone) {
        await this.doOnVfoB(async () => await this.sendToneForSplit());
      }
      return;
    }

    // VFO Bに切り替えて設定する機種
    if (!this.isSplitTxUpdate()) {
      return;
    }
    await this.doOnVfoB(async () => {
      await this.sendTxFreqForSplit(comId, async (freqHz) => {
        // memo: 周波数の設定には、無線機からの応答がない
        await this.sendFreq(freqHz);
        return true;
      });
      await this.sendTxModeForSplit(comId, async (opeMode, dataMode) => {
        return (
          (await this.sendAndWaitOk(this.cmdMaker.makeSetOpeMode(opeMode))) &&
          (await this.sendAndWaitOk(this.cmdMaker.makeSetDataMode(dataMode)))
        );
      });
      await this.sendToneForSplit();
    });
  }

  /**
   * SPLITモードで、Tx周波数の要求を送信する（失敗した場合は、要求を残し、次の周期に再試行する）
   * @param send 送信処理（成功した場合はtrueを返す）
   */
  private async sendTxFreqForSplit(comId: number, send: (freqHz: number) => Promise<boolean>): Promise<void> {
    if (!this.state.isReqTxFreqUpdate) {
      return;
    }

    const seq = this.state.beginSend("txFreq");
    const freqHz = this.state.getReqTxFreqHz();
    AppMainLogger.debug(`${comId}：Tx周波数（RST→無線機） ${freqHz}`);
    if (!(await send(freqHz))) {
      AppMainLogger.warn(`Tx周波数を設定できなかったため、次の周期で再試行します。 ${freqHz}`);
      return;
    }
    this.state.endSend("txFreq", seq);
    this.state.markTxFreqSent(freqHz, seq);
  }

  /**
   * SPLITモードで、Txの運用モードの要求を送信する（失敗した場合は、要求を残し、次の周期に再試行する）
   * @param send 送信処理（成功した場合はtrueを返す）
   */
  private async sendTxModeForSplit(
    comId: number,
    send: (opeMode: string, dataMode: string) => Promise<boolean>
  ): Promise<void> {
    if (!this.state.isReqTxModeUpdate) {
      return;
    }

    const seq = this.state.beginSend("txMode");
    const opeMode = this.state.getReqTxMode();
    const dataMode = this.state.getReqTxDataMode();
    AppMainLogger.debug(`${comId}：Tx運用モード（RST→無線機） ${opeMode}/${dataMode}`);
    if (!(await send(opeMode, dataMode))) {
      AppMainLogger.warn(`Tx運用モードを設定できなかったため、次の周期で再試行します。 ${opeMode}/${dataMode}`);
      return;
    }
    this.state.endSend("txMode", seq);
  }

  /**
   * SPLITモードで、保留しているトーンを、選択中のVFO（VFO B）に設定する
   * 失敗した場合は、保留のままとし、次の周期に再試行する。
   */
  private async sendToneForSplit(): Promise<void> {
    const tone = this.state.pendingTone;
    if (!tone) {
      return;
    }

    let toneFreqCmd: Uint8Array | null = null;
    if (tone.toneHz !== null) {
      try {
        toneFreqCmd = this.cmdMaker.makeSetToneFreqCmd(tone.toneHz);
      } catch (e) {
        // 設定できない値のため、再試行しない
        AppMainLogger.warn(`設定できないトーン周波数のため、設定しません。 ${String(e)}`);
        this.state.pendingTone = null;
        return;
      }
    }

    AppMainLogger.debug(`TONE設定（RST→無線機） ${tone.toneHz ?? "Off"}`);
    if (toneFreqCmd !== null) {
      // memo: 途中で失敗した場合も、トーンがOnになっている可能性があるため、送信の前に設定する
      this.state.isSplitToneOn = true;
    }
    const isDone =
      (await this.sendAndWaitOk(this.cmdMaker.makeSetToneCmd(toneFreqCmd !== null))) &&
      (toneFreqCmd === null || (await this.sendAndWaitOk(toneFreqCmd)));
    if (isDone && toneFreqCmd === null) {
      this.state.isSplitToneOn = false;
    }
    // 送信中に新しい要求が届いた場合は、残しておく
    if (isDone && this.state.pendingTone === tone) {
      this.state.pendingTone = null;
    }
  }

  /**
   * VFO Bを選択して処理を行い、VFO Aに戻す
   * 送信中は、VFOの切り替えで送信周波数が変わってしまうため行わない。
   * VFO Aに戻せなかった場合は、次の周期に、他の処理より先に再試行する。
   * @returns 送信中などのため、VFO Bへの切り替えを行わなかった場合はfalse
   */
  private async doOnVfoB(action: () => Promise<void>): Promise<boolean> {
    if ((await this.fetchIsTransmitting()) !== false) {
      AppMainLogger.debug(`送信中、または送信状態を取得できないため、VFO Bの設定を見送ります。`);
      return false;
    }

    // memo: 応答がない場合も切り替わっている可能性があるため、結果によらずVFO Aに戻す
    this.state.isVfoASelected = false;
    try {
      if (await this.sendAndWaitOk(this.cmdMaker.makeSwitchVfoB())) {
        await action();
      }
    } finally {
      this.state.isVfoASelected = await this.sendAndWaitOk(this.cmdMaker.makeSwitchVfoA());
    }
    if (!this.state.isVfoASelected) {
      AppMainLogger.warn(`VFO Aに戻せなかったため、次の周期で再試行します。`);
    }
    return true;
  }

  /**
   * SPLITモードの、AutoOn時の初期処理
   * 送信中などで設定できなかったものは、定期処理で送信する。
   */
  private async initAutoOnForSplit(
    txFreqHz: number,
    rxFreqHz: number,
    txModeText: string,
    rxModeText: string,
    toneHz: number | null
  ): Promise<void> {
    if (rxFreqHz) {
      this.state.setReqRxFreqHz(rxFreqHz, true);
    }
    if (txFreqHz) {
      this.state.setReqTxFreqHz(txFreqHz, true);
    }
    this.state.setReqRxMode(...this.getValFromModeText(rxModeText), true);
    this.state.setReqTxMode(...this.getValFromModeText(txModeText), true);

    // トーンは、FM、FM-Dでのみ設定できる
    const isToneMode =
      txModeText === Constant.Transceiver.OpeMode.FM || txModeText === Constant.Transceiver.OpeMode.FM_D;
    this.splitAutoToneHz = isToneMode && toneHz ? toneHz : null;
    this.state.pendingTone = { toneHz: this.splitAutoToneHz };

    this.comId += 1;
    await this.sendAndRecvForSplit(this.comId);
  }

  /**
   * SPLITモードの、AutoOff時の処理（VFO BのトーンをOffにする）
   * 送信中などで設定できなかった場合は、定期処理で送信する。
   */
  private async autoOffForSplit(): Promise<void> {
    this.state.pendingTone = { toneHz: null };
    if ((await this.fetchIsTransmitting()) === false && (await this.ensureSplitReady())) {
      await this.doOnVfoB(async () => await this.sendToneForSplit());
    }
  }

  /**
   * SPLITモードで受信したトランシーブのデータが、Rx（メインバンドのVFO A）のものかを判定する
   * 送信中は、無線機の表示がTx側（VFO B）に変わり、Txの周波数・運用モードが通知されるため、対象としない。
   */
  private async isSplitRxTransceive(): Promise<boolean> {
    // RSTがVFO Bを選択している間のデータは、RSTの操作によるもの
    if (!this.state.isVfoASelected) {
      return false;
    }

    // サブバンドの操作は、Rx/Txのいずれでもないため反映しない
    this.state.isMain = await this.isCurrentMainBand();
    if (!this.state.isMain) {
      // 操作中のバンドの切り替えを避けるため、送信を一時停止する。再開後に、メインバンドのRxを読み取り直す
      this.state.isRecvRxFreqUpdate = true;
      this.waitTimer.start(Constant.Transceiver.TRANSCEIVE_WAIT_MS);
      return false;
    }

    const isTransmitting = await this.fetchIsTransmitting();
    if (isTransmitting === null) {
      // 送信中かを確認できない場合は反映せず、次の周期で読み取り直す
      this.state.isRecvRxFreqUpdate = true;
    }
    return isTransmitting === false;
  }

  /**
   * 受信したトランシーブの周波数が、最後に設定、または取得したRx周波数と同じかを返す
   */
  private isSameRxFreq(recvData: string): boolean {
    return recvData.length === 22 && TransceiverIcomRecvParser.parseFreq(recvData) === this.state.getRecvRxFreqHz();
  }

  /**
   * 無線機がSATELLITEかを取得する（無線機側で変更された場合など、RSTの状態と異なることがあるため）
   * @returns 取得できなかった場合（応答なし、NGなど）はnull
   */
  private async fetchIsRadioSatelliteMode(): Promise<boolean | null> {
    const res = await this.sendAndSyncRecvWithRetry(
      this.cmdMaker.makeGetSatelliteMode(),
      "GET_SATELLITE_MODE",
      MAX_CMD_SEND_RETRY_COUNT
    );
    return res.substring(8, 12) === "165a" ? TransceiverIcomRecvParser.parseSatelliteMode(res) : null;
  }

  /**
   * 無線機が送信中かを取得する
   * @returns 取得できなかった場合はnull
   */
  private async fetchIsTransmitting(): Promise<boolean | null> {
    const res = await this.sendAndSyncRecv(this.cmdMaker.makeGetTxStatus(), "GET_TX_STATUS");
    return TransceiverIcomRecvParser.parseIsTransmitting(res);
  }

  /**
   * 設定コマンドを送信し、OK（FB）の応答を確認する（応答がない場合はリトライする）
   * @returns OKの応答を受信した場合はtrue
   */
  private async sendAndWaitOk(cmdData: Uint8Array): Promise<boolean> {
    const res = await this.sendAndSyncRecvWithRetry(cmdData, "SET_ACK", MAX_CMD_SEND_RETRY_COUNT);
    return res.substring(8, 10) === "fb";
  }
}
