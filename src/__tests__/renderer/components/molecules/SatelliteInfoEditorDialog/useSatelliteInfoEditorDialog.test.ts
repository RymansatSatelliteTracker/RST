import Constant from "@/common/Constant.js";
import { AppConfigSatellite } from "@/common/model/AppConfigModel.js";
import { createDefaultSatellite } from "@/common/util/DefaultSatelliteUtil.js";
import SatelliteInfoEditorDialogForm from "@/renderer/components/molecules/SatelliteInfoEditorDialog/SatelliteInfoEditorDialogForm.js";
import useSatelliteInfoEditorDialog from "@/renderer/components/molecules/SatelliteInfoEditorDialog/useSatelliteInfoEditorDialog.js";
import { describe, expect, it } from "vitest";

describe("useSatelliteInfoEditorDialog", () => {
  it("デフォルト衛星定義からフォームへ変換できる", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    const defaultSatellite = createDefaultSatellite(123, "AO-73", "39444");
    const { transformDefSatToForm } = useSatelliteInfoEditorDialog();

    // 実行
    transformDefSatToForm(form, defaultSatellite);

    // 検証
    expect(form.satelliteId).toBe(123);
    expect(form.editSatelliteName).toBe("AO-73");
    expect(form.noradId).toBe("39444");
  });

  it('デフォルト衛星定義のsatelliteModeが"1"ならフォームではNORMALになる', () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    const defaultSatellite = createDefaultSatellite(123, "AO-73", "39444");
    defaultSatellite.satelliteMode = "1";
    const { transformDefSatToForm } = useSatelliteInfoEditorDialog();

    // 実行
    transformDefSatToForm(form, defaultSatellite);

    // 検証
    expect(form.satelliteMode).toBe(Constant.Transceiver.TrackingMode.NORMAL);
  });

  it("デフォルト衛星定義のsatelliteModeがREVERSEならフォームではREVERSEのままになる", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    const defaultSatellite = createDefaultSatellite(123, "AO-73", "39444");
    defaultSatellite.satelliteMode = Constant.Transceiver.TrackingMode.REVERSE;
    const { transformDefSatToForm } = useSatelliteInfoEditorDialog();

    // 実行
    transformDefSatToForm(form, defaultSatellite);

    // 検証
    expect(form.satelliteMode).toBe(Constant.Transceiver.TrackingMode.REVERSE);
  });

  it("デフォルト衛星定義のsatelliteModeが想定外値ならフォームではNORMALになる", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    const defaultSatellite = createDefaultSatellite(123, "AO-73", "39444");
    defaultSatellite.satelliteMode = "UNKNOWN";
    const { transformDefSatToForm } = useSatelliteInfoEditorDialog();

    // 実行
    transformDefSatToForm(form, defaultSatellite);

    // 検証
    expect(form.satelliteMode).toBe(Constant.Transceiver.TrackingMode.NORMAL);
  });

  it("フォームからアプリケーション設定へ変換できる", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.satelliteId = 456;
    form.editSatelliteName = "XW-2A";
    form.noradId = "40903";
    const target = new AppConfigSatellite();
    const { transformFormToAppConfig } = useSatelliteInfoEditorDialog();

    // 実行
    transformFormToAppConfig(target, form);

    // 検証
    expect(target.satelliteId).toBe(456);
    expect(target.userRegisteredSatelliteName).toBe("XW-2A");
    expect(target.noradId).toBe("40903");
  });

  it("フォームのsatelliteModeがNORMALならアプリケーション設定へNORMALで保存される", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.satelliteMode = Constant.Transceiver.TrackingMode.NORMAL;
    const target = new AppConfigSatellite();
    const { transformFormToAppConfig } = useSatelliteInfoEditorDialog();

    // 実行
    transformFormToAppConfig(target, form);

    // 検証
    expect(target.satelliteMode).toBe(Constant.Transceiver.TrackingMode.NORMAL);
  });

  it("デフォルト衛星定義のdopplerShiftModeがフォームへ反映される", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    const defaultSatellite = createDefaultSatellite(123, "AO-73", "39444");
    defaultSatellite.dopplerShiftMode = Constant.Transceiver.DopplerShiftMode.FIXED_RX;
    const { transformDefSatToForm } = useSatelliteInfoEditorDialog();

    // 実行
    transformDefSatToForm(form, defaultSatellite);

    // 検証
    expect(form.dopplerShiftMode).toBe(Constant.Transceiver.DopplerShiftMode.FIXED_RX);
  });

  it("dopplerShiftModeが未設定・想定外値ならフォームでは衛星固定になる", () => {
    // 準備
    const { transformDefSatToForm } = useSatelliteInfoEditorDialog();

    for (const value of [undefined, "", "UNKNOWN"]) {
      const form = new SatelliteInfoEditorDialogForm();
      form.dopplerShiftMode = Constant.Transceiver.DopplerShiftMode.FIXED_TX;
      const defaultSatellite = createDefaultSatellite(123, "AO-73", "39444");
      defaultSatellite.dopplerShiftMode = value as unknown as string;

      // 実行
      transformDefSatToForm(form, defaultSatellite);

      // 検証
      expect(form.dopplerShiftMode).toBe(Constant.Transceiver.DopplerShiftMode.FIXED_SAT);
    }
  });

  it("フォームのdopplerShiftModeがアプリケーション設定とrepo frequency用データへ保存される", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.dopplerShiftMode = Constant.Transceiver.DopplerShiftMode.FIXED_TX;
    const appConfigSat = new AppConfigSatellite();
    const defSat = createDefaultSatellite(123, "AO-73", "39444");
    const { transformFormToAppConfig, transformFormToRepoFrequencySatellite } = useSatelliteInfoEditorDialog();

    // 実行
    transformFormToAppConfig(appConfigSat, form);
    transformFormToRepoFrequencySatellite(defSat, form);

    // 検証
    expect(appConfigSat.dopplerShiftMode).toBe(Constant.Transceiver.DopplerShiftMode.FIXED_TX);
    expect(defSat.dopplerShiftMode).toBe(Constant.Transceiver.DopplerShiftMode.FIXED_TX);
  });

  it("repo frequency用変換でsatelliteIdを変更しない", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "FO-29";
    form.noradId = "24278";
    const target = createDefaultSatellite(99, "OLD", "00001");
    const { transformFormToRepoFrequencySatellite } = useSatelliteInfoEditorDialog();

    // 実行
    transformFormToRepoFrequencySatellite(target, form);

    // 検証
    expect(target.satelliteId).toBe(99);
    expect(target.satelliteName).toBe("FO-29");
    expect(target.noradId).toBe("24278");
  });

  it("フォームのsatelliteModeがREVERSEならrepo frequency用データへREVERSEで保存される", () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.satelliteMode = Constant.Transceiver.TrackingMode.REVERSE;
    const target = createDefaultSatellite(99, "OLD", "00001");
    const { transformFormToRepoFrequencySatellite } = useSatelliteInfoEditorDialog();

    // 実行
    transformFormToRepoFrequencySatellite(target, form);

    // 検証
    expect(target.satelliteMode).toBe(Constant.Transceiver.TrackingMode.REVERSE);
  });

  const { UNSET, SATELLITE, SPLIT } = Constant.Transceiver.SatelliteMode;

  it.each([
    { enableSatelliteMode: false, enableSplitMode: false, expected: UNSET },
    { enableSatelliteMode: true, enableSplitMode: false, expected: SATELLITE },
    { enableSatelliteMode: false, enableSplitMode: true, expected: SPLIT },
    // 設定ファイルの手動編集などで両方trueの場合は、SATELLITEとして扱う
    { enableSatelliteMode: true, enableSplitMode: true, expected: SATELLITE },
    // SPLIT対応前に保存された設定
    { enableSatelliteMode: false, enableSplitMode: undefined, expected: UNSET },
    { enableSatelliteMode: true, enableSplitMode: undefined, expected: SATELLITE },
  ])(
    "保存項目（SATELLITE：$enableSatelliteMode、SPLIT：$enableSplitMode）はフォームで「$expected」になる",
    ({ enableSatelliteMode, enableSplitMode, expected }) => {
      // 準備
      const appConfigSat = new AppConfigSatellite();
      const defSat = createDefaultSatellite(123, "ISS", "25544");
      for (const sat of [appConfigSat, defSat]) {
        sat.enableSatelliteMode = enableSatelliteMode;
        sat.enableSplitMode = enableSplitMode as boolean;
      }
      const appConfigForm = new SatelliteInfoEditorDialogForm();
      const defSatForm = new SatelliteInfoEditorDialogForm();
      const { transformAppConfigToForm, transformDefSatToForm } = useSatelliteInfoEditorDialog();

      // 実行
      transformAppConfigToForm(appConfigForm, appConfigSat);
      transformDefSatToForm(defSatForm, defSat);

      // 検証
      expect(appConfigForm.satelliteModeType).toBe(expected);
      expect(defSatForm.satelliteModeType).toBe(expected);
    }
  );

  it.each([
    { mode: UNSET, enableSatelliteMode: false, enableSplitMode: false },
    { mode: SATELLITE, enableSatelliteMode: true, enableSplitMode: false },
    { mode: SPLIT, enableSatelliteMode: false, enableSplitMode: true },
  ])(
    "フォームの「$mode」は、SATELLITE：$enableSatelliteMode、SPLIT：$enableSplitModeで保存される",
    ({ mode, enableSatelliteMode, enableSplitMode }) => {
      // 準備
      const form = new SatelliteInfoEditorDialogForm();
      form.satelliteModeType = mode;
      const appConfigSat = new AppConfigSatellite();
      const defSat = createDefaultSatellite(123, "ISS", "25544");
      // 変更前の値が残らないことを確認するため、反対の値を設定しておく
      for (const sat of [appConfigSat, defSat]) {
        sat.enableSatelliteMode = !enableSatelliteMode;
        sat.enableSplitMode = !enableSplitMode;
      }
      const { transformFormToAppConfig, transformFormToRepoFrequencySatellite } = useSatelliteInfoEditorDialog();

      // 実行
      transformFormToAppConfig(appConfigSat, form);
      transformFormToRepoFrequencySatellite(defSat, form);

      // 検証
      for (const sat of [appConfigSat, defSat]) {
        expect(sat.enableSatelliteMode).toBe(enableSatelliteMode);
        expect(sat.enableSplitMode).toBe(enableSplitMode);
      }
    }
  );
});
