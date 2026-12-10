import { windowedDelta } from '../src/engine/sim/windowed';

/**
 * `wait_avg` and `served` are cumulative since the simulator started, so a
 * chart plotted from them climbs for hours and resets on restart. These are
 * the rules that turn two cumulative readings into one honest interval.
 */
describe('windowedDelta', () => {
  it('has no interval on the first reading after a start', () => {
    expect(windowedDelta(null, { served: 120, waitSum: 900 })).toEqual({
      servedDelta: null,
      waitInterval: null,
    });
  });

  it('reports the vehicles served and the wait they accumulated', () => {
    const prev = { served: 120, waitSum: 900 };
    const cur = { served: 130, waitSum: 990 };
    expect(windowedDelta(prev, cur)).toEqual({ servedDelta: 10, waitInterval: 9 });
  });

  it('rounds the wait to the two decimals the column stores', () => {
    const delta = windowedDelta({ served: 0, waitSum: 0 }, { served: 3, waitSum: 10 });
    expect(delta).toEqual({ servedDelta: 3, waitInterval: 3.33 });
  });

  it('keeps a zero interval but has no wait to report', () => {
    expect(windowedDelta({ served: 40, waitSum: 800 }, { served: 40, waitSum: 800 })).toEqual({
      servedDelta: 0,
      waitInterval: null,
    });
  });

  it('writes nothing when the counter went backwards, which is a restart', () => {
    expect(windowedDelta({ served: 5000, waitSum: 400_000 }, { served: 12, waitSum: 30 })).toEqual({
      servedDelta: null,
      waitInterval: null,
    });
  });

  it('writes nothing when only the wait total went backwards', () => {
    expect(windowedDelta({ served: 100, waitSum: 900 }, { served: 110, waitSum: 800 })).toEqual({
      servedDelta: null,
      waitInterval: null,
    });
  });

  it('survives a restart and then measures the next interval normally', () => {
    const beforeRestart = { served: 5000, waitSum: 400_000 };
    const afterRestart = { served: 12, waitSum: 30 };
    const next = { served: 20, waitSum: 110 };

    expect(windowedDelta(beforeRestart, afterRestart)).toEqual({
      servedDelta: null,
      waitInterval: null,
    });
    expect(windowedDelta(afterRestart, next)).toEqual({ servedDelta: 8, waitInterval: 10 });
  });
});
