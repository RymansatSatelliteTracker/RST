import Constant from "@/common/Constant.js";
import type { SatelliteModeType } from "@/common/types/satelliteSettingTypes.js";
import TransceiverUtil from "@/common/util/TransceiverUtil.js";

// RSTが無線機へ設定した値と同一の自動通知（AI）を、無線機側の操作と誤認しないために無視する時間（ミリ秒）
const ECHO_IGNORE_MS = 500;

/**
 * 無線機への設定要求の種類
 */
export type YaesuReqItem = "rxFreq" | "txFreq" | "rxMode" | "txMode";

/**
 * RSTとYAESU無線機の周波数とモードの値と更新状態を保持するクラス
 * （ICOM用の TransceiverIcomState から、YAESUでは不要な概念（メイン/サブ切替、データモード、Rx読み取り待ち）を除いたもの）
 */
export default class TransceiverYaesuState {
  // サテライトモード（未設定／SATELLITE／SPLIT）
  public satelliteMode: SatelliteModeType = Constant.Transceiver.SatelliteMode.UNSET;

  // 無線機に設定したい周波数、モード
  private reqRxFreqHz = 0;
  private reqTxFreqHz = 0;
  private reqRxMode = "";
  private reqTxMode = "";

  // 更新フラグ
  public isReqRxFreqUpdate = false;
  public isReqTxFreqUpdate = false;
  public isReqRxModeUpdate = false;
  public isReqTxModeUpdate = false;

  // 要求番号（要求を受け付けるたびに進める。送信の完了を待つ間に、新しい要求が届いたかの判定用）
  private readonly reqSeq: Record<YaesuReqItem, number> = { rxFreq: 0, txFreq: 0, rxMode: 0, txMode: 0 };
  // 強制設定の要求の番号（送信の完了を待つ間に届いた要求が、強制設定かの判定用）
  private readonly forceSeq = { rxFreq: 0, txFreq: 0 };
  // Rx周波数を送信中か（送信の完了待ちを含む）
  private isRxFreqSending = false;

  // 未送信のRx周波数の要求が、強制設定（AutoOnなど）によるものか（無線機側の操作より優先する）
  public isReqRxFreqForce = false;

  // Tx周波数を、送信間引き（前回送信値との差の判定）によらず、必ず送信するか
  private isReqTxFreqForce = false;
  // 無線機へ最後に送信したTx周波数（0は未送信）
  private lastSentTxFreqHz = 0;

  // Tx VFOへ最後に書き込んだ周波数（0は未書き込み）
  // memo: lastSentTxFreqHzは、送信間引きの解除のため0に戻ることがあるため、VFOずれの判定用に別に保持する
  private txVfoFreqHz = 0;
  // VFOずれ（無線機側でTx VFOに切り替えられた状態）を検知中か
  public isVfoShifted = false;
  // 無線機に設定できず、保留しているトーン（toneHz=nullはトーンOff）。保留がない場合はnull
  public pendingTone: { toneHz: number | null } | null = null;

  // 無線機から取得したRx周波数（0は未取得）
  private recvRxFreqHz = 0;
  // 現在の運用モード（RSTが保持しているもの）
  public currentRxMode = "";
  public currentTxMode = "";

  // RSTが無線機へ最後に送信したRxの周波数・モードと、その送信時刻（自動通知の除外判定用）
  private sentRxFreqHz = 0;
  private sentRxMode = "";
  private sentRxAt = 0;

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
   * Rxの要求（周波数、モード）があるかを返す
   */
  public isRxUpdate(): boolean {
    return this.isReqRxFreqUpdate || this.isReqRxModeUpdate;
  }

  /**
   * Txの要求（周波数、モード）があるかを返す
   */
  public isTxUpdate(): boolean {
    return this.isReqTxFreqUpdate || this.isReqTxModeUpdate;
  }

  /**
   * RSTから無線機に設定したいRx周波数をセットする
   * @param isForce 強制設定（同一周波数でも強制的に無線機へ送信する場合はtrueを指定する）
   */
  public setReqRxFreqHz(freqHz: number, isForce: boolean = false): void {
    // 無線機の現在の値と同じ場合は、送信不要のため、残っている要求も取り下げる
    // memo: 無線機側の操作をRSTへ通知すると、画面から同じ値の要求が返ってくる。これを未送信の要求として残すと、
    //       送信の一時停止中に続けて行われた操作を検知できず、停止の解除後に、古い値で上書きしてしまう。
    // memo: 送信中は、無線機の値が変わる途中のため、送信前の値へ戻す要求も、取り下げずに受け付ける。
    if (!isForce && !this.isRxFreqSending && this.recvRxFreqHz === freqHz) {
      this.reqRxFreqHz = freqHz;
      this.cancelReqRxFreq();
      return;
    }
    if (!isForce && this.reqRxFreqHz === freqHz) {
      return;
    }
    this.reqRxFreqHz = freqHz;
    this.reqSeq.rxFreq += 1;
    this.isReqRxFreqUpdate = true;
    if (isForce) {
      this.isReqRxFreqForce = true;
      this.forceSeq.rxFreq = this.reqSeq.rxFreq;
    }
  }

