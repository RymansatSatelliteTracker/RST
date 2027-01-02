import Constant from "@/common/Constant.js";
import type { SatelliteModeType } from "@/common/types/satelliteSettingTypes.js";

// Rx周波数の読み取りに失敗した場合に再試行する上限回数（超えた場合は保留を解除し、RSTからの要求を再開する）
const MAX_RX_READ_RETRY_COUNT = 3;

// SPLITをOffにするときの、トーンのOffを試行する上限回数（達した場合はトーンのOffを諦め、SPLITのOffを優先する）
const MAX_TONE_OFF_TRY_COUNT = 3;

/**
 * 無線機への設定要求の種類
 */
export type IcomReqItem = "rxFreq" | "txFreq" | "rxMode" | "txMode";

/**
 * RSTとICOM無線機の周波数とモードの値と更新状態を保持するクラス
 */
export default class TransceiverIcomState {
  // バンドの状態
  public isMain = true;
  // サテライトモード（未設定／SATELLITE／SPLIT）
  public satelliteMode: SatelliteModeType = Constant.Transceiver.SatelliteMode.UNSET;

  // 無線機に設定したい周波数、モード
  private reqRxFreqHz = 0;
  private reqTxFreqHz = 0;
  private reqRxMode = ""; // Rx運用モード
  private reqTxMode = ""; // Tx運用モード
  private reqRxDataMode = ""; // Rxデータモード
  private reqTxDataMode = ""; // Txデータモード

  // 無線機から取得した周波数
  private recvTxFreqHz = 0;
  private recvRxFreqHz = 0;

  // 更新フラグ
  public isReqTxFreqUpdate = false;
  public isReqRxFreqUpdate = false;
  public isReqTxModeUpdate = false;
  public isReqRxModeUpdate = false;
  public isRecvTxFreqUpdate = false;
  public isRecvRxFreqUpdate = false;

  // 要求番号（要求を受け付けるたびに進める。送信の完了を待つ間に、新しい要求が届いたかの判定用）
  private readonly reqSeq: Record<IcomReqItem, number> = { rxFreq: 0, txFreq: 0, rxMode: 0, txMode: 0 };

  // サブバンド（Tx）のトランシーブ受信後、連動して変化したRx周波数を無線機から読み取るまでの間はtrue
  public isRxReadPending = false;
  private rxReadFailCount = 0;

  // （SPLIT）VFO Aを選択していることを確認できているか（falseの場合は、次の処理の前にVFO Aを選択し直す）
  public isVfoASelected = false;
  // （SPLIT）無線機のSPLITをOnにできているか（falseの場合は、次の処理の前に設定し直す）
  public isSplitOn = false;
  // SPLITモードを終了したが、無線機のSPLITをOffにできていないか（送信中、応答なしなど。定期処理で再試行する）
  public isSplitOffPending = false;
  // AutoOffなどで、SPLITで使用したVFO BのトーンをOffにする必要があるが、できていないか（SPLITをOffにするときに、あわせてOffにする）
  public isToneOffPending = false;
  // SPLITで使用したVFO Bに、トーンを設定しているか
  public isSplitToneOn = false;
  // 保留しているトーンのOffに失敗した回数
  private toneOffFailCount = 0;
  // （SPLIT）無線機にまだ設定していないトーン（toneHz=nullはトーンOff）。ない場合はnull
  public pendingTone: { toneHz: number | null } | null = null;
  // （SPLIT）無線機へ最後に送信したTx周波数（0の場合は、送信間引きによらず必ず送信する）
  private lastSentTxFreqHz = 0;

  // 現在の運用モード
  public currentTxOpeMode = "";
  public currentRxOpeMode = "";
  // 現在のデータモード（運用モードとセットで画面側へ送るために状態を保持する必要がある）
  public currentTxDataMode = "";
  public currentRxDataMode = "";

  /**
   * SATELLITEモードかを返す
   */
  public get isSatelliteMode(): boolean {
    return this.satelliteMode === Constant.Transceiver.SatelliteMode.SATELLITE;
  }

