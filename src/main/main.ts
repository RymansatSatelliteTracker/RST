// E2Eテスト用のユーザデータディレクトリ切替（他のモジュールより先に読み込むため、最初に import する）
// MEMO: 保存時の import の整理（source.organizeImports）で並べ替えられないよう、直後に空行を入れて別グループにしている。
//       この import と次の import の間の空行は削除しないこと。
import "@/main/util/E2eUserDataPath.js";

import Constant from "@/common/Constant.js";
import { MessageModel } from "@/common/model/MessageModel.js";
import EnvUtil from "@/common/util/EnvUtil.js";
import { initializeIpcEvents, releaseIpcEvents } from "@/main/initializeIpcEvent.js";
import { makeElectronMenu } from "@/main/menu.js";
import RotatorService from "@/main/service/RotatorService.js";
import SerialTrialService from "@/main/service/SerialTrialService.js";
import StartupService from "@/main/service/StartupService.js";
import TransceiverService from "@/main/service/TransceiverSerivice.js";
import AppCloseGuard from "@/main/util/AppCloseGuard.js";
import AppMainLogger from "@/main/util/AppMainLogger.js";
import AppWindowUtil from "@/main/util/AppWindowUtil.js";
import AppZoomUtil from "@/main/util/AppZoomUtil.js";
import CleanupUtil from "@/main/util/CleanupUtil.js";
import E2eWindowUtil from "@/main/util/E2eWindowUtil.js";
import { BrowserWindow, Menu, app } from "electron";
import * as path from "path";

// Logger初期化
AppMainLogger.init();

// メインウィンドウ
let mainWindow: BrowserWindow;
// アプリの終了が要求されたか（ウィンドウを閉じる操作との区別用）
let isQuitRequested = false;

void (async () => {
  // 既に起動中のインスタンスがある場合は終了する
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    AppMainLogger.info("Another instance is already running.");
    app.quit();
    return;
  }

  // active化を待つ
  await app.whenReady();

  // IPCイベントハンドラの登録（メインプロセス側のAPIのハンドラを登録）
  initializeIpcEvents();

  // アプリ関係の初期化処理
  const serive = new StartupService();
  let errorMessage: string | undefined;

  // 起動高速化のため、初期化は非同期で継続し、レンダラの起動を先行させる
  // memo: initApp()内のawait前処理（AppConfig初期化など）は同期で実行される
  const startupPromise = serive.initApp().catch((e: unknown) => {
    AppMainLogger.error("StartupService init error", e instanceof Error ? (e.stack ?? e.message) : String(e));
    errorMessage = e instanceof Error ? e.message : String(e);
  });

  // ウィンドウ生成
  mainWindow = createWindow();
  // for mac
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });

  // コンテキストメニューの設定
  mainWindow.webContents.on("context-menu", (e, params) => {
    const menuTemplate = buildMenuTemplate(params);
    const contextMenu = Menu.buildFromTemplate(menuTemplate);
    contextMenu.popup();
  });

  // 起動時の重い初期化が完了するまで待機する
  await startupPromise;

  // メニュー設定
  // memo: makeElectronMenu()内でapp_configを参照しているため、
  //       serive.initApp()完了後に実行する必要がある
  const appMenu = makeElectronMenu();
  Menu.setApplicationMenu(appMenu);

  // アプリ初期化時に例外が発生した場合は、mainWindowが読み込み終わってからエラーメッセージを表示する
  if (errorMessage) {
    const errorText = errorMessage;

    // mainWindowがまだ読み込み中の場合は、読み込み完了後にエラーメッセージを表示する
    if (mainWindow.webContents.isLoadingMainFrame()) {
      mainWindow.webContents.once("did-finish-load", () => {
        fireIpcEvent("onNoticeMessage", new MessageModel(Constant.GlobalEvent.NOTICE_ERR, errorText));
      });
      return;
    }

    // mainWindowが読み込み終わっている場合は、即座にエラーメッセージを表示する
    fireIpcEvent("onNoticeMessage", new MessageModel(Constant.GlobalEvent.NOTICE_ERR, errorText));
  }
})();

