import I18nMsgs from "@/common/I18nMsgs.js";
import { AppConfigSatellite } from "@/common/model/AppConfigModel.js";
import type { AppConfigSatSettingModel } from "@/common/model/AppConfigSatelliteSettingModel.js";
import { ApiResponse } from "@/common/types/types.js";
import DefaultSatelliteService from "@/main/service/DefaultSatelliteService.js";
import { AppConfigUtil } from "@/main/util/AppConfigUtil.js";
import { FileTransaction } from "@/main/util/FileTransaction.js";
import FileUtil from "@/main/util/FileUtil.js";

/**
 * アプリケーション設定衛星サービス
 */
export default class AppConfigSatelliteService {
  /**
   * 衛星IDでデフォルト衛星情報とアプリケーション設定を検索してデータがあるものを返す
   * @param satelliteId
   * @param groupId
   * @returns null:一致するデフォルト衛星がない
   *          デフォルト衛星情報:アプリケーション設定がない
   *          アプリケーション設定の衛星:アプリケーション設定がある
   */
  public getUserRegisteredAppConfigSatellite(satelliteId: number, groupId: number): AppConfigSatellite | null {
    const defSatService: DefaultSatelliteService = new DefaultSatelliteService();
    const defSat = defSatService.getDefaultSatelliteBySatelliteIdSync(satelliteId);

    const appConfigSatellite = new AppConfigSatellite();

    // デフォルト衛星情報がなければそこで抜ける
    if (!defSat) return null;

    AppConfigUtil.copyMatchingProperties(appConfigSatellite, defSat);
    appConfigSatellite.userRegisteredSatelliteName = defSat.satelliteName;

    // アプリケーション設定の衛星があれば設定する
    const satellite: AppConfigSatellite | null = AppConfigUtil.searchAppConfigSatellite(satelliteId, groupId);
    if (!satellite) return appConfigSatellite;

    AppConfigUtil.copyMatchingProperties(appConfigSatellite, satellite);
    // SPLIT対応前に保存された設定には項目がないため、デフォルト衛星情報の値を引き継がずfalseとする
    appConfigSatellite.enableSplitMode = satellite.enableSplitMode ?? false;

    return appConfigSatellite;
  }

  /**
   * 衛星設定を保存する
   * @param config
   * @param isTleUpdate TLE更新の場合はtrue
   */
  public async store(config: AppConfigSatSettingModel, isTleUpdate: boolean = false): Promise<ApiResponse<void>> {
    // アプリケーション設定ファイルはユーザが直接編集する可能性があるため、ロックされている場合は更新しない
    if (FileUtil.isFileLocked(AppConfigUtil.getConfigPath())) {
      return new ApiResponse(false, I18nMsgs.ERR_APPCONFIG_UPDATE_FOR_LOCKED);
    }
    if (!isTleUpdate) {
      // TLE更新がなければ単純に保存
      AppConfigUtil.storeConfigSatSetting(config);
      return new ApiResponse(true);
    }

    const transaction = new FileTransaction("appConfigSatSet");
    // default衛星更新中にエラーになると衛星設定だけが更新された状態になるため一時保存しておく
    transaction.update(config);

    // デフォルト衛星定義を一度リフレッシュして作り直す
    const res = await new DefaultSatelliteService().reCreateDefaultSatellite();
    if (!res.status) {
      transaction.rollback();
      return res;
    }
    // default衛星が更新できたらコミット
    transaction.commit();
    return new ApiResponse(true);
  }
}