  /**
   * SPLITモードかを返す
   */
  public get isSplitMode(): boolean {
    return this.satelliteMode === Constant.Transceiver.SatelliteMode.SPLIT;
  }

  /**
   * RxとTxを別々に扱うモード（SATELLITE、またはSPLIT）かを返す
   */
  public get isTxRxSeparated(): boolean {
    return this.satelliteMode !== Constant.Transceiver.SatelliteMode.UNSET;
  }

  /**
   * Rx（メインバンド）の周波数、モードが更新されているかを返す
   */
  public isRxUpdate(): boolean {
    return this.isReqRxFreqUpdate || this.isReqRxModeUpdate || this.isRecvRxFreqUpdate;
  }

  /**
   * Tx（サブバンド）の周波数、モードが更新されているかを返す
   */
  public isTxUpdate(): boolean {
    return this.isReqTxFreqUpdate || this.isReqTxModeUpdate || this.isRecvTxFreqUpdate;
  }

  /**
   * RSTから無線機に設定したいRx周波数をセットする
   * @param isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public setReqRxFreqHz(freqHz: number, isForce: boolean = false): void {
    // 現在保持している値と同一の場合は何もしない（不要なバンド切り替えを抑止する）
    if (!isForce && this.reqRxFreqHz === freqHz) {
      return;
    }
    this.reqRxFreqHz = freqHz;
    this.reqSeq.rxFreq += 1;
    this.isReqRxFreqUpdate = true;
  }

  /**
   * RSTから無線機に設定したいTx周波数をセットする
   * @param isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public setReqTxFreqHz(freq: number, isForce: boolean = false): void {
    // 現在保持している値と同一の場合は何もしない（不要なバンド切り替えを抑止する）
    if (!isForce && this.reqTxFreqHz === freq) {
      return;
    }
    this.reqTxFreqHz = freq;
    this.reqSeq.txFreq += 1;
    this.isReqTxFreqUpdate = true;
    if (isForce) {
      this.lastSentTxFreqHz = 0;
    }
  }

  /**
   * RSTから無線機に設定したいRx運用モード、データモードをセットする
   * @param isForce 強制設定（同一モードでも強制的に設定する場合はtrueを指定する）
   */
  public setReqRxMode(mode: string | null, dataMode: string, isForce: boolean = false): void {
    if (!mode) {
      return;
    }

    // 現在保持している値と同一の場合は何もしない（不要なバンド切り替えを抑止する）
    if (!isForce && this.reqRxMode === mode && this.reqRxDataMode === dataMode) {
      return;
    }

    // 設定したいモードを保存する
    this.reqRxMode = mode;
    this.reqRxDataMode = dataMode;
    this.reqSeq.rxMode += 1;

    // 現在のモードも更新しておく
    this.currentRxOpeMode = mode;
    this.currentRxDataMode = dataMode;

    this.isReqRxModeUpdate = true;
  }

  /**
   * RSTから無線機に設定したいTx運用モード、データモードをセットする
   * @param isForce 強制設定（同一モードでも強制的に設定する場合はtrueを指定する）
   */
  public setReqTxMode(mode: string | null, dataMode: string, isForce: boolean = false): void {
    if (!mode) {
      return;
    }

    // 現在保持している値と同一の場合は何もしない（不要なバンド切り替えを抑止する）
    if (!isForce && this.reqTxMode === mode && this.reqTxDataMode === dataMode) {
      return;
    }

    // 設定したいモードを保存する
    this.reqTxMode = mode;
    this.reqTxDataMode = dataMode;
    this.reqSeq.txMode += 1;
    // 運用モードによって送信間引きの閾値が異なるため、間引いて送信していないTx周波数がある場合は、送信し直す
    if (this.isSplitMode && this.reqTxFreqHz && this.lastSentTxFreqHz && this.reqTxFreqHz !== this.lastSentTxFreqHz) {
      this.reqSeq.txFreq += 1;
      this.isReqTxFreqUpdate = true;
    }
    // 次のTx周波数は必ず送信させる
    this.lastSentTxFreqHz = 0;

    // 現在のモードも更新しておく
    this.currentTxOpeMode = mode;
    this.currentTxDataMode = dataMode;

    this.isReqTxModeUpdate = true;
  }

