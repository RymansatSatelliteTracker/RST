import Constant from "@/common/Constant.js";

/**
 * CI-Vコマンド
 */
export const CivCommand = class {
  // プリアンプル
  static readonly PREAMBLE = 0xfe;
  // ポストアンプル
  static readonly POSTAMBLE = 0xfd;
  // PCの送受信時アドレス
  static readonly PC_ADDRESS = 0xe0;

  // 周波数の設定(トランシーブ)
  static readonly SET_FREQUENCY = 0x00; //0x05;
  // 周波数の読み込み
  static readonly GET_FREQUENCY = 0x03;
  // モードの設定(非トランシーブ)
  static readonly SET_MODE = 0x06; // 0x01;
  // モードの読み込み
  static readonly GET_MODE = 0x04;

  // MAIN/SUBバンドの切り替え
  static readonly SWITCH_BAND = 0x07;
  // メインバンド
  static readonly MAIN_BAND = 0xd0;
  // サブバンド
  static readonly SUB_BAND = 0xd1;
  // メインバンドとサブバンドを入れ替える
  static readonly INVERT_BAND = 0xb0;

  // SPLITの設定
  static readonly SET_SPLIT = 0x0f;
  // 選択／非選択VFOの周波数の設定
  static readonly VFO_FREQUENCY = 0x25;
  // 選択／非選択VFOの運用モードの設定
  static readonly VFO_MODE = 0x26;
  // 非選択VFOの指定（VFO_FREQUENCY、VFO_MODEのサブコマンド）
  static readonly UNSELECTED_VFO = 0x01;
  // 送受信状態
  static readonly TRX_STATUS = 0x1c;

  // // 連続するコマンドの結合を回避するためのパディング
  // static readonly PADDING = 0x00;

  /**
   * バンド
   */
  public static readonly Band = class {
    static readonly MAIN = "00";
    static readonly SUB = "01";
  };

  /**
   * 無線機データモード
   */
  public static readonly DataMode = class {
    // Off
    static readonly OFF = "00";
    // On
    static readonly ON = "01";
  };

  /**
   * 無線機フィルタ
   */
  public static readonly Filter = class {
    // フィルタ０～１
    static readonly FIL0 = 0x00;
    static readonly FIL1 = 0x01;
  };
};

/**
 * ICOM無線機のコマンド生成クラス
 */
export default class TransceiverIcomCmdMaker {
  private civAddress: number = 0x0;
  private transceiverId: string = "";

  public constructor(civAddress: number, transceiverId: string) {
    this.civAddress = civAddress;
    this.transceiverId = transceiverId;
  }

  /**
   * コマンド共通のプレフィックスを返す
   */
  private makePrefix(): Uint8Array {
    return new Uint8Array([CivCommand.PREAMBLE, CivCommand.PREAMBLE, this.civAddress, CivCommand.PC_ADDRESS]);
  }

  /**
   * コマンド共通のサフィックスを返す
   */
  private makeSuffix(): Uint8Array {
    return new Uint8Array([
      CivCommand.POSTAMBLE,
      // memo: 現状はパディングがなくても問題なく動作するのでコメントアウト。そのうち削除する
      // CivCommand.PADDING, // 後続コマンドとの結合を回避するためのパディング
    ]);
  }

