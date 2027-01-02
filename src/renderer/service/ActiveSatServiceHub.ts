import Constant from "@/common/Constant.js";
import type { BeaconType, DownlinkType, UplinkType } from "@/common/types/satelliteSettingTypes.js";
import ApiActiveSat from "@/renderer/api/ApiActiveSat.js";
import ApiAppConfig from "@/renderer/api/ApiAppConfig.js";
import ApiAppConfigSatellite from "@/renderer/api/ApiAppConfigSatellite.js";
import AutoTrackingHelper from "@/renderer/common/util/AutoTrackingHelper.js";
import GroundStationServiceFactory from "@/renderer/common/util/GroundStationServiceFactory.js";
import OrbitLineServiceFactory from "@/renderer/common/util/OrbitLineServiceFactory.js";
import SatelliteServiceFactory from "@/renderer/common/util/SatelliteServiceFactory.js";
import FrequencyTrackService from "@/renderer/service/FrequencyTrackService.js";
import type GroundStationService from "@/renderer/service/GroundStationService.js";
import type OrbitLineService from "@/renderer/service/OrbitLineService.js";
import type OverlapPassesService from "@/renderer/service/OverlapPassesService.js";
import type SatelliteService from "@/renderer/service/SatelliteService.js";
import type { GroundStation } from "@/renderer/types/location-type.js";
import type { PassesCache } from "@/renderer/types/pass-type.js";

/**
 * アクティブ衛星関係のハブクラス
 */
export default class ActiveSatServiceHub {
  // シングルトンインスタンス
  private static instance: ActiveSatServiceHub = new ActiveSatServiceHub();

  // // 現在の基準時刻
  // private baseDate: Date = new Date();

  private activeSatIndex: number = 0;

  // 地上局1(自局)の位置
  private groundStation: GroundStation | null = null;
  // 地上局2(他局)の位置
  private groundStation2: GroundStation | null = null;

  // 衛星グループ、アクティブ衛星が変更された場合のコールバックリスト
  private activeSatChangeCallbacks: (() => void | Promise<void>)[] = [];

  // 基準時刻が変更された場合のコールバックリスト
  private baseDateChangeCallbacks: (() => void | Promise<void>)[] = [];

  // アクティブ衛星情報の更新処理を直列化するためのPromiseチェーン
  private changeSatGrpQueue: Promise<void> = Promise.resolve();

  // アクティブ衛星のSatelliteService
  private satService: SatelliteService | null = null;
  // 衛星グループのSatelliteServiceリスト
  private satServices: SatelliteService[] = [];
  // 衛星グループのSatelliteServiceリスト（アクティブ衛星を除いたもの）
  private withoutActiveSatServices: SatelliteService[] = [];
  // 人工衛星の軌道クラス
  private orbitLineService: OrbitLineService | null = null;
  // 地上局クラス
  private groundStationService: GroundStationService | null = null;
  // 重複可視時間クラス
  private overlapPassesService: OverlapPassesService | null = null;
  // アクティブ衛星の周波数計算サービス
  private frequencyTrackService: FrequencyTrackService | null = null;

  // アクティブ衛星のアップリンク設定
  private uplinkFreq: UplinkType | null = null;
  // アクティブ衛星のダウンリンク設定
  private downlinkFreq: DownlinkType | null = null;
  // アクティブ衛星のビーコン設定
  private beaconFreq: BeaconType | null = null;
  // アクティブ衛星の衛星モード
  private satelliteMode: boolean = false;
  // アクティブ衛星のSPLITモード
  private splitMode: boolean = false;
  // アクティブ衛星のトラッキングモード
  private satTrackMode: string | null = null;
  // アクティブ衛星の固定モード
  private dopplerShiftMode: string = Constant.Transceiver.DopplerShiftMode.FIXED_SAT;
  // アクティブ衛星のTone周波数
  private toneHz: number | null = null;

  /**
   * シングルトンのため、コンストラクタは隠蔽
   */
  private constructor() {}

  /**
   * シングルトンインタンスを返す
   */
  public static getInstance() {
    return this.instance;
  }

