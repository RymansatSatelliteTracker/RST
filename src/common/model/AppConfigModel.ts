import Constant from "@/common/Constant.js";
import type { autoModeFreqType } from "@/common/types/satelliteSettingTypes.js";
import type { LangType } from "@/common/types/types.js";

/**
 * アプリケーション設定モデル
 */
export class AppConfigModel {
  // アプリバージョン
  public appVersion = "0.0.3";

  // 表示言語
  public lang: LangType = "ja";

  // TLE設定
  public tle: AppConfigTle = new AppConfigTle();

  // 対象衛星リスト
  public satellites: AppConfigSatellite[] = [];

  // 衛星グループリスト
  public satelliteGroups: AppConfigSatelliteGroup[] = [];

  // 衛星情報
  public satelliteSetting = new AppConfigSatelliteSetting();

  // 無線機設定
  public transceiver = new AppConfigTransceiver();

  // ローテータ設定
  public rotator = new AppConfigRotator();

  // 地上局設定
  public groundStation = new AppConfigGroundStation();

  // 地上局2設定
  public groundStation2 = new AppConfigGroundStation2();

  // メイン画面表示設定
  public mainDisplay = new AppConfigMainDisplay();
}

/**
 * TLE設定
 */
export class AppConfigTle {
  // TLE最終取得日時（UnixTime）
  public lastRetrievedDate = 0;
  // TLE URLリスト
  public urls: AppConfigTleUrl[] = [];
}

/**
 * TLE URLリスト
 */
export class AppConfigTleUrl {
  // TLE URL
  public url = "";
  // 有効TLE URL
  public enable = false;
}

/**
 * 対象衛星
 */
export class AppConfigSatellite {
  // 衛星ID
  public satelliteId: number = -1;
  // グループID
  public groupId: number = Constant.SatSetting.DEFAULT_SATELLITE_GROUP_ID;
  // ユーザ登録衛星フラグ
  public userRegistered = false;
  //ユーザ登録衛星名
  public userRegisteredSatelliteName = "";
  // ユーザ登録衛星TLE
  public userRegisteredTle = "";
  // ユーザ登録衛星OMM(OmmItemのJSON文字列)
  public userRegisteredOmm = "";
  // 対象衛星NORAD ID
  public noradId: string = "";
  // 自動設定時に使用するアップリンク設定
  public autoModeUplinkFreq: autoModeFreqType = 1;
  // 対象衛星アップリンク設定1
  public uplink1 = new Uplink();
  // 対象衛星アップリンク設定2
  public uplink2 = new Uplink();
  // 対象衛星アップリンク設定3
  public uplink3 = new Uplink();
  // 自動設定時に使用するダウンリンク設定
  public autoModeDownlinkFreq: autoModeFreqType = 1;
  // 対象衛星ダウンリンク設定1
  public downlink1 = new Downlink();
  // 対象衛星ダウンリンク設定2
  public downlink2 = new Downlink();
  // 対象衛星ダウンリンク設定3
  public downlink3 = new Downlink();
  // 対象衛星ビーコン設定
  public beacon = new Beacon();
  // 衛星モード有効フラグ
  public enableSatelliteMode = false;
  // SPLITモード有効フラグ（衛星モード有効フラグと両方trueの場合は、衛星モードを優先する）
  public enableSplitMode = false;
  // 衛星モード
  public satelliteMode = Constant.Transceiver.TrackingMode.NORMAL;
  // 固定モード（衛星固定/受信固定/送信固定）
  public dopplerShiftMode: string = Constant.Transceiver.DopplerShiftMode.FIXED_SAT;
  // トーン周波数
  public toneHz: number | null = null;
  // 対象衛星概要
  public outline = "";
}

/**
 * アップリンク設定タイプ
 */
export class Uplink {
  // アップリンク周波数(Hz)
  public uplinkHz: number | null = null;
  // アップリンクモード
  public uplinkMode = "";
}

/**
 * ダウンリンク設定タイプ
 */
export class Downlink {
  // ダウンリンク周波数(Hz)
  public downlinkHz: number | null = null;
  // ダウンリンクモード
  public downlinkMode = "";
}

/**
 * ビーコン設定タイプ
 */
export class Beacon {
  // ビーコン周波数(Hz)
  public beaconHz: number | null = null;
  // ビーコンモード
  public beaconMode = "";
}

/**
 * 衛星グループ
 */
export class AppConfigSatelliteGroup {
  // 衛星グループID
  public groupId = -1;
  // 衛星グループ名
  public groupName = "";
  // 衛星グループ衛星IDリスト
  public satelliteIds: number[] = [];
}

/**
 * 衛星設定
 */
export class AppConfigSatelliteSetting {
  // 衛星パス抽出最小仰角
  public satelliteChoiceMinEl = 0;
}

/**
 * 無線機設定
 */
export class AppConfigTransceiver {
  // 無線機シリアルポート
  public port = "";
  // 無線機のCI-Vアドレス(icom無線機のみ必須)
  public civAddress = "";
  // 無線機のメーカーID
  public makerId = "";
  // 無線機ID
  public transceiverId = "";
  // 無線機ボーレート（bps）
  public baudrateBps = "";
  // 無線機IPアドレス
  public ipAddress = "";
  // 無線機IPアドレスポート
  public ipPort = "";
  // 自動周波数制御インターバル（秒）
  public autoTrackingIntervalSec = "1";
  // 自動追尾準備・終了時間（分）
  public autoTrackingStartEndTime = "1";
  // 無線機操作後ドップラーシフト再開時間（秒）
  public dopplerResumeDelaySec = "2";
  // 無線機の送信周波数
  public txFrequency = "2430.000.000";
  // 無線機の受信周波数
  public rxFrequency = "0480.000.000";
}

/**
 * ローテータ設定
 */
export class AppConfigRotator {
  // ローテータシリアルポート
  public port = "";
  // ローテーターのメーカーID
  public makerId = "";
  // ローテータID
  public rotatorId = "";
  // ローテータボーレート（bps）
  public baudrateBps = "";
  // ローテーターIPアドレス
  public ipAddress = "";
  // ローテーターIPアドレスポート
  public ipPort = "";
  // 起点角度
  public basePositionDegree = 0;
  // ローテーター最小方位
  public rangeAzMin = 0;
  // ローテーター最大方位
  public rangeAzMax = 360;
  // ローテーター最小仰角
  public rangeElMin = 0;
  // ローテーター最大仰角
  public rangeElMax = 180;
  // 動作モード
  public moveMode = Constant.Config.Rotator.MOVE_MODE_NORMAL;
  // 自動追尾開始分
  public startAgoMinute = 0;
  // パーク方位
  public parkPosAz = 0;
  // パーク仰角
  public parkPosEl = 0;
}

/**
 * 地上局設定
 */
export class AppConfigGroundStation {
  // 地上局標高
  public height = -1;
  // 地上局緯度
  public lat = -1;
  // 地上局経度
  public lon = -1;
}

/**
 * 地上局2設定
 */
export class AppConfigGroundStation2 {
  // 地上局2有効フラグ
  public enable = false;
  // 地上局標高
  public height = -1;
  // 地上局緯度
  public lat = -1;
  // 地上局経度
  public lon = -1;
}

/**
 * メインの画面表示設定
 */
export class AppConfigMainDisplay {
  // 表示する衛星のグループ
  public activeSatelliteGroupId = -1;
  // フォーカスする衛星のID
  public activeSatelliteId = -1;
}