// アプリの終了が要求された場合（メニューの終了、Cmd + Q など）
app.on("before-quit", () => {
  isQuitRequested = true;
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on("window-all-closed", () => {
  // IPCイベントハンドラの開放
  releaseIpcEvents();

  if (process.platform !== "darwin") {
    app.quit();
  }
});
// 多重起動は防止されているが他のインスタンス起動を検知したらメインウィンドウをフォーカスする
app.on("second-instance", () => {
  if (mainWindow) {
    AppMainLogger.info("Second instance detected, focusing main window.");
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// 捕捉されない例外
process.on("uncaughtException", (err) => {
  // ログ出力し、アプリは処理を続行
  AppMainLogger.error(err);
});
process.on("unhandledRejection", (reason) => {
  // ログ出力し、アプリは処理を続行
  AppMainLogger.error(reason);
});

if (EnvUtil.isDev()) {
  // レンダラのデバッグポート（launch.jsonで設定したポート）
  app.commandLine.appendSwitch("remote-debugging-port", "9223");
}

/**
 * ウィンドウを生成する
 */
function createWindow() {
  // 前回終了時のウィンドウ位置とサイズを取得
  const bounds = AppWindowUtil.getWindowBounds();
  // ウィンドウを表示しないか（E2Eテストのみ）
  const isHeadless = E2eWindowUtil.isHeadless();

  // Create the browser window.
  const mainWindow = new BrowserWindow({
    // 起動時のウィンドウサイズ
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    show: !isHeadless,
    // ウィンドウ左上のアイコン（Windows）
    icon: path.join(app.getAppPath(), "public", "assets", "rst.ico"),
    webPreferences: {
      // レンダラープロセスでNode.jsの機能を利用させない
      nodeIntegration: false,
      // メインプロセスとレンダラープロセスのJavaScriptコンテキストを分離
      contextIsolation: true,
      // 一旦、サンドボックスは無効にしておく（preloadでapiHandler.tsをインポートしたいので）
      sandbox: false,
      // 非表示で起動する場合に、タイマーや描画が抑制されないようにする（通常は既定値のtrue）
      backgroundThrottling: !isHeadless,
      // 非表示で起動する場合は、オフスクリーンで描画する（通常は既定値のfalse）
      // MEMO: show: false だけでは、Playwrightのクリックなどの操作が1回あたり1秒以上かかるため
      offscreen: isHeadless,
      preload: path.join(import.meta.dirname, "./preload.js"),
    },
  });

  // 画面のズーム（Ctrl + / Ctrl - / Ctrl 0）のキー操作
  // MEMO: メニュー設定前（起動時の初期化中）もズームの制限・保存が効くよう、ウィンドウ生成時に登録する
  mainWindow.webContents.on("before-input-event", (event, input) => {
    AppZoomUtil.handleKeyInput(event, input, mainWindow.webContents);
  });

  // 保存されている画面の倍率を反映する（開発時のReload後も維持するため、読み込み完了の都度反映する）
  mainWindow.webContents.on("did-finish-load", () => {
    AppZoomUtil.restoreZoom(mainWindow.webContents);
  });

  // ウインドウの最大化状態を反映する
  // MEMO: maximize() は非表示のウィンドウも表示するため、非表示で起動する場合は呼ばない
  if (bounds.isMaximized && !isHeadless) {
    mainWindow.maximize();
  }

  // 開発環境の場合
  if (EnvUtil.isDev()) {
    // ウィンドウ内のコンテンツの設定（レンダラプロセスのURLを指定）
    void mainWindow.loadURL("http://localhost:5173");

    // DevTool表示
    // memo: 以下を行うと"Request Autofill.enable failed"が表示されるが、
    //       開発時のみであることと、実害なしのようなのでエラーは無視して良い
    mainWindow.webContents.openDevTools();
  } else {
    void mainWindow.loadFile(path.join(import.meta.dirname, "../../index.html"));
  }

  // アプリ終了時
  // memo: 無線機へのコマンド送信が途中で打ち切られないよう、終了処理の完了を待ってから閉じる
  const closeGuard = new AppCloseGuard(onAppClose, () => {
    // closeイベントを取り消すと、アプリの終了要求も取り消されるため、終了要求の場合は改めて終了する
    if (isQuitRequested) {
      app.quit();
    } else if (!mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });
  mainWindow.on("close", (event) => closeGuard.handleClose(event));

  return mainWindow;
}

/**
 * アプリ終了処理
 */
async function onAppClose() {
  // memo: 途中でエラーが起きた場合も、残りの処理を必ず行う（無線機の後始末が行われないまま終了しないようにするため）
  await CleanupUtil.runSteps([
    { name: "ウィンドウの位置とサイズの保存", run: () => AppWindowUtil.saveWindowBounds(mainWindow) },
    { name: "無線機周波数の保存", run: () => fireIpcEvent("onSaveTransceiverFrequency") },
    // memo: 無線機のトーン、サテライトモード、SPLITのOffも、ここで行われる
    { name: "無線機の切断", run: () => TransceiverService.getInstance().stop() },
    { name: "ローテータの切断", run: () => RotatorService.getInstance().stop() },
    { name: "テスト用シリアルポートの切断", run: () => new SerialTrialService().close() },
  ]);
}

/**
 * コンテキストメニューの内容を生成する
 * @param params
 * @returns
 */
function buildMenuTemplate(_params: Electron.ContextMenuParams): Electron.MenuItemConstructorOptions[] {
  const menuTemplate: Electron.MenuItemConstructorOptions[] = [
    {
      label: "Cut",
      role: "cut",
      click: () => {
        mainWindow.webContents.cut();
      },
    },
    {
      label: "Copy",
      role: "copy",
      click: () => {
        mainWindow.webContents.copy();
      },
    },
    {
      label: "Paste",
      role: "paste",
      click: () => {
        mainWindow.webContents.paste();
      },
    },
  ];
  return menuTemplate;
}

/**
 * IPCイベントを発火させる
 * @param channel メインプロセス内のイベント伝播用のチャネル名
 */
export function fireIpcEvent(channel: string, ...args: unknown[]): void {
  mainWindow.webContents.send(channel, args);
}

/**
 * メインウィンドウのBrowserWindowを返す
 * @returns
 */
export function getMainWindow(): BrowserWindow {
  return mainWindow;
}
