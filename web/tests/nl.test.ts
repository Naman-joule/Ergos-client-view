import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanize, parseScope, plantsForScope, redactMessage, redactSseBlock, redactSseStream, shapeSeries, shortX, sseParser, tickIndexes, type NlChart, type StoredMessage } from '../lib/nl.ts';

test('sseParser: events split across chunks, CRLF, comments and bad JSON', () => {
  const parse = sseParser();
  assert.deepEqual(parse('event: status\ndata: {"stage":"rou'), []);
  assert.deepEqual(parse('ting"}\n\nevent: summary\r\ndata: {"text":"a b"}\r\n\r\n'), [
    { event: 'status', data: { stage: 'routing' } },
    { event: 'summary', data: { text: 'a b' } },
  ]);
  assert.deepEqual(parse(': keep-alive\n\nevent: x\ndata: {nope\n\nevent: done\ndata: {"message_id":7,"latency_ms":1}\n\n'), [
    { event: 'done', data: { message_id: 7, latency_ms: 1 } },
  ]);
});

test('parseScope accepts only all, c<id> and p<id>', () => {
  assert.deepEqual(parseScope(''), { kind: 'all' });
  assert.deepEqual(parseScope(undefined), { kind: 'all' });
  assert.deepEqual(parseScope('c12'), { kind: 'client', id: 12 });
  assert.deepEqual(parseScope('p3'), { kind: 'plant', id: 3 });
  for (const bad of ['p0', 'x1', 'p1,2', 'p-1', 'c', 'p01', 7, 'p12345678901']) assert.equal(parseScope(bad), null, String(bad));
});

test('plantsForScope only returns plants the user can see', () => {
  const plants = [{ plant_id: 1, client_id: 10 }, { plant_id: 2, client_id: 10 }, { plant_id: 3, client_id: 20 }];
  assert.deepEqual(plantsForScope({ kind: 'all' }, plants), []);
  assert.deepEqual(plantsForScope({ kind: 'client', id: 10 }, plants), [1, 2]);
  assert.deepEqual(plantsForScope({ kind: 'plant', id: 3 }, plants), [3]);
  assert.equal(plantsForScope({ kind: 'plant', id: 99 }, plants), null);
  assert.equal(plantsForScope({ kind: 'client', id: 99 }, plants), null);
});

test('shapeSeries pivots on the series column and keeps x order', () => {
  const chart: NlChart = { type: 'line', x: 'day', y: ['kwh'], series: 'plant', title: 't' };
  const s = shapeSeries(['day', 'plant', 'kwh'], [
    ['2026-11-01', 'A', 10], ['2026-11-01', 'B', 5], ['2026-11-02', 'A', 12], ['2026-11-03', 'B', 7],
  ], chart)!;
  assert.deepEqual(s.x, ['2026-11-01', '2026-11-02', '2026-11-03']);
  assert.deepEqual(s.series.map((x) => [x.label, x.values]), [['A', [10, 12, null]], ['B', [5, null, 7]]]);
});

test('shapeSeries: one series per y column, misfit plans, max series', () => {
  const s = shapeSeries(['plant', 'kwh', 'cost'], [['A', 1, 2], ['B', 3, null]], { type: 'bar', x: 'plant', y: ['kwh', 'cost'], series: null, title: '' })!;
  assert.deepEqual(s.series.map((x) => [x.key, x.label, x.values]), [['kwh', 'Kwh', [1, 3]], ['cost', 'Cost', [2, null]]]);
  assert.equal(shapeSeries(['a'], [[1]], { type: 'bar', x: 'missing', y: ['a'], series: null, title: '' }), null);
  assert.equal(shapeSeries(['a', 'b'], [['x', 'text']], { type: 'bar', x: 'a', y: ['b'], series: null, title: '' }), null);
  const many = shapeSeries(['d', 'p', 'v'], Array.from({ length: 10 }, (_, i) => ['d1', `P${i}`, i]),
    { type: 'bar', x: 'd', y: ['v'], series: 'p', title: '' }, 3)!;
  assert.deepEqual(many.series.map((x) => x.key), ['P7', 'P8', 'P9']);
});

test('labels', () => {
  assert.equal(humanize('landed_cost_rs'), 'Landed cost rs');
  assert.equal(shortX('2026-11-05'), '5 Nov');
  assert.equal(shortX('2026-11-05T00:00:00'), '5 Nov');
  assert.equal(shortX('2026-11-05T13:15:00+05:30'), '5 Nov 13:15');
  assert.equal(shortX('Star Cement Line 2 Meghalaya'), 'Star Cement L…');
  assert.deepEqual(tickIndexes(3), [0, 1, 2]);
  assert.deepEqual(tickIndexes(100, 3), [0, 50, 99]);
});

test('redactSseBlock: removes the SQL from result events only', () => {
  const result = 'event: result\ndata: {"columns":["a"],"rows":[[1]],"sql":"SELECT secret FROM nl.v_plant","row_count":1}';
  const out = redactSseBlock(result);
  assert.doesNotMatch(out, /secret/);
  assert.deepEqual(JSON.parse(out.split('data: ')[1]!), { columns: ['a'], rows: [[1]], sql: null, row_count: 1 });
  const summary = 'event: summary\ndata: {"text":"SELECT is a word"}';
  assert.equal(redactSseBlock(summary), summary);
  assert.equal(redactSseBlock('event: result\ndata: {not json SELECT x'), 'event: result\ndata: {}');
});

test('redactSseStream: events split across chunks still lose their SQL', async () => {
  const text = 'event: status\ndata: {"stage":"running"}\n\nevent: result\ndata: {"sql":"SELECT hidden","rows":[]}\n\nevent: done\ndata: {"message_id":1}\n\n';
  const enc = new TextEncoder();
  const src = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < text.length; i += 7) c.enqueue(enc.encode(text.slice(i, i + 7))); c.close(); } });
  const got = await new Response(redactSseStream(src)).text();
  assert.doesNotMatch(got, /hidden/);
  assert.deepEqual(sseParser()(got).map((e) => e.event), ['status', 'result', 'done']);
});

test('redactMessage: drops the SQL but remembers it was a data answer', () => {
  const m = { id: 1, question: 'q', intent: 'data', sql: 'SELECT 1', chart: null, assumptions: null, row_count: 1,
    summary: 's', error: null, feedback: null, created_at: '2026-12-22' } as StoredMessage;
  assert.deepEqual([redactMessage(m).sql, redactMessage(m).has_data], [null, true]);
  assert.equal(redactMessage({ ...m, sql: null }).has_data, false);
});
