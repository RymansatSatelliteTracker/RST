import Constant from "@/common/Constant.js";
import CycleButton from "@/renderer/components/molecules/CycleButton/CycleButton.vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue";

// Vuetifyに依存しないよう、単純なボタンに差し替える
vi.mock("@/renderer/components/atoms/Button/Button.vue", async () => {
  const vue = await import("vue");
  return {
    default: vue.defineComponent({
      setup(_props, { slots, attrs }) {
        return () => vue.h("button", attrs, slots.default?.());
      },
    }),
  };
});

const { UNSET, SATELLITE, SPLIT } = Constant.Transceiver.SatelliteMode;

describe("CycleButton", () => {
  let app: App | null = null;

  afterEach(() => {
    app?.unmount();
    app = null;
  });

  /** メイン画面と同様に、親がモードを保持する構成でマウントする */
  function mount(isAccept = true) {
    const mode = ref<string>(UNSET);
    const notified: string[] = [];
    const el = document.createElement("div");
    app = createApp(
      defineComponent({
        setup: () => () =>
          h(CycleButton, {
            mode: mode.value,
            modeRange: [SATELLITE, SPLIT],
            "onUpdate:mode": (newMode: string) => {
              notified.push(newMode);
              if (isAccept) {
                mode.value = newMode;
              }
            },
          }),
      })
    );
    app.mount(el);
    const button = el.querySelector("button")!;
    return { mode, notified, button };
  }

  it("クリックするたびに、Off→SATELLITE→SPLIT→Offの順に、親へ1回ずつ通知すること", async () => {
    const { mode, notified, button } = mount();

    for (let i = 0; i < 4; i++) {
      button.click();
      await nextTick();
    }

    expect(notified).toEqual([SATELLITE, SPLIT, UNSET, SATELLITE]);
    expect(mode.value).toBe(SATELLITE);
  });

  it("親がモードを変更した場合は、表示を変更し、親へ通知し返さないこと", async () => {
    const { mode, notified, button } = mount();
    expect(button.className).toBe("btn_off");

    mode.value = SPLIT;
    await nextTick();
    expect(button.className).toBe("btn_on");
    expect(button.textContent).toBe("SPLITSATELLITE");

    mode.value = UNSET;
    await nextTick();
    expect(button.className).toBe("btn_off");
    expect(notified).toEqual([]);
  });

  it("親が変更を受け付けない場合は、表示を変えないこと", async () => {
    const { notified, button } = mount(false);

    button.click();
    await nextTick();

    expect(notified).toEqual([SATELLITE]);
    expect(button.className).toBe("btn_off");
  });
});
