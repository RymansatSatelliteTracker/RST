import Constant from "@/common/Constant.js";
import { AppConfigTransceiverDevice } from "@/common/model/AppConfigTransceiverModel.js";
import OpeModeItemsUtil from "@/renderer/common/util/OpeModeItemsUtil.js";
import { describe, expect, it } from "vitest";

const OpeMode = Constant.Transceiver.OpeMode;

/**
 * 機種定義を生成する
 */
function device(showModeLabelInSelection?: boolean): AppConfigTransceiverDevice {
  const d = new AppConfigTransceiverDevice();
  d.modeLabels = { [OpeMode.USB_D]: "USB-D(DIG)" };
  d.showModeLabelInSelection = showModeLabelInSelection;
  return d;
}

describe("OpeModeItemsUtil.getSelectionText", () => {
  it("showModeLabelInSelectionがtrueの機種（FT-897）は、ラベルを返すこと", () => {
    expect(OpeModeItemsUtil.getSelectionText(device(true), OpeMode.USB_D)).toBe("USB-D(DIG)");
  });

  it("showModeLabelInSelectionがtrueでも、ラベルのない運用モードは、運用モード名を返すこと", () => {
    expect(OpeModeItemsUtil.getSelectionText(device(true), OpeMode.USB)).toBe(OpeMode.USB);
    expect(OpeModeItemsUtil.getSelectionText(device(true), OpeMode.UNSET)).toBe("");
  });

  it("showModeLabelInSelectionがない機種（FT-991など）は、ラベルがあっても、運用モード名を返すこと", () => {
    expect(OpeModeItemsUtil.getSelectionText(device(), OpeMode.USB_D)).toBe(OpeMode.USB_D);
    expect(OpeModeItemsUtil.getSelectionText(device(false), OpeMode.USB_D)).toBe(OpeMode.USB_D);
  });

  it("ラベルがない機種（ICOMなど）、無線機が未設定の場合は、運用モード名を返すこと", () => {
    expect(OpeModeItemsUtil.getSelectionText(new AppConfigTransceiverDevice(), OpeMode.USB_D)).toBe(OpeMode.USB_D);
    expect(OpeModeItemsUtil.getSelectionText(null, OpeMode.USB_D)).toBe(OpeMode.USB_D);
    expect(OpeModeItemsUtil.getSelectionText(undefined, OpeMode.USB_D)).toBe(OpeMode.USB_D);
  });
});
