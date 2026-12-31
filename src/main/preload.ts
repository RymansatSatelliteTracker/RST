import type { ActiveSatelliteGroupModel } from "@/common/model/ActiveSatModel.js";
import type { AntennaPositionModel } from "@/common/model/AntennaPositionModel.js";
import type {
  AppConfigMainDisplay,
  AppConfigModel,
  AppConfigRotator,
  AppConfigSatellite,
  AppConfigTransceiver,
} from "@/common/model/AppConfigModel.js";
import type { AppConfigRotatorModel } from "@/common/model/AppConfigRotatorModel.js";
import type { AppConfigSatSettingModel } from "@/common/model/AppConfigSatelliteSettingModel.js";
import type { AppConfigTransceiverModel } from "@/common/model/AppConfigTransceiverModel.js";
import type { FrequencyModel } from "@/common/model/FrequencyModel.js";
import type { MessageModel } from "@/common/model/MessageModel.js";
import type { OmmItem } from "@/common/model/OmmModel.js";
import type {
  DefaultSatelliteType,
  DownlinkType,
  SatelliteIdentiferType,
  SatelliteModeType,
  UplinkType,
} from "@/common/types/satelliteSettingTypes.js";
import type { ApiResponse, LangType } from "@/common/types/types.js";
import EnvUtil from "@/common/util/EnvUtil.js";
import type { IpcRendererEvent } from "electron";
import { contextBridge, ipcRenderer } from "electron";
import fs from "fs";
import path from "path";
/**
 * ここにレンダラに公開するAPIを定義する
 */
