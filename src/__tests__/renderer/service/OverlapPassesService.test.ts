import TleDataHelper from "@/__tests__/renderer/service/TleDataHelper.js";
import OverlapPassesService from "@/renderer/service/OverlapPassesService.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GROUND2_STATION, GROUND_STATION } from "./GroundStationService.test.js";

/**
 * [正常系]
 * 2か所の地上局から観測できる人工衛星の可視時間リストが取得できる
 */
describe("[正常系]2か所の地上局から観測できる人工衛星の可視時間リストが取得できる", () => {
  // MEMO: サービス内部で現在日時(new Date())を参照し、過去日時の期間はnullを返却/探索対象外とするため、
  //       テストの起点日時に合わせてシステム日時を固定する。（Dateのみ偽装し、タイマー類は実時間のまま）
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
  });

  afterEach(() => {
    // beforeEachで設定したモック日時を元に戻す
    vi.useRealTimers();
  });

  it("2か所の地上局から同時に観測できる人工衛星の可視時間リストが取得できる", async () => {
    // MEMO: 実行時の現在日時を使うと、最初の可視パスが地球の影の中になる時間帯に日照率が0となり、
    //       テストが不安定になる。そのため日時を固定する。
    //       2026-11-04T12:00:00Z起点の24時間は、最初の可視パスが日照中(shadowFraction=1)となる。
    const nowDate = new Date("2026-11-04T12:00:00Z");
    const oneDayLaterDate = new Date(nowDate.getTime() + 24 * 60 * 60 * 1000);

    // 宮本工場(東京都江戸川区)と種子島宇宙センターで同時に観測できる可視時間リストを取得する
    // MEMO: 静的なTLE（TleDataHelper.Satellite.ISS）は、TLEのエポックから時間が経過するほど
    //       SGP4の伝播誤差が大きくなり可視パスが求まらなくなる。
    //       そのためエポックを起点日時に合わせて生成した軌道要素を使用する。
    const issOverlapPasses = new OverlapPassesService(
      TleDataHelper.createIssOrbitSatellite(nowDate),
      GROUND_STATION.latitudeDeg,
      GROUND_STATION.longitudeDeg,
      GROUND2_STATION.latitudeDeg,
      GROUND2_STATION.longitudeDeg,
      GROUND_STATION.AltitudeM,
      GROUND2_STATION.AltitudeM
    );
    const issResult = await issOverlapPasses.getOverlapPassesListAsync(nowDate, oneDayLaterDate);
    expect(issResult && issResult[0].aos).not.toBe(null);
    expect(issResult && issResult[0].maxEl).not.toBe(null);
    expect(issResult && issResult[0].los).not.toBe(null);
    expect(issResult && issResult[0].durationMs).not.toBe(null);
    // 日照状態は実行日時によって変わるため、各時点で影の割合が取得でき、その値が0〜1であることを確認する。
    const firstPass = issResult?.[0];
    for (const point of [firstPass?.aos, firstPass?.maxEl, firstPass?.los]) {
      expect(point?.shadowFraction).toBeGreaterThanOrEqual(0);
      expect(point?.shadowFraction).toBeLessThanOrEqual(1);
    }
  });

  // MEMO: TLEをもとに計算した衛星軌道は長時間が経過すると、赤道面に対して横移動してしまうため？以下ケースはテストが失敗する。
  //       最新のTLEを使用することでテストは成功するが、UTでの動的データの取得は避けるため、コメントアウトしている。
  // it("2か所の地上局から常に可視の人工衛星の可視時間リストが取得できる", async () => {
  //   const nowDate = new Date("2025-09-06T00:00:00Z");
  //   const oneDayLaterDate = new Date(nowDate.getTime() + 24 * 60 * 60 * 1000);

  //   // 宮本工場(東京都江戸川区)と種子島宇宙センターで常に可視の人工衛星の可視時間リストが取得できる
  //   const himawariOverlapPasses = new OverlapPassesService(
  //     TleDataHelper.Satellite.HIMAWARI8_20250906,
  //     GROUND_STATION.latitudeDeg,
  //     GROUND_STATION.longitudeDeg,
  //     GROUND2_STATION.latitudeDeg,
  //     GROUND2_STATION.longitudeDeg,
  //     GROUND_STATION.AltitudeM,
  //     GROUND2_STATION.AltitudeM
  //   );
  //   const himawariResult = await himawariOverlapPasses.getOverlapPassesListAsync(nowDate, oneDayLaterDate);
  //   expect(himawariResult && himawariResult[0].aos).toBe(null);
  //   expect(himawariResult && himawariResult[0].maxEl).not.toBe(null);
  //   expect(himawariResult && himawariResult[0].los).toBe(null);
  //   expect(himawariResult && himawariResult[0].durationMs).toBe(null);
  // });
});

/**
 * [正常系]
 * 2か所の地上局から観測できない人工衛星の可視時間リストが取得できない
 */
describe("2か所の地上局から観測できない人工衛星の可視時間リストが取得できない", () => {
  it("2か所の地上局から常に不可視の人工衛星の可視時間リストが取得できない", async () => {
    const nowDate = new Date();
    const oneDayLaterDate = new Date(nowDate.getTime() + 24 * 60 * 60 * 1000);

    // 宮本工場(東京都江戸川区)と種子島宇宙センターで常に不可視の人工衛星の可視時間リストが取得できない
    const goesOverlapPasses = new OverlapPassesService(
      TleDataHelper.Satellite.GOES,
      GROUND_STATION.latitudeDeg,
      GROUND_STATION.longitudeDeg,
      GROUND2_STATION.latitudeDeg,
      GROUND2_STATION.longitudeDeg,
      GROUND_STATION.AltitudeM,
      GROUND2_STATION.AltitudeM
    );
    const goesResult = await goesOverlapPasses.getOverlapPassesListAsync(nowDate, oneDayLaterDate);
    expect(goesResult).toBe(null); // GOES-17は常時不可視
  });
});