  /**
   * 未送信のRx周波数の要求を取り下げる（送信不要の場合、無線機側の操作を優先する場合）
   */
  public cancelReqRxFreq(): void {
    this.isReqRxFreqUpdate = false;
    this.isReqRxFreqForce = false;
  }

  /**
   * RSTから無線機に設定したいTx周波数をセットする
   * @param isForce 強制設定（同一周波数でも、送信間引きによらず強制的に無線機へ送信する場合はtrueを指定する）
   */
  public setReqTxFreqHz(freqHz: number, isForce: boolean = false): void {
    if (!isForce && this.reqTxFreqHz === freqHz) {
      return;
    }
    this.reqTxFreqHz = freqHz;
    this.reqSeq.txFreq += 1;
    this.isReqTxFreqUpdate = true;
    if (isForce) {
      this.isReqTxFreqForce = true;
      this.forceSeq.txFreq = this.reqSeq.txFreq;
    }
  }

  /**
   * RSTから無線機に設定したいRx運用モードをセットする
   * @param isForce 強制設定（同一モードでも強制的に設定する場合はtrueを指定する）
   */
  public setReqRxMode(mode: string | null, isForce: boolean = false): void {
    if (!mode) {
      return;
    }
    if (!isForce && this.reqRxMode === mode) {
      return;
    }
    // 無線機の現在のモードと同じ場合は、送信不要とする（無線機側の操作の通知により、画面から返ってきた要求。周波数と同様）
    if (!isForce && !this.isReqRxModeUpdate && this.currentRxMode === mode) {
      this.reqRxMode = mode;
      return;
    }
    this.reqRxMode = mode;
    this.reqSeq.rxMode += 1;
    // 現在のモードも更新しておく
    this.currentRxMode = mode;
    this.isReqRxModeUpdate = true;
  }

  /**
   * RSTから無線機に設定したいTx運用モードをセットする
   * Txのモードが変わった場合は、Tx周波数も必ず送信する（モードによって送信間引きの閾値が異なるため）。
   * @param isForce 強制設定（同一モードでも強制的に設定する場合はtrueを指定する）
   */
  public setReqTxMode(mode: string | null, isForce: boolean = false): void {
    if (!mode) {
      return;
    }
    if (!isForce && this.reqTxMode === mode) {
      return;
    }
    this.reqTxMode = mode;
    this.reqSeq.txMode += 1;
    this.currentTxMode = mode;
    this.isReqTxModeUpdate = true;
    // 間引いて送信していないTx周波数がある場合は、送信し直す
    if (this.reqTxFreqHz && this.lastSentTxFreqHz && this.reqTxFreqHz !== this.lastSentTxFreqHz) {
      this.reqSeq.txFreq += 1;
      this.isReqTxFreqUpdate = true;
    }
    this.lastSentTxFreqHz = 0;
  }

  /**
   * 要求の送信を開始する。送信の終了時に、必ずendSendを呼ぶこと
   * @returns 送信する要求の番号（endSendに渡す）
   */
  public beginSend(item: YaesuReqItem): number {
    if (item === "rxFreq") {
      this.isRxFreqSending = true;
    }
    return this.reqSeq[item];
  }