  /**
   * 要求の送信を開始する
   * @returns 送信する要求の番号（endSendに渡す）
   */
  public beginSend(item: IcomReqItem): number {
    return this.reqSeq[item];
  }

  /**
   * 要求の送信を終了する
   * 送信の完了を待つ間に新しい要求が届いた場合は、要求を残し、次の周期に送信させる。
   * @param seq beginSendが返した要求の番号
   */
  public endSend(item: IcomReqItem, seq: number): void {
    if (this.reqSeq[item] !== seq) {
      return;
    }

    switch (item) {
      case "rxFreq":
        this.isReqRxFreqUpdate = false;
        break;
      case "txFreq":
        this.isReqTxFreqUpdate = false;
        break;
      case "rxMode":
        this.isReqRxModeUpdate = false;
        break;
      case "txMode":
        this.isReqTxModeUpdate = false;
        break;
    }
  }

  /**
   * Tx周波数を、今回、無線機へ送信すべきかを返す
   * @param thresholdHz 送信間引きの閾値（Hz）
   */
  public shouldSendTxFreq(thresholdHz: number): boolean {
    return this.lastSentTxFreqHz === 0 || Math.abs(this.reqTxFreqHz - this.lastSentTxFreqHz) >= thresholdHz;
  }

  /**
   * Tx周波数を無線機へ送信したことを記録する
   * 送信の完了を待つ間に新しい要求が届いた場合は、強制設定の可能性があるため記録しない。
   * @param seq beginSendが返した要求の番号
   */
  public markTxFreqSent(freqHz: number, seq: number): void {
    if (this.reqSeq.txFreq === seq) {
      this.lastSentTxFreqHz = freqHz;
    }
  }

  /**
   * RSTが無線機へ設定したRx周波数を、無線機側の値として保持する（無線機からの読み取りは予約しない）
   */
  public markRxFreqSent(freqHz: number): void {
    this.recvRxFreqHz = freqHz;
  }

  /**
   * Txの周波数、運用モードを、次の定期処理で必ず送信させる（未設定の項目は対象外）
   */
  public requestTxResend(): void {
    if (this.reqTxFreqHz) {
      this.setReqTxFreqHz(this.reqTxFreqHz, true);
    }
    this.setReqTxMode(this.reqTxMode, this.reqTxDataMode, true);
  }

  /**
   * 無線機から取得したRx周波数をセットする
   */
  public setRecvRxFreqHz(freq: number): void {
    // 現在保持している値と同一の場合は何もしない（不要なバンド切り替えを抑止する）
    if (this.recvRxFreqHz === freq) {
      return;
    }
    this.recvRxFreqHz = freq;
    this.isRecvRxFreqUpdate = true;
    // 無線機での周波数変更は片側の変更のみが通知されるため、Tx側の周波数も更新されたものとして、データ取得対象としておく
    this.isRecvTxFreqUpdate = true;
  }

  /**
   * 無線機から取得したTx周波数をセットする
   */
  public setRecvTxFreqHz(freq: number): void {
    // 現在保持している値と同一の場合は何もしない（不要なバンド切り替えを抑止する）
    if (this.recvTxFreqHz === freq) {
      return;
    }
    this.recvTxFreqHz = freq;
    this.isRecvTxFreqUpdate = true;
    // 無線機での周波数変更は片側の変更のみが通知されるため、Rx側の周波数も更新されたものとして、データ取得対象としておく
    this.isRecvRxFreqUpdate = true;
  }

  /**
   * Rx（メインバンド）の周波数、モードの更新状態をリセットする
   */
  public resetRx(): void {
    this.isReqRxFreqUpdate = false;
    this.isReqRxModeUpdate = false;
    this.isRecvRxFreqUpdate = false;
  }

