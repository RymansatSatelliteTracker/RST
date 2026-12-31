import Constant from "@/common/Constant.js";
import type { AppConfigSatellite } from "@/common/model/AppConfigModel.js";
import type { DefaultSatelliteType, SatelliteModeType } from "@/common/types/satelliteSettingTypes.js";
import type SatelliteInfoEditorDialogForm from "@/renderer/components/molecules/SatelliteInfoEditorDialog/SatelliteInfoEditorDialogForm.js";
/**
 * 衛星情報編集画面関係のフック
 */
export default function useSatelliteInfoEditorDialog() {
  /**
   * satelliteModeを画面表示用に正規化する
   * REVERSE以外はNORMAL扱いとする
   * @param mode satelliteMode
   * @returns 正規化したsatelliteMode
   */
  function normalizeSatelliteModeForUi(mode: string | null | undefined): string {
    return mode === Constant.Transceiver.TrackingMode.REVERSE
      ? Constant.Transceiver.TrackingMode.REVERSE
      : Constant.Transceiver.TrackingMode.NORMAL;
  }

  /**
   * 保存項目の有効フラグを、画面のサテライトモード（Off／SATELLITE／SPLIT）に変換する
   * 両方trueの場合はSATELLITE、未定義はfalseとして扱う
   * @param srcObj 保存項目
   * @returns 画面のサテライトモード
   */
  function toSatelliteModeType(srcObj: AppConfigSatellite | DefaultSatelliteType): SatelliteModeType {
    if (srcObj.enableSatelliteMode) {
      return Constant.Transceiver.SatelliteMode.SATELLITE;
    }
    return srcObj.enableSplitMode ? Constant.Transceiver.SatelliteMode.SPLIT : Constant.Transceiver.SatelliteMode.UNSET;
  }

  /**
   * 画面のサテライトモード（Off／SATELLITE／SPLIT）を、保存項目の有効フラグに設定する
   * @param target 保存項目
   * @param mode 画面のサテライトモード
   */
  function applySatelliteModeType(target: AppConfigSatellite | DefaultSatelliteType, mode: SatelliteModeType) {
    target.enableSatelliteMode = mode === Constant.Transceiver.SatelliteMode.SATELLITE;
    target.enableSplitMode = mode === Constant.Transceiver.SatelliteMode.SPLIT;
  }

  /**
   * dopplerShiftModeを画面表示用に正規化する
   * 衛星固定/受信固定/送信固定以外（未設定を含む）は衛星固定扱いとする
   * @param mode dopplerShiftMode
   * @returns 正規化したdopplerShiftMode
   */
  function normalizeDopplerShiftModeForUi(mode: string | null | undefined): string {
    const modes: string[] = [
      Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
      Constant.Transceiver.DopplerShiftMode.FIXED_RX,
      Constant.Transceiver.DopplerShiftMode.FIXED_TX,
    ];
    return mode && modes.includes(mode) ? mode : Constant.Transceiver.DopplerShiftMode.FIXED_SAT;
  }

  /**
   * 画面フォームの構造に変換する(共通部分)
   * @param targetForm
   * @param srcObj
   */
  function transformToForm(
    targetForm: SatelliteInfoEditorDialogForm,
    srcObj: AppConfigSatellite | DefaultSatelliteType
  ) {
    // 共通
    targetForm.satelliteId = srcObj.satelliteId;
    // 参照用はここでは設定しない
    targetForm.noradId = srcObj.noradId;
    targetForm.uplink1Hz = srcObj.uplink1.uplinkHz;
    targetForm.uplink1Mode = srcObj.uplink1.uplinkMode;
    targetForm.uplink2Hz = srcObj.uplink2.uplinkHz;
    targetForm.uplink2Mode = srcObj.uplink2.uplinkMode;
    targetForm.uplink3Hz = srcObj.uplink3.uplinkHz;
    targetForm.uplink3Mode = srcObj.uplink3.uplinkMode;
    targetForm.downlink1Hz = srcObj.downlink1.downlinkHz;
    targetForm.downlink1Mode = srcObj.downlink1.downlinkMode;
    targetForm.downlink2Hz = srcObj.downlink2.downlinkHz;
    targetForm.downlink2Mode = srcObj.downlink2.downlinkMode;
    targetForm.downlink3Hz = srcObj.downlink3.downlinkHz;
    targetForm.downlink3Mode = srcObj.downlink3.downlinkMode;
    targetForm.beaconHz = srcObj.beacon.beaconHz;
    targetForm.beaconMode = srcObj.beacon.beaconMode;
    targetForm.toneHz = srcObj.toneHz;
    targetForm.satelliteModeType = toSatelliteModeType(srcObj);
    targetForm.satelliteMode = normalizeSatelliteModeForUi(srcObj.satelliteMode);
    targetForm.dopplerShiftMode = normalizeDopplerShiftModeForUi(srcObj.dopplerShiftMode);
    targetForm.outline = srcObj.outline;
  }
  /**
   * 画面フォームの構造に変換する(アプリケーション設定用)
   * @param targetForm
   * @param srcObj
   */
  function transformAppConfigToForm(targetForm: SatelliteInfoEditorDialogForm, srcObj: AppConfigSatellite) {
    transformToForm(targetForm, srcObj);
    targetForm.editSatelliteName = srcObj.userRegisteredSatelliteName;
    targetForm.autoModeUplinkFreq = srcObj.autoModeUplinkFreq ?? 1;
    targetForm.autoModeDownlinkFreq = srcObj.autoModeDownlinkFreq ?? 1;
  }
  /**
   * 画面フォームの構造に変換する(デフォルト衛星定義用)
   * @param targetForm
   * @param srcObj
   */
  function transformDefSatToForm(targetForm: SatelliteInfoEditorDialogForm, srcObj: DefaultSatelliteType) {
    transformToForm(targetForm, srcObj);
    targetForm.editSatelliteName = srcObj.satelliteName;
    targetForm.autoModeUplinkFreq = 1;
    targetForm.autoModeDownlinkFreq = 1;
  }
  /**
   * アプリケーション設定の構造に変換する
   * @param targetAppConfig
   * @param srcForm
   */
  function transformFormToAppConfig(targetAppConfig: AppConfigSatellite, srcForm: SatelliteInfoEditorDialogForm) {
    targetAppConfig.satelliteId = srcForm.satelliteId;
    targetAppConfig.userRegisteredSatelliteName = srcForm.editSatelliteName;
    targetAppConfig.noradId = srcForm.noradId;
    targetAppConfig.autoModeUplinkFreq = srcForm.autoModeUplinkFreq;
    targetAppConfig.uplink1.uplinkHz = srcForm.uplink1Hz ? srcForm.uplink1Hz : null;
    targetAppConfig.uplink1.uplinkMode = srcForm.uplink1Mode;
    targetAppConfig.uplink2.uplinkHz = srcForm.uplink2Hz ? srcForm.uplink2Hz : null;
    targetAppConfig.uplink2.uplinkMode = srcForm.uplink2Mode;
    targetAppConfig.uplink3.uplinkHz = srcForm.uplink3Hz ? srcForm.uplink3Hz : null;
    targetAppConfig.uplink3.uplinkMode = srcForm.uplink3Mode;
    targetAppConfig.autoModeDownlinkFreq = srcForm.autoModeDownlinkFreq;
    targetAppConfig.downlink1.downlinkHz = srcForm.downlink1Hz ? srcForm.downlink1Hz : null;
    targetAppConfig.downlink1.downlinkMode = srcForm.downlink1Mode;
    targetAppConfig.downlink2.downlinkHz = srcForm.downlink2Hz ? srcForm.downlink2Hz : null;
    targetAppConfig.downlink2.downlinkMode = srcForm.downlink2Mode;
    targetAppConfig.downlink3.downlinkHz = srcForm.downlink3Hz ? srcForm.downlink3Hz : null;
    targetAppConfig.downlink3.downlinkMode = srcForm.downlink3Mode;
    targetAppConfig.downlink3.downlinkHz = srcForm.downlink3Hz ? srcForm.downlink3Hz : null;
    targetAppConfig.downlink3.downlinkMode = srcForm.downlink3Mode;
    targetAppConfig.beacon.beaconHz = srcForm.beaconHz ? srcForm.beaconHz : null;
    targetAppConfig.beacon.beaconMode = srcForm.beaconMode;
    applySatelliteModeType(targetAppConfig, srcForm.satelliteModeType);
    targetAppConfig.satelliteMode = srcForm.satelliteMode;
    targetAppConfig.dopplerShiftMode = srcForm.dopplerShiftMode;
    targetAppConfig.toneHz = srcForm.toneHz ? srcForm.toneHz : null;
    targetAppConfig.outline = srcForm.outline;
  }

  /**
   * リポジトリ登録用の周波数設定用の構造に変換する
   * satelliteIdはfrequency.jsonに保存しないため設定しない
   * @param targetDefSat
   * @param srcForm
   */
  function transformFormToRepoFrequencySatellite(
    targetDefSat: DefaultSatelliteType,
    srcForm: SatelliteInfoEditorDialogForm
  ) {
    targetDefSat.satelliteName = srcForm.editSatelliteName;
    targetDefSat.noradId = srcForm.noradId;
    targetDefSat.uplink1.uplinkHz = srcForm.uplink1Hz ? srcForm.uplink1Hz : null;
    targetDefSat.uplink1.uplinkMode = srcForm.uplink1Mode;
    targetDefSat.uplink2.uplinkHz = srcForm.uplink2Hz ? srcForm.uplink2Hz : null;
    targetDefSat.uplink2.uplinkMode = srcForm.uplink2Mode;
    targetDefSat.uplink3.uplinkHz = srcForm.uplink3Hz ? srcForm.uplink3Hz : null;
    targetDefSat.uplink3.uplinkMode = srcForm.uplink3Mode;
    targetDefSat.downlink1.downlinkHz = srcForm.downlink1Hz ? srcForm.downlink1Hz : null;
    targetDefSat.downlink1.downlinkMode = srcForm.downlink1Mode;
    targetDefSat.downlink2.downlinkHz = srcForm.downlink2Hz ? srcForm.downlink2Hz : null;
    targetDefSat.downlink2.downlinkMode = srcForm.downlink2Mode;
    targetDefSat.downlink3.downlinkHz = srcForm.downlink3Hz ? srcForm.downlink3Hz : null;
    targetDefSat.downlink3.downlinkMode = srcForm.downlink3Mode;
    targetDefSat.beacon.beaconHz = srcForm.beaconHz ? srcForm.beaconHz : null;
    targetDefSat.beacon.beaconMode = srcForm.beaconMode;
    applySatelliteModeType(targetDefSat, srcForm.satelliteModeType);
    targetDefSat.satelliteMode = srcForm.satelliteMode;
    targetDefSat.dopplerShiftMode = srcForm.dopplerShiftMode;
    targetDefSat.toneHz = srcForm.toneHz ? srcForm.toneHz : null;
    targetDefSat.outline = srcForm.outline;
  }

  return {
    normalizeDopplerShiftModeForUi,
    transformAppConfigToForm,
    transformDefSatToForm,
    transformFormToAppConfig,
    transformFormToRepoFrequencySatellite,
  };
}