  /**
   * アクティブ衛星情報の取得を開始する
   */
  public async start() {
    // 表示中の衛星グループが変更された場合のコールバックを設定
    // memo: 初回取得中に他コンポーネントがアクティブ衛星を変更した場合に通知を取りこぼさないよう、
    //       初回取得より前に登録する
    ApiActiveSat.onChangeActiveSatelliteGroup(() => {
      void this.onChangeSatGrp();
    });

    // 最新情報を取得
    await this.onChangeSatGrp();
  }

  /**
   * 衛星パス抽出最小仰角を更新する
   */
  public async updateSatChoiceMinEl(satChoiceMinEl: number) {
    if (!this.satService) {
      return;
    }

    // 地上局
    this.groundStationService = await GroundStationServiceFactory.create(this.satService, satChoiceMinEl);

    // 2か所の地上局が有効な場合は、重複するAOS/LOSを取得する
    const appConfig = await ApiAppConfig.getAppConfig();
    if (appConfig.groundStation2.enable) {
      this.overlapPassesService = await GroundStationServiceFactory.createOverlapPassesService(
        this.satService,
        satChoiceMinEl
      );
    } else {
      this.overlapPassesService = null;
    }

    // コールバックを実行
    this.activeSatChangeCallbacks.forEach((callback) => {
      void callback();
    });
  }

  /**
   * 衛星グループ、アクティブ衛星が変更された場合のコールバックを追加する
   */
  public addOnChangeActiveSat(callback: () => void | Promise<void>) {
    this.activeSatChangeCallbacks.push(callback);
  }

  /**
   * 基準時刻が変更された場合のコールバックを追加する
   */
  public addOnChangeBaseDate(callback: () => void | Promise<void>) {
    this.baseDateChangeCallbacks.push(callback);
  }

  /**
   * 表示中の衛星グループが変更された場合のイベントハンドラ
   * memo: 並行実行すると古い呼び出しの結果が後から上書きするため、直列に実行する。
   *       各実行は開始時点のAppConfigを読み込むため、最後に積まれた実行の内容が最終状態になる。
   */
  private onChangeSatGrp(): Promise<void> {
    const next = this.changeSatGrpQueue.then(() => this.refreshActiveSat());
    // 例外が発生してもチェーンが途切れないようにする（呼び出し元には例外を返す）
    this.changeSatGrpQueue = next.catch(() => {});
    return next;
  }

  /**
   * 現在のアクティブ衛星で各サービスを生成しなおし、コールバックを実行する
   */
  private async refreshActiveSat() {
    // 現在のアクティブ衛星でSatelliteServiceを生成しなおす
    this.satService = await SatelliteServiceFactory.createByActiveSat();
    if (!this.satService) {
      return;
    }

    // 衛星グループのSatelliteServiceリスト
    this.satServices = await SatelliteServiceFactory.createBySatGroup();
    this.withoutActiveSatServices = await SatelliteServiceFactory.createBySatGroup(false);

    // 人工衛星の軌道
    this.orbitLineService = await OrbitLineServiceFactory.create(this.satService);

    // 地上局
    this.groundStationService = await GroundStationServiceFactory.create(this.satService);

    // 2か所の地上局が有効な場合は、重複するAOS/LOSを取得する
    const appConfig = await ApiAppConfig.getAppConfig();
    if (appConfig.groundStation2.enable) {
      this.overlapPassesService = await GroundStationServiceFactory.createOverlapPassesService(this.satService);
    } else {
      this.overlapPassesService = null;
    }

    // アクティブ衛星の周波数計算サービス
    this.frequencyTrackService = new FrequencyTrackService(this.satService);

    // アクティブ衛星のIndex
    this.activeSatIndex = await this.getSatIndex();

    // 地上局1(自局)の位置
    this.groundStation = {
      enable: true,
      latitude: appConfig.groundStation.lat,
      longitude: appConfig.groundStation.lon,
      height: appConfig.groundStation.height,
    };

    // 地上局2(他局)の位置
    this.groundStation2 = {
      enable: appConfig.groundStation2.enable,
      latitude: appConfig.groundStation2.lat,
      longitude: appConfig.groundStation2.lon,
      height: appConfig.groundStation2.height,
    };

    // アクティブ衛星の無線設定を取得する
    await this.getTransceiverSetting();

    // コールバックを実行
    this.activeSatChangeCallbacks.forEach((callback) => {
      void callback();
    });
  }

