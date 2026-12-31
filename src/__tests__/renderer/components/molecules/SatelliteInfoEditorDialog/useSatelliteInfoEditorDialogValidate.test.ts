import Constant from "@/common/Constant.js";
import I18nMsgs from "@/common/I18nMsgs.js";
import I18nUtil from "@/renderer/common/util/I18nUtil.js";
import SatelliteInfoEditorDialogForm from "@/renderer/components/molecules/SatelliteInfoEditorDialog/SatelliteInfoEditorDialogForm.js";
import { useSatelliteInfoEditorDialogValidate } from "@/renderer/components/molecules/SatelliteInfoEditorDialog/useSatelliteInfoEditorDialogValidate.js";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";

describe("useSatelliteInfoEditorDialogValidate", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("NORAD IDが5桁数字なら入力チェックOK", async () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "AO-73";
    form.noradId = "25544";
    const { validateForm } = useSatelliteInfoEditorDialogValidate(true);

    // 実行
    const result = await validateForm(form);

    // 検証
    expect(result).toBe(true);
  });

  it("NORAD IDが00000なら入力チェックNG", async () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "AO-73";
    form.noradId = "00000";
    const { validateForm, errors } = useSatelliteInfoEditorDialogValidate(true);

    // 実行
    const result = await validateForm(form);

    // 検証
    expect(result).toBe(false);
    expect(errors.value.noradId).toBe(I18nUtil.getMsg(I18nMsgs.CHK_ERR_NUM, "5"));
  });

  it("アップリンク周波数のみ入力した場合は相関チェックNG", async () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "AO-73";
    form.uplink1Hz = 145850000;
    const { validateForm, errors } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(form);

    // 検証
    expect(result).toBe(false);
    expect(errors.value.uplink).toBe(I18nUtil.getMsg(I18nMsgs.CHK_ERR_NOT_ENTERED_UPLINK));
  });

  it("サテライトモード有効時に選択された周波数が未入力ならNG", async () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "AO-73";
    form.satelliteModeType = Constant.Transceiver.SatelliteMode.SATELLITE;
    form.autoModeUplinkFreq = 1;
    form.autoModeDownlinkFreq = 1;
    const { validateForm, errors } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(form);

    // 検証
    expect(result).toBe(false);
    expect(errors.value.satelliteMode).toBe(I18nUtil.getMsg(I18nMsgs.CHK_ERR_SATELLITEMODE_REQUIRE_UPDOWN));
  });

  it("サテライトモード有効時に選択された周波数とモードが揃っていればOK", async () => {
    // 準備
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "AO-73";
    form.satelliteModeType = Constant.Transceiver.SatelliteMode.SATELLITE;
    form.autoModeUplinkFreq = 1;
    form.autoModeDownlinkFreq = 1;
    form.uplink1Hz = 145850000;
    form.uplink1Mode = "USB";
    form.downlink1Hz = 435150000;
    form.downlink1Mode = "FM";
    const { validateForm } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(form);

    // 検証
    expect(result).toBe(true);
  });

  /**
   * SPLITを選択し、上り2・下り3を自動追尾に使うフォームを作成する
   */
  function createSplitForm(uplinkHz: number | null, downlinkHz: number | null): SatelliteInfoEditorDialogForm {
    const form = new SatelliteInfoEditorDialogForm();
    form.editSatelliteName = "ISS";
    form.satelliteModeType = Constant.Transceiver.SatelliteMode.SPLIT;
    form.autoModeUplinkFreq = 2;
    form.autoModeDownlinkFreq = 3;
    form.uplink2Hz = uplinkHz;
    form.uplink2Mode = uplinkHz ? "FM" : "";
    form.downlink3Hz = downlinkHz;
    form.downlink3Mode = downlinkHz ? "FM" : "";
    return form;
  }

  it.each([
    { uplinkHz: null, downlinkHz: 145825000 },
    { uplinkHz: 145825000, downlinkHz: null },
    { uplinkHz: null, downlinkHz: null },
  ])("SPLIT選択時に選択された周波数が未入力ならNG（$uplinkHz / $downlinkHz）", async ({ uplinkHz, downlinkHz }) => {
    // 準備
    const { validateForm, errors } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(createSplitForm(uplinkHz, downlinkHz));

    // 検証
    expect(result).toBe(false);
    expect(errors.value.satelliteMode).toBe(I18nUtil.getMsg(I18nMsgs.CHK_ERR_SPLIT_REQUIRE_UPDOWN));
  });

  it.each([
    { name: "144MHz帯で同じ周波数", uplinkHz: 145825000, downlinkHz: 145825000 },
    { name: "144MHz帯の下限と上限", uplinkHz: 144000000, downlinkHz: 146000000 },
    { name: "430MHz帯", uplinkHz: 435000000, downlinkHz: 437500000 },
    { name: "1200MHz帯", uplinkHz: 1260000000, downlinkHz: 1295000000 },
  ])("SPLIT選択時に上り/下りが同一バンドならOK（$name）", async ({ uplinkHz, downlinkHz }) => {
    // 準備
    const { validateForm, errors } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(createSplitForm(uplinkHz, downlinkHz));

    // 検証
    expect(result).toBe(true);
    expect(errors.value.satelliteMode).toBeFalsy();
  });

  it.each([
    { name: "異なるバンド", uplinkHz: 145990000, downlinkHz: 437800000 },
    { name: "上りがバンド外", uplinkHz: 146000001, downlinkHz: 145825000 },
    { name: "下りがバンド外", uplinkHz: 145825000, downlinkHz: 137100000 },
    { name: "両方バンド外", uplinkHz: 137100000, downlinkHz: 137100000 },
  ])("SPLIT選択時に上り/下りが同一バンドでなければNG（$name）", async ({ uplinkHz, downlinkHz }) => {
    // 準備
    const { validateForm, errors } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(createSplitForm(uplinkHz, downlinkHz));

    // 検証
    expect(result).toBe(false);
    expect(errors.value.satelliteMode).toBe(I18nUtil.getMsg(I18nMsgs.CHK_ERR_SPLIT_REQUIRE_SAME_BAND));
  });

  it("サテライトモードがOffなら、上り/下りのバンドが異なってもOK", async () => {
    // 準備
    const form = createSplitForm(145990000, 437800000);
    form.satelliteModeType = Constant.Transceiver.SatelliteMode.UNSET;
    const { validateForm } = useSatelliteInfoEditorDialogValidate(false);

    // 実行
    const result = await validateForm(form);

    // 検証
    expect(result).toBe(true);
  });
});
