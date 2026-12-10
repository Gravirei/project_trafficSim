import { EventWriter, PERSISTED_TAGS, type EventRow } from '../src/engine/eventWriter';

/**
 * The History event stream and the chart annotations read `event_log`. Phase
 * changes are already in the snapshots, so persisting them would bury the
 * events an operator actually wants under thousands of rows.
 */
describe('EventWriter', () => {
  function collector() {
    const batches: EventRow[][] = [];
    return { batches, sink: async (rows: EventRow[]) => void batches.push(rows) };
  }

  it('persists every tag except phase', () => {
    const writer = new EventWriter(async () => undefined);
    for (const tag of ['ev', 'ped', 'mode', 'sys', 'phase'] as const) {
      expect(writer.push('osm1', { simT: 1, tag, msg: tag })).toBe(tag !== 'phase');
    }
    expect(writer.pending).toBe(PERSISTED_TAGS.length);
  });

  it('writes nothing until it is flushed', async () => {
    const { batches, sink } = collector();
    const writer = new EventWriter(sink);

    writer.push('osm1', { simT: 1, tag: 'ev', msg: 'PREEMPTION' });
    writer.push('osm2', { simT: 2, tag: 'ped', msg: 'WALK INTERVAL' });
    expect(batches).toHaveLength(0);

    await writer.flush();
    expect(batches).toEqual([
      [
        { junctionId: 'osm1', simT: 1, tag: 'ev', msg: 'PREEMPTION' },
        { junctionId: 'osm2', simT: 2, tag: 'ped', msg: 'WALK INTERVAL' },
      ],
    ]);
  });

  it('sends one batch per flush, not one row per entry', async () => {
    const { batches, sink } = collector();
    const writer = new EventWriter(sink);

    for (let i = 0; i < 50; i++) writer.push('osm1', { simT: i, tag: 'sys', msg: `entry ${i}` });
    await writer.flush();

    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(50);
  });

  it('flushes on its own once the batch is full', async () => {
    const { batches, sink } = collector();
    const writer = new EventWriter(sink, 60_000, 3);

    for (let i = 0; i < 3; i++) writer.push('osm1', { simT: i, tag: 'ev', msg: `entry ${i}` });
    await writer.flush();

    expect(batches).toHaveLength(1);
    expect(writer.pending).toBe(0);
  });

  it('does not write an empty batch', async () => {
    const { batches, sink } = collector();
    const writer = new EventWriter(sink);

    await writer.flush();
    expect(batches).toHaveLength(0);
  });

  it('keeps buffering when the sink fails', async () => {
    let calls = 0;
    const written: EventRow[][] = [];
    const writer = new EventWriter(async (rows) => {
      calls++;
      if (calls === 1) throw new Error('database unavailable');
      written.push(rows);
    });

    writer.push('osm1', { simT: 1, tag: 'sys', msg: 'first' });
    await writer.flush();
    writer.push('osm1', { simT: 2, tag: 'sys', msg: 'second' });
    await writer.flush();

    expect(written).toEqual([[{ junctionId: 'osm1', simT: 2, tag: 'sys', msg: 'second' }]]);
  });
});