  /**
   * グループ内のアクティブ衛星のIndexを返す
   */
  private async getSatIndex() {
    // 衛星グループを取得
    const satGrp = await ApiActiveSat.getActiveSatelliteGroup();
    if (!satGrp || !satGrp.mainSatelliteOmm) {
      return 0;
    }

    // グループ内のアクティブ衛星のIndexを返す
    for (let ii = 0; ii < satGrp.activeSatellites.length; ii++) {
      const activeSat = satGrp.activeSatellites[ii];
      if (satGrp.mainSatelliteId === activeSat.satelliteId) {
        return ii;
      }
    }

    return 0;
  }

  /**
   * アクティブ衛星の無線設定を取得する
   */
  private async getTransceiverSetting(): Promise<void> {
    // 衛星グループを取得
    const satGrp = await ApiActiveSat.getActiveSatelliteGroup();
    if (!satGrp || !satGrp.mainSatelliteOmm) {
      return;
    }

    const appConfigSatellite = await ApiAppConfigSatellite.getUserRegisteredAppConfigSatellite(
      satGrp.mainSatelliteId,
      satGrp.activeSatelliteGroupId
    );
    if (!appConfigSatellite) {
      return;
    }

    // アクティブ衛星のアップリンク設定
    switch (appConfigSatellite.autoModeUplinkFreq) {
      case 2:
        // アップリンク設定が2の場合は、設定2を使用する
        this.uplinkFreq = {
          uplinkHz: appConfigSatellite.uplink2.uplinkHz ?? null,
          uplinkMode: appConfigSatellite.uplink2.uplinkMode,
        };
        break;
      case 3:
        // アップリンク設定が3の場合は、設定3を使用する
        this.uplinkFreq = {
          uplinkHz: appConfigSatellite.uplink3.uplinkHz ?? null,
          uplinkMode: appConfigSatellite.uplink3.uplinkMode,
        };
        break;
      default:
        // それ以外の場合は、設定1を使用する
        this.uplinkFreq = {
          uplinkHz: appConfigSatellite.uplink1.uplinkHz ?? null,
          uplinkMode: appConfigSatellite.uplink1.uplinkMode,
        };
        break;
    }

    // アクティブ衛星のダウンリンク設定
    switch (appConfigSatellite.autoModeDownlinkFreq) {
      case 2:
        // ダウンリンク設定が2の場合は、設定2を使用する
        this.downlinkFreq = {
          downlinkHz: appConfigSatellite.downlink2.downlinkHz ?? null,
          downlinkMode: appConfigSatellite.downlink2.downlinkMode,
        };
        break;
      case 3:
        // ダウンリンク設定が3の場合は、設定3を使用する
        this.downlinkFreq = {
          downlinkHz: appConfigSatellite.downlink3.downlinkHz ?? null,
          downlinkMode: appConfigSatellite.downlink3.downlinkMode,
        };
        break;
      default:
        // それ以外は設定1を使用する
        this.downlinkFreq = {
          downlinkHz: appConfigSatellite.downlink1.downlinkHz ?? null,
          downlinkMode: appConfigSatellite.downlink1.downlinkMode,
        };
        break;
    }

    // アクティブ衛星のビーコン設定
    this.beaconFreq = {
      beaconHz: appConfigSatellite.beacon.beaconHz ?? null,
      beaconMode: appConfigSatellite.beacon.beaconMode,
    };

    // アクティブ衛星の衛星モード
    this.satelliteMode = appConfigSatellite.enableSatelliteMode;

    // アクティブ衛星のSPLITモード（未定義はfalse。衛星モードと両方有効の場合は、衛星モードを優先する）
    this.splitMode = !appConfigSatellite.enableSatelliteMode && (appConfigSatellite.enableSplitMode ?? false);

    // アクティブ衛星のトラッキングモード
    this.satTrackMode = appConfigSatellite.enableSatelliteMode ? appConfigSatellite.satelliteMode : null;

    // アクティブ衛星の固定モード（未設定・不正値は衛星固定）
    const dopplerShiftModes: string[] = [
      Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
      Constant.Transceiver.DopplerShiftMode.FIXED_RX,
      Constant.Transceiver.DopplerShiftMode.FIXED_TX,
    ];
    this.dopplerShiftMode = dopplerShiftModes.includes(appConfigSatellite.dopplerShiftMode)
      ? appConfigSatellite.dopplerShiftMode
      : Constant.Transceiver.DopplerShiftMode.FIXED_SAT;

    // アクティブ衛星のTone周波数
    this.toneHz = appConfigSatellite.toneHz;
  }

