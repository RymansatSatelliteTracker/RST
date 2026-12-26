import Constant from "@/common/Constant.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import { MessageModel } from "@/common/model/MessageModel.js";
import type { LangType } from "@/common/types/types.js";
import EnvUtil from "@/common/util/EnvUtil.js";
import { fireIpcEvent, getMainWindow } from "@/main/main.js";
import AppConfigExportSerivce from "@/main/service/AppConfigExportSerivce.js";
import AppConfigImportSerivce from "@/main/service/AppConfigImportSerivce.js";
import DefaultSatelliteService from "@/main/service/DefaultSatelliteService.js";
import I18nService from "@/main/service/I18nService.js";
import AppZoomUtil from "@/main/util/AppZoomUtil.js";
import I18nUtil4Main from "@/main/util/I18nUtil4Main.js";
import type { BaseWindow, BrowserWindow, MenuItem } from "electron";
import { app, Menu, shell } from "electron";
import type { MenuItemConstructorOptions } from "electron/main";

// Mac用の定義
interface DarwinMenuItemConstructorOptions extends MenuItemConstructorOptions {
  selector?: string;
  submenu?: DarwinMenuItemConstructorOptions[] | Menu;
}

/**
 * TLE更新クリック
 */
async function onUpdateTleClick() {
  const defsat = new DefaultSatelliteService();
  const res = await defsat.reCreateDefaultSatellite();

  const message: MessageModel = res.status
    ? new MessageModel(Constant.GlobalEvent.NOTICE_INFO, I18nUtil4Main.getMsg(I18nMsgs.SYSTEM_UPDATE_TLE_SUCCESS))
    : new MessageModel(Constant.GlobalEvent.NOTICE_ERR, I18nUtil4Main.getMsg(I18nMsgs.ERR_FAIL_TO_UPDATE_TLE_URL));

  fireIpcEvent("onNoticeMessage", message);
}
/**
 * 表示言語クリック
 */
function onLangClick(lang: LangType) {
  // 指定の表示言語をアプリ設定に設定
  const service = new I18nService();
  service.changeLang(lang);

  // 現在の定義でメニューを再設定
  Menu.setApplicationMenu(makeElectronMenu());

  // Rendererプロセスに通知
  getMainWindow().webContents.send("onDispLangChange", lang);
}

/**
 * Frequency JSON Editor を開く
 */
function onOpenFrequencyEditorClick() {
  getMainWindow().webContents.send("openFrequencyEditor");
}

// Aboutパネル
app.setAboutPanelOptions({
  applicationName: "RST (Rymansat Satellite Tracker)",
  applicationVersion: `Version ${Constant.appVersion}`,
  copyright: "© Rymansat Project",
});

/**
 * 「表示」メニューを作成する
 * MEMO: 実際のキー操作はwebContentsのbefore-input-event（AppZoomUtil.handleKeyInput）で処理するため、
 *       acceleratorはメニューへの表示のみとし、登録しない（registerAcceleratorはWindows/Linuxのみ有効。
 *       Macでは登録されるが、before-input-eventのpreventDefault()で抑止されるため二重に実行されない）
 */
function makeViewMenu(): MenuItemConstructorOptions {
  return {
    label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_VIEW),
    submenu: [
      // 拡大
      {
        label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_ZOOM_IN),
        accelerator: "CmdOrCtrl+Plus",
        registerAccelerator: false,
        click: () => AppZoomUtil.zoomIn(getMainWindow().webContents),
      },
      // 縮小
      {
        label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_ZOOM_OUT),
        accelerator: "CmdOrCtrl+-",
        registerAccelerator: false,
        click: () => AppZoomUtil.zoomOut(getMainWindow().webContents),
      },
      // 実際のサイズ
      {
        label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_ZOOM_RESET),
        accelerator: "CmdOrCtrl+0",
        registerAccelerator: false,
        click: () => AppZoomUtil.resetZoom(getMainWindow().webContents),
      },
    ],
  };
}

/**
 * メニューを作成する
 */
