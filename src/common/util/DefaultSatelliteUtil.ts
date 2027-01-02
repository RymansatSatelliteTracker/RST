import Constant from "@/common/Constant.js";
import type { DefaultSatelliteType } from "@/common/types/satelliteSettingTypes.js";

/**
 * デフォルト衛星情報を作成する関数
 * @param satelliteId 衛星ID
 * @param satelliteName 衛星名
 * @param noradId NORAD ID
 * @returns DefaultSatelliteType
 */
export function createDefaultSatellite(
  satelliteId: number,
  satelliteName: string,
  noradId: string
): DefaultSatelliteType {
  return {
    satelliteId,
    satelliteName,
    noradId,
    uplink1: { uplinkHz: null, uplinkMode: "" },
    uplink2: { uplinkHz: null, uplinkMode: "" },
    uplink3: { uplinkHz: null, uplinkMode: "" },
    downlink1: { downlinkHz: null, downlinkMode: "" },
    downlink2: { downlinkHz: null, downlinkMode: "" },
    downlink3: { downlinkHz: null, downlinkMode: "" },
    beacon: { beaconHz: null, beaconMode: "" },
    enableSatelliteMode: false,
    enableSplitMode: false,
    satelliteMode: Constant.Transceiver.TrackingMode.NORMAL,
    dopplerShiftMode: Constant.Transceiver.DopplerShiftMode.FIXED_SAT,
    toneHz: null,
    outline: "",
  };
}

/**
 * データを使ってデフォルト衛星情報を初期化する関数
 * @param defaultSatellites デフォルト衛星情報の配列
 * @returns
 */
export function initializeDefaultSatellites(defaultSatellites: DefaultSatelliteType[]) {
  return defaultSatellites.map((sat: DefaultSatelliteType) => {
    return normalizeData(sat, createDefaultSatellite(-1, "", ""));
  });
}

/**
 * 再帰的にキーが存在する場合に値を設定する関数
 * @param source 入力データ
 * @param template テンプレートオブジェクト
 * @returns テンプレートに基づいて正規化されたオブジェクト
 */
export function normalizeData<T>(source: unknown, template: T): T {
  if (typeof template !== "object" || template === null) {
    // テンプレートがオブジェクトでない場合はそのまま返す
    return (source ?? template) as T;
  }

  const templateRecord = template as Record<string, unknown>;
  const sourceRecord = (source ?? {}) as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key in templateRecord) {
    if (Object.prototype.hasOwnProperty.call(templateRecord, key)) {
      result[key] = normalizeData(sourceRecord[key], templateRecord[key]);
    }
  }
  return result as T;
}
