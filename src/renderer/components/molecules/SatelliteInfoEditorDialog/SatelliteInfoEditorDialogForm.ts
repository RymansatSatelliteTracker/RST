import Constant from "@/common/Constant.js";
import type { autoModeFreqType, SatelliteModeType } from "@/common/types/satelliteSettingTypes.js";

/**
 * 衛星情報編集フォーム
 */
export default class SatelliteInfoEditorDialogForm {
  public satelliteId: number = -1;
  // 表示用衛星名
  public refSatelliteName: string = "";
  // 編集用衛星名
  public editSatelliteName: string = "";
  public noradId: string = "";
  public autoModeUplinkFreq: autoModeFreqType = 1;
  public uplink1Hz: number | null = null;
  public uplink1Mode: string = "";
  public uplink2Hz: number | null = null;
  public uplink2Mode: string = "";
  public uplink3Hz: number | null = null;
  public uplink3Mode: string = "";
  public autoModeDownlinkFreq: autoModeFreqType = 1;
  public downlink1Hz: number | null = null;
  public downlink1Mode: string = "";
  public downlink2Hz: number | null = null;
  public downlink2Mode: string = "";
  public downlink3Hz: number | null = null;
  public downlink3Mode: string = "";
  public toneHz: number | null = null;
  public beaconHz: number | null = null;
  public beaconMode: string = "";
  // サテライトモード（Off／SATELLITE／SPLIT）
  public satelliteModeType: SatelliteModeType = Constant.Transceiver.SatelliteMode.UNSET;
  // サテライトモードのトラッキングモード（Normal／Reverse）
  public satelliteMode: string = Constant.Transceiver.TrackingMode.NORMAL;
  public dopplerShiftMode: string = Constant.Transceiver.DopplerShiftMode.FIXED_SAT;
  public outline: string = "";
}