const apiHandler = {
  /**
   * アプリケーション設定を返す
   */
  getAppConfig: function (): Promise<AppConfigModel> {
    return ipcRenderer.invoke("getAppConfig");
  },

  /**
   * アプリケーション設定を保存する
   */
  storeAppConfig: function (config: AppConfigModel): Promise<void> {
    return ipcRenderer.invoke("storeAppConfig", config);
  },

  /**
   * 衛星設定画面用のアプリケーション設定を返す
   */
  getAppConfigSatSetting: function (): Promise<AppConfigSatSettingModel> {
    return ipcRenderer.invoke("getAppConfigSatSetting");
  },

  /**
   * メイン表示する衛星グループ、衛星ID情報を返す
   */
  getAppConfigMainDisplay: function (): Promise<AppConfigMainDisplay> {
    return ipcRenderer.invoke("getAppConfigMainDisplay");
  },

  /**
   * 衛星設定画面用のアプリケーション設定を保存する
   */
  storeAppConfigSatSetting: function (
    config: AppConfigSatSettingModel,
    isTleUpdate: boolean
  ): Promise<ApiResponse<void>> {
    return ipcRenderer.invoke("storeAppConfigSatSetting", config, isTleUpdate);
  },

  /**
   * メイン表示する衛星グループとその衛星情報を返す
   */
  getActiveSatelliteGroup: function (): Promise<ActiveSatelliteGroupModel> {
    return ipcRenderer.invoke("getActiveSatelliteGroup");
  },

  /**
   * 衛星グループ、衛星ID情報を更新した場合にコールする
   */
  refreshAppConfig: function () {
    return ipcRenderer.invoke("refreshAppConfig");
  },

  /**
   * メイン表示する衛星グループ、衛星ID情報が保存された場合の変更イベント
   */
  onChangeActiveSatelliteGroup: (callback: (satGrpModel: ActiveSatelliteGroupModel) => void) => {
    ipcRenderer.on(
      "onChangeActiveSatelliteGroup",
      (event: IpcRendererEvent, satGrpModel: ActiveSatelliteGroupModel) => {
        callback(satGrpModel);
      }
    );
  },

  /**
   * ローテーター定義を返す
   */
  getRotatorConfig: function (): Promise<AppConfigRotatorModel> {
    return ipcRenderer.invoke("getRotatorConfig");
  },

  /**
   * 無線機定義を返す
   */
  getTransceiverConfig: function (): Promise<AppConfigTransceiverModel> {
    return ipcRenderer.invoke("getTransceiverConfig");
  },

  /**
   * 衛星識別情報を返す
   * 呼び出し例）const ret = await window.rstApi.getSavedSatelliteIdentifer();
   */
  getSavedSatelliteIdentifer: function (): Promise<SatelliteIdentiferType[]> {
    return ipcRenderer.invoke("getSavedSatelliteIdentifer");
  },

  /**
   * リポジトリ登録用の保存済み周波数設定情報を返す
   * 呼び出し例）const ret = await window.rstApi.getRepoFrequency();
   */
  getRepoFrequency: function (): Promise<FrequencyModel> {
    return ipcRenderer.invoke("getRepoFrequency");
  },

  /**
   * リポジトリ登録用の周波数設定情報を保存する
   * 呼び出し例）const ret = await window.rstApi.storeRepoFrequency(freqModel);
   */
  storeRepoFrequency: function (frequencyModel: FrequencyModel): Promise<ApiResponse<void>> {
    return ipcRenderer.invoke("storeRepoFrequency", frequencyModel);
  },

  /**
   * 衛星IDに一致するデフォルト衛星情報を取得を返す
   * 呼び出し例）const ret = await window.rstApi.getDefaultSatelliteBySatelliteId();
   */
  getDefaultSatelliteBySatelliteId: function (
    satelliteId: number,
    useDefaultAppConfigIfExists: boolean
  ): Promise<DefaultSatelliteType | null> {
    return ipcRenderer.invoke("getDefaultSatelliteBySatelliteId", satelliteId, useDefaultAppConfigIfExists);
  },

  /**
   * デフォルト衛星情報を追加する
   * 呼び出し例）const ret = await window.rstApi.addDefaultSatellite(satelliteName);
   */
  addDefaultSatellite: function (satelliteName: string): Promise<number> {
    return ipcRenderer.invoke("addDefaultSatellite", satelliteName);
  },

  /**
   * 衛星IDに一致するアプリケーション設定かデフォルト衛星情報を取得を返す
   * 呼び出し例）const ret = await window.rstApi.getUserRegisteredAppConfigSatellite(satelliteId);
   */
  getUserRegisteredAppConfigSatellite: function (satelliteId: number, groupdId: number): Promise<AppConfigSatellite> {
    return ipcRenderer.invoke("getUserRegisteredAppConfigSatellite", satelliteId, groupdId);
  },

  /**
   * 指定のNORAD IDの軌道要素データをOMMで返す
   * 呼び出し例）const ret = await window.rstApi.getOmmsByNoradIds(["xxx", "yyy"]);
   */
  getOmmsByNoradIds: function (noradIds: string): Promise<OmmItem[]> {
    return ipcRenderer.invoke("getOmmsByNoradIds", noradIds);
  },

  /**
   * GeoLocationを返す
   */
  getGeoLocation: function (): Promise<{ latitude: string; longitude: string } | null> {
    return ipcRenderer.invoke("getGeoLocation");
  },

  /**
   * ローテータ関係・監視を開始する
   * @param rotConfig ローテータ設定（省略時はAppConfigから取得）
   */
  startAntennaCtrl: function (rotConfig: AppConfigRotator | null = null): Promise<ApiResponse<void>> {
    return ipcRenderer.invoke("startAntennaCtrl", rotConfig);
  },

  /**
   * ローテータ関係・監視を終了する
   */
  stopAntennaCtrl: function () {
    return ipcRenderer.invoke("stopAntennaCtrl");
  },

  /**
   * ローテータ関係・指定の位置にアンテナを移動する
   */
  setAntennaPosition: function (antennaPositionModel: AntennaPositionModel) {
    return ipcRenderer.invoke("setAntennaPosition", antennaPositionModel);
  },

  /**
   * ローテータ関係・アンテナ位置の変更イベント
   */
  onChangeAntennaPosition: (callback: (res: ApiResponse<AntennaPositionModel>) => void) => {
    ipcRenderer.on("onChangeAntennaPosition", (event: IpcRendererEvent, res: ApiResponse<AntennaPositionModel>) => {
      callback(res);
    });
  },

  /**
   * ローテータ関係・ローテータのデバイスが切断された際のイベント
   */
  onRoratorDisconnect: (callback: () => void) => {
    ipcRenderer.on("onRoratorDisconnect", (_event: IpcRendererEvent) => {
      callback();
    });
  },

  /**
   * 無線機関係・監視を開始する
   * @param reqTransceiverConfig 無線機設定（省略時はAppConfigから取得）
   */
  startTransceiverCtrl: function (
    reqTransceiverConfig: AppConfigTransceiver | null = null
  ): Promise<ApiResponse<void>> {
    return ipcRenderer.invoke("startTransceiverCtrl", reqTransceiverConfig);
  },

  /**
   * 無線機関係・監視を終了する
   */
  stopTransceiverCtrl: function () {
    return ipcRenderer.invoke("stopTransceiverCtrl");
  },

  /**
   * 無線機関係・無線機との接続が準備完了かどうかを返す
   * @returns
   */
  isTransceiverReady: function (): Promise<ApiResponse<boolean>> {
    return ipcRenderer.invoke("isTransceiverReady");
  },

  /**
   * 無線機関係・AutoOn時の初期処理
   */
  transceiverInitAutoOn: function (
    txFreqHz: number,
    rxFreqHz: number,
    txMode: string,
    rxMode: string,
    toneHz: number | null
  ): Promise<ApiResponse<void>> {
    return ipcRenderer.invoke("transceiverInitAutoOn", txFreqHz, rxFreqHz, txMode, rxMode, toneHz);
  },

  /**
   * 無線機関係・AutoOff
   */
  transceiverAutoOff: function (): Promise<ApiResponse<void>> {
    return ipcRenderer.invoke("transceiverAutoOff");
  },

  /**
   * 無線機関係・周波数設定コマンドを送信する
   */
  setTransceiverFrequency: function (frequencyModel: UplinkType | DownlinkType, isForce?: boolean): Promise<void> {
    return ipcRenderer.invoke("setTransceiverFrequency", frequencyModel, isForce);
  },

  /**
   * 無線機関係・周波数の変更イベント
   */
  onChangeTransceiverFrequency: (callback: (res: ApiResponse<UplinkType | DownlinkType>) => void | Promise<void>) => {
    ipcRenderer.on(
      "onChangeTransceiverFrequency",
      (event: IpcRendererEvent, res: ApiResponse<UplinkType | DownlinkType>) => {
        void callback(res);
      }
    );
  },

  /**
   * 無線機関係・モード設定コマンドを送信する
   * @param {(UplinkType | DownlinkType)} modeModel モード設定
   */
  setTransceiverMode: function (modeModel: UplinkType | DownlinkType): Promise<void> {
    return ipcRenderer.invoke("setTransceiverMode", modeModel);
  },

  /**
   * 無線機関係・モードの変更イベント
   */
  onChangeTransceiverMode: (callback: (res: ApiResponse<UplinkType | DownlinkType>) => void) => {
    ipcRenderer.on(
      "onChangeTransceiverMode",
      (event: IpcRendererEvent, res: ApiResponse<UplinkType | DownlinkType>) => {
        callback(res);
      }
    );
  },

  /**
   * 無線機関係・サテライトモードを変更する
   * @param {SatelliteModeType} satelliteMode サテライトモード（未設定／SATELLITE／SPLIT）
   */
  setSatelliteMode: function (satelliteMode: SatelliteModeType): Promise<boolean> {
    return ipcRenderer.invoke("setSatelliteMode", satelliteMode);
  },

  /**
   * ドップラーシフト待機イベント
   */
  dopplerShiftWaitingCallback: (callback: (res: ApiResponse<boolean>) => void) => {
    ipcRenderer.on("dopplerShiftWaitingCallback", (event: IpcRendererEvent, res: ApiResponse<boolean>) => {
      callback(res);
    });
  },

  /**
   * 共通系・アクティブなシリアルポートのリストを返す
   */
  getActiveSerialPorts: function (): Promise<string[]> {
    return ipcRenderer.invoke("getActiveSerialPorts");
  },

  /**
   * シリアルポートをオープンする（試行）
   */
  openSerialPortTry: function (comName: string, baudRate: number, stopBits: 1 | 2 = 1): Promise<boolean> {
    return ipcRenderer.invoke("openSerialPortTry", comName, baudRate, stopBits);
  },
  /**
   * シリアルポートをクローズする
   */
  closeSerialPort: function (): Promise<boolean> {
    return ipcRenderer.invoke("closeSerialPort");
  },

  /**
   * 言語設定の変更イベント
   * メイン側で以下の記載を行うと"onDispLangChange"が発火し、レンダラ側のコールバックが実行される
   * mainWindow.webContents.send("onDispLangChange", "ja");
   */
  onDispLangChange: (callback: (lang: LangType) => void) => {
    ipcRenderer.on("onDispLangChange", (event: IpcRendererEvent, lang: LangType) => {
      callback(lang);
    });
  },
  /**
   * Frequency JSON Editor を開くイベント
   * メイン側で以下の記載を行うと"openFrequencyEditor"が発火し、レンダラ側のコールバックが実行される
   * mainWindow.webContents.send("openFrequencyEditor");
   */
  onOpenFrequencyEditor: (callback: () => void) => {
    ipcRenderer.on("openFrequencyEditor", (_event: IpcRendererEvent) => {
      callback();
    });
  },
  /**
   * 無線機周波数保存イベント
   * メイン側で以下の記載を行うと"onSaveTransceiverFrequency"が発火し、レンダラ側のコールバックが実行される
   * mainWindow.webContents.send("onSaveTransceiverFrequency");
   */
  onSaveTransceiverFrequency: (callback: () => void | Promise<void>) => {
    ipcRenderer.on("onSaveTransceiverFrequency", (_event: IpcRendererEvent) => {
      void callback();
    });
  },
  /**
   * URLから読み込み可能な軌道要素データが取得できるか確認する
   * 呼び出し例）const canGet = await window.rstApi.canGetValidOmm(url);
   */
  canGetValidOmm: function (url: string): Promise<boolean> {
    return ipcRenderer.invoke("canGetValidOmm", url);
  },
  /**
   * 通知メッセージイベント
   * メイン側で以下の記載を行うと"onNoticeMessage"が発火し、レンダラ側のコールバックが実行される
   * mainWindow.webContents.send("onNoticeMessage", message);
   */
  onNoticeMessage: (callback: (message: MessageModel) => void) => {
    ipcRenderer.on("onNoticeMessage", (event: IpcRendererEvent, args: [MessageModel]) => {
      callback(args[0]);
    });
  },

  /**
   * 地図タイルのルートパス
   * 使用例）const tilePath = await window.rstApi.getTilesPath();
   */
  getTilesPath: () => {
    // 開発環境かビルド環境かで地図タイルのパスを切り替える
    if (EnvUtil.isDev()) {
      // 開発環境ではpublicフォルダのtilesを参照する
      return "/tiles";
    }

    // ビルド環境ではresourcesPathのtilesを参照する（electron-builder の extraResources で配置される）
    const resourcesTilesPath = path.join(process.resourcesPath, "tiles");
    if (fs.existsSync(resourcesTilesPath)) {
      return resourcesTilesPath;
    }

    // パッケージ化せずにビルド結果を起動した場合（E2Eテストなど）は、resourcesPathにtilesがないため、
    // ビルド時に public からコピーされた dist/tiles を参照する（preload.js は dist/electron/main に出力される）
    // memo: ルーターが createWebHistory のため、画面のURLは file:/// 基準になる。相対パスでは解決できないため絶対パスで返す
    return path.join(import.meta.dirname, "..", "..", "tiles");
  },
};

// レンダラ側で呼び出すAPIの型定義
export type ApiHandler = typeof apiHandler;

// rendererプロセスに公開（アプリ関係）
contextBridge.exposeInMainWorld("rstApi", apiHandler);

// rendererプロセスに公開（electron関係）
contextBridge.exposeInMainWorld("electronApi", {
  // ファイルオープンダイアログ
  // 使用例）const filePath = await window.openFile()
  openFileDialog: () => ipcRenderer.invoke("dialog:openFile"),
});