  /**
   * 要求の送信を終了する
   * 送信に失敗した場合、および送信の完了を待つ間に新しい要求が届いた場合は、要求を残し、次の周期に送信させる。
   * @param seq beginSendが返した要求の番号
   * @param isSent 送信できたか
   */
  public endSend(item: YaesuReqItem, seq: number, isSent: boolean): void {
    if (item === "rxFreq") {
      this.isRxFreqSending = false;
    }
    if (!isSent) {
      return;
    }

    // 強制設定は、送信の完了を待つ間に届いた要求によるもののみ、残す
    if (item === "rxFreq" && this.forceSeq.rxFreq <= seq) {
      this.isReqRxFreqForce = false;
    } else if (item === "txFreq" && this.forceSeq.txFreq <= seq) {
      this.isReqTxFreqForce = false;
    }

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
   * 以下の場合は送信する：強制設定、前回送信値が未設定、前回送信値との差が閾値以上。
   * @param thresholdHz 送信間引きの閾値（Hz）
   */
  public shouldSendTxFreq(thresholdHz: number): boolean {
    if (this.isReqTxFreqForce || this.lastSentTxFreqHz === 0) {
      return true;
    }
    return Math.abs(this.reqTxFreqHz - this.lastSentTxFreqHz) >= thresholdHz;
  }

  /**
   * Tx周波数を無線機へ送信したことを記録する（要求の解除は、endSendで行う）
   * @param vfoFreqHz Tx VFOに設定される周波数（無線機の分解能に丸めた値。省略時はfreqHzと同じ）
   */
  public markTxFreqSent(freqHz: number, vfoFreqHz: number = freqHz): void {
    this.lastSentTxFreqHz = freqHz;
    this.txVfoFreqHz = vfoFreqHz;
  }

  /**
   * 最後に送信したTx周波数の記録を消去する（次回のTx周波数を、送信間引きによらず必ず送信させる）
   */
  public resetLastSentTxFreqHz(): void {
    this.lastSentTxFreqHz = 0;
  }

  /**
   * Tx周波数の要求を、送信せずに取り下げる（送信間引き、または送信しない値のため）
   */
  public skipTxFreq(): void {
    this.isReqTxFreqUpdate = false;
  }

  /**
   * 表示中のVFOから読み取った周波数が、Tx VFOのものとみなせるか（VFOずれの可能性があるか）を返す
   * Tx VFOへ書き込んだ周波数とバンドが一致し、かつRx VFOの周波数とバンドが異なる場合に、Tx VFOとみなす。
   * memo: RxとTxのバンドが逆の衛星へ切り替えた直後は、RSTの要求値が先に入れ替わるため、要求値とは比較しない。
   * SPLITモードでは、RxとTxが同じバンドのため、周波数の一致で判定する。
   * memo: RxとTxが同じ周波数の場合は、どちらのVFOかを区別できないため、falseを返す。
   */
  public isTxVfoFreq(freqHz: number): boolean {
    if (!this.txVfoFreqHz || !this.recvRxFreqHz) {
      return false;
    }
    if (this.isSplitMode) {
      return freqHz === this.txVfoFreqHz && freqHz !== this.recvRxFreqHz;
    }
    const band = TransceiverUtil.analizeAmateurBandRange(freqHz);
    return (
      band === TransceiverUtil.analizeAmateurBandRange(this.txVfoFreqHz) &&
      band !== TransceiverUtil.analizeAmateurBandRange(this.recvRxFreqHz)
    );
  }

  /**
   * 表示中のVFOから読み取った周波数が、Rx VFOのものとみなせるか（VFOずれから復帰したか）を返す
   * memo: 「Tx VFOのバンドと異なる」ことでは判定しない。Tx VFOがアマチュアバンドの範囲外（146MHz超など）に変更されると、
   *       復帰と誤判定し、RxとTxを逆のVFOに書き込んでしまうため。
   * SPLITモードでは、RxとTxが同じバンドのため、最後のRx周波数との一致で判定する。
   */
  public isRxVfoFreq(freqHz: number): boolean {
    if (this.isSplitMode) {
      return freqHz === this.recvRxFreqHz;
    }
    return (
      TransceiverUtil.analizeAmateurBandRange(freqHz) === TransceiverUtil.analizeAmateurBandRange(this.recvRxFreqHz)
    );
  }

  /**
   * 無線機から取得したRx周波数をセットする
   */
  public setRecvRxFreqHz(freqHz: number): void {
    this.recvRxFreqHz = freqHz;
  }

  /**
   * RSTが無線機へRxの周波数・モードを送信したことを記録する（自動通知の除外判定用）
   */
  public markRxSent(freqHz: number | null, mode: string | null): void {
    this.sentRxAt = Date.now();
    if (freqHz !== null) {
      this.sentRxFreqHz = freqHz;
    }
    if (mode !== null) {
      this.sentRxMode = mode;
    }
  }

  /**
   * 指定のRx周波数が、RSTが直近に送信した値と同一か（自動通知の除外対象か）を返す
   */
  public isEchoOfSentRxFreq(freqHz: number): boolean {
    return Date.now() - this.sentRxAt < ECHO_IGNORE_MS && this.sentRxFreqHz === freqHz;
  }

  /**
   * 指定のRx運用モードが、RSTが直近に送信した値と同一か（自動通知の除外対象か）を返す
   */
  public isEchoOfSentRxMode(mode: string): boolean {
    return Date.now() - this.sentRxAt < ECHO_IGNORE_MS && this.sentRxMode === mode;
  }

  /**
   * 周波数、モードの更新状態を含む、全ての状態をリセットする
   */
  public resetAll(): void {
    this.satelliteMode = Constant.Transceiver.SatelliteMode.UNSET;
    this.reqRxFreqHz = 0;
    this.reqTxFreqHz = 0;
    this.reqRxMode = "";
    this.reqTxMode = "";
    this.isReqRxFreqUpdate = false;
    this.isReqTxFreqUpdate = false;
    this.isReqRxModeUpdate = false;
    this.isReqTxModeUpdate = false;
    this.isReqRxFreqForce = false;
    this.isReqTxFreqForce = false;
    this.isRxFreqSending = false;
    this.lastSentTxFreqHz = 0;
    this.txVfoFreqHz = 0;
    this.isVfoShifted = false;
    this.pendingTone = null;
    this.recvRxFreqHz = 0;
    this.currentRxMode = "";
    this.currentTxMode = "";
    this.sentRxFreqHz = 0;
    this.sentRxMode = "";
    this.sentRxAt = 0;
  }

  // Getter
  public getRecvRxFreqHz(): number {
    return this.recvRxFreqHz;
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
  public getLastSentTxFreqHz(): number {
    return this.lastSentTxFreqHz;
  }
}