  /**
   * トランシーブモードの設定コマンドを返す
   * @param onOff 0x00: Off, 0x01: On
   */
  public makeSetTranceive(onOff: number): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      0x1a, // セット ― 外部端子 ― CI-V ― CI-Vトランシーブの設定
      0x05,
      0x01,
      0x27,
      onOff,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * VFO Aに切り替えコマンドを返す
   */
  public makeSwitchVfoA(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SWITCH_BAND,
      0x00, // VFO Aにする
      ...this.makeSuffix(),
    ]);
  }

  /**
   * VFO Bに切り替えコマンドを返す
   */
  public makeSwitchVfoB(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SWITCH_BAND,
      0x01, // VFO Bにする
      ...this.makeSuffix(),
    ]);
  }

  /**
   * SPLITの設定（On/Off）コマンドを返す
   */
  public makeSetSplit(isOn: boolean): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SET_SPLIT,
      isOn ? 0x01 : 0x00,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 選択していないVFOに周波数を設定するコマンドを返す
   * memo: IC-9700のメインバンドのみ。サテライトモード中は使用できない
   */
  public makeSetUnselectedVfoFreq(freq: number): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.VFO_FREQUENCY,
      CivCommand.UNSELECTED_VFO,
      ...this.makeFreqData(freq),
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 選択していないVFOに運用モード、データモードを設定するコマンドを返す
   * memo: IC-9700のメインバンドのみ。サテライトモード中は使用できない
   */
  public makeSetUnselectedVfoMode(mode: string, dataMode: string): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.VFO_MODE,
      CivCommand.UNSELECTED_VFO,
      parseInt(mode, 16),
      parseInt(dataMode, 16),
      // memo: 1A06と異なり、データモードOffでもフィルターは01～03で指定する
      CivCommand.Filter.FIL1,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機の送信状態を取得するコマンドを返す
   */
  public makeGetTxStatus(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.TRX_STATUS,
      0x00,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機のバンドを取得するコマンドを返す
   */
  public makeGetBand(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SWITCH_BAND,
      0xd2,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機をメインバンドに切り替えるコマンドを返す
   */
  public makeSwitchToMainBand(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SWITCH_BAND,
      CivCommand.MAIN_BAND,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機をサブバンドに切り替えるコマンドを返す
   */
  public makeSwitchToSubBand(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SWITCH_BAND,
      CivCommand.SUB_BAND,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * メインバンドとサブバンドを入れ替えるコマンドを返す
   */
  public makeSetInvertBand(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SWITCH_BAND,
      CivCommand.INVERT_BAND,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機に周波数を設定するコマンドを返す
   */
  public makeSetFreq(freq: number): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SET_FREQUENCY,
      ...this.makeFreqData(freq),
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 周波数のデータ部（BCD、下位の桁から順の5バイト）を返す
   */
  private makeFreqData(freq: number): number[] {
    // 周波数を10桁の文字列に変換
    const freqStr = Math.floor(freq).toString();
    const freqs = freqStr.padStart(10, "0").split("");

    return [
      parseInt(freqs[8] + freqs[9], 16),
      parseInt(freqs[6] + freqs[7], 16),
      parseInt(freqs[4] + freqs[5], 16),
      parseInt(freqs[2] + freqs[3], 16),
      parseInt(freqs[0] + freqs[1], 16),
    ];
  }

  /**
   * 無線機に運用モードを設定するコマンドを返す
   */
  public makeSetOpeMode(mode: string): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.SET_MODE,
      parseInt(mode, 16),
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機にデータモードを設定するコマンドを返す
   */
  public makeSetDataMode(dataMode: string): Uint8Array {
    // データモードをOffにする場合はフィルターは00固定にする必要がある（ic-9700のマニュアルより）
    let fil = CivCommand.Filter.FIL0;
    if (dataMode === CivCommand.DataMode.ON) {
      // フィルターは01～03まで設定可能だが、RSTの画面でフィルターを指定することは現状考慮していないため01固定としている。
      fil = CivCommand.Filter.FIL1;
    }

    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部（1A06）
      ...new Uint8Array([0x1a, 0x06, parseInt(dataMode, 16), fil]),
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機から現在のデータモードを取得するコマンドを返す
   */
  public makeGetDataMode(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部（1A06）
      ...new Uint8Array([0x1a, 0x06]),
      ...this.makeSuffix(),
    ]);
  }

  /**
   * サテライトモードの設定コマンドを返す
   * @param {boolean} isSatelliteMode サテライトモード設定
   */
  public makeSetSatelliteMode(isSatelliteMode: boolean): Uint8Array {
    // IC910の場合は、コマンドが異なる
    let cmd = [0x16, 0x5a]; // IC910以外の機種
    if (this.transceiverId === Constant.Transceiver.TransceiverId.ICOM_IC910) {
      cmd = [0x1a, 0x07];
    }

    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      ...cmd,
      isSatelliteMode ? 0x01 : 0x00,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * サテライトモードの取得コマンドを返す
   */
  public makeGetSatelliteMode(): Uint8Array {
    // IC910の場合は、コマンドが異なる
    let cmd = [0x16, 0x5a]; // IC910以外の機種
    if (this.transceiverId === Constant.Transceiver.TransceiverId.ICOM_IC910) {
      cmd = [0x1a, 0x07];
    }

    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      ...cmd,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機から現在の周波数を読み取るコマンドを返す
   */
  public makeGetFreq(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.GET_FREQUENCY,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * 無線機から現在のモードを読み取るコマンドを返す
   */
  public makeGetMode(): Uint8Array {
    return new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      CivCommand.GET_MODE,
      ...this.makeSuffix(),
    ]);
  }

  /**
   * TONEの設定（On/Off）コマンドを返す
   */
  public makeSetToneCmd(isOn: boolean): Uint8Array {
    const toneCmd = new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      ...[0x16, 0x42],
      isOn ? 0x01 : 0x00, // 00: Off, 01: On
      ...this.makeSuffix(),
    ]);
    return toneCmd;
  }

  /**
   * TONE（レピータ用トーン）周波数の設定コマンドを返す
   * @param toneHz
   * @returns
   */
  public makeSetToneFreqCmd(toneHz: number): Uint8Array {
    // 周波数を"00XXXX"形式の文字列に変換
    const toneStr = this.geneToneHzStr(toneHz);

    const toneCmd = new Uint8Array([
      ...this.makePrefix(),
      // コマンド部
      ...[0x1b, 0x00],
      parseInt(toneStr[0] + toneStr[1], 16),
      parseInt(toneStr[2] + toneStr[3], 16),
      parseInt(toneStr[4] + toneStr[5], 16),
      ...this.makeSuffix(),
    ]);

    return toneCmd;
  }

  /**
   * TONE周波数設定コマンドのデータ部を返す
   * @param toneHz
   * @returns 以下形式の文字列を返す
   *     1桁目:0（固定）
   *     2桁目:0（固定）
   *     3桁目:100Hz桁
   *     4桁目:10Hz桁
   *     5桁目:1Hz桁
   *     6桁目:0.1Hz桁
   */
  private geneToneHzStr(toneHz: number): string {
    const toneNum = Number(toneHz);
    if (toneNum > 999.9) {
      throw new Error("toneHzは999.9以下の値を指定してください。");
    }

    // 小数点付きの周波数の場合
    const toneStr = toneNum.toString();
    if (toneStr.indexOf(".") >= 0) {
      // 10倍して文字列化（四捨五入は浮動小数点誤差対策）
      const toneStrMultiplied = Math.round(toneNum * 10).toString();
      // 前方6桁0埋めで返す
      return toneStrMultiplied.padStart(6, "0");
    }

    // 小数点なしの場合（末尾に0.1Hz桁の0を付与し、前方6桁0埋め）
    return (toneStr + "0").padStart(6, "0");
  }
}