export function makeElectronMenu(): Electron.Menu {
  // テンプレート定義
  const template: Array<MenuItemConstructorOptions | DarwinMenuItemConstructorOptions | MenuItem> = [];

  // Mac
  if (EnvUtil.isMac()) {
    // About
    template.push({
      label: app.name,
      submenu: [
        // RSTについて
        { role: "about", label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_ABOUT_RSP) },
        // 終了
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_QUIT),
          click() {
            app.quit();
          },
        },
      ],
    });

    // ファイル
    template.push({
      label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_FILE),
      submenu: [
        // 設定インポート
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_IMPORT_CONFIG),
          enabled: false, // MEMO: 一時的に無効化
          click: () => new AppConfigImportSerivce().importAppConfig(),
        },
        // 設定エクスポート
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_EXPORT_CONFIG),
          enabled: false, // MEMO: 一時的に無効化
          click: () => new AppConfigExportSerivce().exportAppConfig(),
        },

        { type: "separator" },
        // TLE更新
        { label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_UPDATE_TLE), click: () => void onUpdateTleClick() },
      ],
    });

    // 編集
    template.push({
      label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_EDIT),
      submenu: [
        { label: "Undo", accelerator: "CmdOrCtrl+Z", selector: "undo:" },
        { label: "Redo", accelerator: "Shift+CmdOrCtrl+Z", selector: "redo:" },
        { type: "separator" },
        { label: "Cut", accelerator: "CmdOrCtrl+X", selector: "cut:" },
        { label: "Copy", accelerator: "CmdOrCtrl+C", selector: "copy:" },
        { label: "Paste", accelerator: "CmdOrCtrl+V", selector: "paste:" },
        { label: "Select All", accelerator: "CmdOrCtrl+A", selector: "selectAll:" },
      ],
    });
  }
  // Mac以外
  else {
    template.push({
      // ファイル
      label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_FILE),
      submenu: [
        // 設定インポート
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_IMPORT_CONFIG),
          enabled: false, // MEMO: 一時的に無効化
          click: () => new AppConfigImportSerivce().importAppConfig(),
        },
        // 設定エクスポート
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_EXPORT_CONFIG),
          enabled: false, // MEMO: 一時的に無効化
          click: () => new AppConfigExportSerivce().exportAppConfig(),
        },

        { type: "separator" },
        // TLE更新
        { label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_UPDATE_TLE), click: () => void onUpdateTleClick() },
        // 終了
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_QUIT),
          click() {
            app.quit();
          },
        },
      ],
    });
  }

  // 表示
  template.push(makeViewMenu());

  template.push({
    // 設定
    label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_SETTING),
    submenu: [
      {
        // 表示言語
        label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_LANG),
        submenu: [
          { label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_LANG_JA), click: () => onLangClick("ja") },
          { label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_LANG_EN), click: () => onLangClick("en") },
        ],
      },
    ],
  });

  // Macの場合、ヘルプはヘルプ専用のメニュー
  if (EnvUtil.isMac()) {
    template.push({
      // ヘルプ
      label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_HELP),
      submenu: [
        // ヘルプ
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_HELP),
          click: () => {
            // ヘルプはブラウザで開く
            void shell.openExternal(Constant.Manual.HELP_URL);
          },
        },
      ],
    });
  }
  // Mac以外
  else {
    template.push({
      // ヘルプ
      label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_HELP),
      submenu: [
        // ヘルプ
        {
          label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_HELP),
          click: () => {
            // ヘルプはブラウザで開く
            void shell.openExternal(Constant.Manual.HELP_URL);
          },
        },
        // バージョン
        { role: "about", label: I18nUtil4Main.getMsg(I18nMsgs.GCOM_MENU_VERSION) },
      ],
    });
  }

  // 開発環境の場合は、「Develop」メニューを表示
  if (EnvUtil.isDev()) {
    template.push({
      label: "Develop",
      submenu: [
        {
          label: "Reload",
          accelerator: "CmdOrCtrl+R",
          click(_: MenuItem, window: BaseWindow | undefined) {
            if (window && "reload" in window) {
              (window as BrowserWindow).reload();
            }
          },
        },
        { role: "toggleDevTools", label: "DevTools" },
        {
          label: "Frequency JSON Editor",
          click: () => onOpenFrequencyEditorClick(),
        },
      ],
    });
  }

  return Menu.buildFromTemplate(template);
}