  /**
   * Tx（サブバンド）の周波数、モードの更新状態をリセットする
   */
  public resetTx(): void {
    this.reqTxMode = "";
    this.isReqTxFreqUpdate = false;
    this.isReqTxModeUpdate = false;
    this.isRecvTxFreqUpdate = false;
  }

  /**
   * Rx周波数の読み取り待ちを開始する
   * 無線機側のTxダイヤル操作に連動してRxが変化しているため、RST側の古い周波数要求を破棄し、Rxの読み取りを予約する。
   * 要求値も未設定に戻し、解除後に同じ値が再要求されても重複判定でスキップされないようにする。
   */
  public startRxReadPending(): void {
    this.isRxReadPending = true;
    this.rxReadFailCount = 0;
    this.isReqTxFreqUpdate = false;
    this.isReqRxFreqUpdate = false;
    this.reqTxFreqHz = 0;
    this.reqRxFreqHz = 0;
    // 受信したTx周波数が前回と同一でも、Rxの読み取りが必ず行われるようにする
    this.isRecvRxFreqUpdate = true;
  }

  /**
   * Rx周波数の読み取り待ちを解除する
   * 読み取り待ちの間に予約されていたRxの読み取りも取り消す（読み取り済み、またはRx値を受信済みで不要となるため）。
   */
  public endRxReadPending(): void {
    if (this.isRxReadPending) {
      this.isRecvRxFreqUpdate = false;
    }
    this.isRxReadPending = false;
    this.rxReadFailCount = 0;
  }

  /**
   * （SPLIT）保留しているトーンのOffを終了する
   */
  public endToneOffPending() {
    this.isToneOffPending = false;
    this.isSplitToneOn = false;
    this.toneOffFailCount = 0;
  }

  /**
   * （SPLIT）保留しているトーンのOffに失敗した場合の処理
   * 上限に達するまでは保留を維持し、次の周期で再試行する。上限に達した場合は、SPLITをOffにできなくなるのを防ぐため保留を解除する。
   * @returns 上限に達して保留を解除した場合はtrue
   */
  public failToneOff(): boolean {
    this.toneOffFailCount += 1;
    if (this.toneOffFailCount < MAX_TONE_OFF_TRY_COUNT) {
      return false;
    }
    this.endToneOffPending();
    return true;
  }

  /**
   * Rx周波数の読み取り失敗を記録する
   * 上限回数に達するまでは読み取り待ちを維持し、次の周期で再試行する。上限に達した場合は、RSTからの要求を
   * 破棄し続けないよう読み取り待ちを解除する。
   * @returns 上限に達して読み取り待ちを解除した場合はtrue
   */
  public failRxRead(): boolean {
    if (!this.isRxReadPending) {
      return false;
    }

    this.rxReadFailCount += 1;
    if (this.rxReadFailCount >= MAX_RX_READ_RETRY_COUNT) {
      this.endRxReadPending();
      return true;
    }

    // 再試行のため、Rxの読み取りを再度予約する
    this.isRecvRxFreqUpdate = true;
    return false;
  }

  /**
   * 周波数、モードの更新状態をリセットする
   */
  public resetAll(): void {
    this.resetRx();
    this.resetTx();
    this.endRxReadPending();
  }

  // Getter
  public getRecvRxFreqHz(): number {
    return this.recvRxFreqHz;
  }
  public getRecvTxFreqHz(): number {
    return this.recvTxFreqHz;
  }
  public getReqRxFreqHz(): number {
    return this.reqRxFreqHz;
  }
  public getReqTxFreqHz(): number {
    return this.reqTxFreqHz;
  }
  public getReqRxMode(): string {
    return this.reqRxMode;
  }
  public getReqTxMode(): string {
    return this.reqTxMode;
  }
  public getReqRxDataMode(): string {
    return this.reqRxDataMode;
  }
  public getReqTxDataMode(): string {
    return this.reqTxDataMode;
  }
}