  /**
   * アクティブ衛星の直近のAOS/LOS情報を返す
   */
  public async getOrbitPassAsync(date: Date): Promise<PassesCache | null> {
    if (!this.satService || !this.groundStationService) {
      return null;
    }

    // 現在の基準日時を元に、追尾開始・終了時間を加味した基準日時を取得する
    // memo: 素の基準日時を渡すと、LOS後に次のパスが取れてしまうため（余白的な追尾が出来ないため）
    //       追尾開始・終了時間を加味した基準日時を元にパスを取得する
    const appConfig = await ApiAppConfig.getAppConfig();
    const baseDate = AutoTrackingHelper.getOffsetBaseDate(appConfig, date);

    // 2か所の地上局が有効な場合は、重複するAOS/LOSを取得する
    // （有効な場合：this.overlapPassesService != null）
    if (this.overlapPassesService) {
      const passes = await this.overlapPassesService.getOverlapPassesListAsync(
        baseDate,
        new Date(date.getTime() + Constant.Time.MILLISECONDS_IN_DAY)
      );

      // 取得できた場合は、直近の（リストの先頭の）データを返す
      if (passes && passes.length > 0) {
        return passes[0];
      }

      return null;
    }

    // 地上局が１つの場合
    // 人工衛星の直近のAOS/LOSを返す
    return await this.groundStationService.getOrbitPassAsync(baseDate);
  }

  /**
   * アクティブ衛星のSatelliteServiceのインスタンスを返す
   */
  public getSatService(): SatelliteService | null {
    return this.satService;
  }

  /**
   * 現在の衛星グループのSatelliteServiceリストを返す
   */
  public getSatGroupSatServices(withActiveSat: boolean = true): SatelliteService[] {
    // アクティブ衛星も含める場合
    if (withActiveSat) {
      return this.satServices;
    }

    return this.withoutActiveSatServices;
  }

  /**
   * 現在の衛星グループのOrbitLineServiceのインスタンスを返す
   */
  public getOrbitLineService(): OrbitLineService | null {
    return this.orbitLineService;
  }

  /**
   * 現在の地上局のGroundStationServiceのインスタンスを返す
   */
  public getGroundStationService(): GroundStationService | null {
    return this.groundStationService;
  }

  /**
   * 重複可視時間クラスのインスタンスを返す
   */
  public getOverlapPassesService(): OverlapPassesService | null {
    return this.overlapPassesService;
  }

  /**
   * アクティブ衛星の周波数計算サービスのインスタンスを返す
   */
  public getFrequencyTrackService(): FrequencyTrackService | null {
    return this.frequencyTrackService;
  }

  /**
   * アクティブ衛星のIndexを返す
   */
  public getActiveSatIndex(): number {
    return this.activeSatIndex;
  }

  /**
   * アクティブ衛星の無線設定を返す
   */
  public getActiveSatTransceiverSetting(): {
    downlink: DownlinkType | null;
    uplink: UplinkType | null;
    beacon: BeaconType | null;
    satelliteMode: boolean;
    splitMode: boolean;
    satTrackMode: string | null;
    dopplerShiftMode: string;
    toneHz: number | null;
  } {
    return {
      downlink: this.downlinkFreq,
      uplink: this.uplinkFreq,
      beacon: this.beaconFreq,
      satelliteMode: this.satelliteMode,
      splitMode: this.splitMode,
      satTrackMode: this.satTrackMode,
      dopplerShiftMode: this.dopplerShiftMode,
      toneHz: this.toneHz,
    };
  }

  /**
   * 地上局1(自局)の位置を返す
   */
  public getGroundStation(): GroundStation | null {
    return this.groundStation;
  }

  /**
   * 地上局2(他局)の位置を返す
   */
  public getGroundStation2(): GroundStation | null {
    return this.groundStation2;
  }
}
