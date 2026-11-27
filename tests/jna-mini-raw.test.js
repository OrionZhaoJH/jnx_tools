const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'JNA_mini.html'), 'utf8');

function block(start, next) {
  const from = source.indexOf(start);
  const to = source.indexOf(next, from + start.length);
  assert.ok(from >= 0 && to > from, `Cannot locate ${start}`);
  return source.slice(from, to);
}

function rawContext() {
  const context = { RAW_POINTS: 464, RAW_SEGS: 4 };
  vm.createContext(context);
  vm.runInContext(block('  // ==== 原始数据回读：纯函数', '  // ==== 原始数据回读：界面 / 查询 ===='), context);
  return context;
}

function makeFrame(line, seg, dataLen, ll) {
  const total = 8 + dataLen + 1;
  const arr = new Array(total).fill(0);
  arr[0] = 0x5B; arr[1] = 0x0D; arr[2] = 0x0A; arr[3] = ll;
  arr[4] = 0x05; arr[5] = line; arr[6] = 0x04; arr[7] = seg;
  for (let i = 0; i < dataLen; i++) arr[8 + i] = i & 0xFF;
  arr[8 + dataLen] = 0x5D;
  return arr;
}

test('JNA mini raw parser accepts 241-byte (232 data) and 240-byte (231 data) frames', () => {
  const c = rawContext();
  const f232 = c.parseRawDataFrame(makeFrame(1, 1, 232, 0xF1), 1, 1);
  assert.equal(f232.frameLen, 241);
  assert.equal(f232.payload.length, 232);

  // 协议图把 LL 写成 F0、数据 232B；也应按 i+240 的帧尾识别
  const f232b = c.parseRawDataFrame(makeFrame(4, 4, 232, 0xF0), 4, 4);
  assert.equal(f232b.frameLen, 241);
  assert.equal(f232b.payload.length, 232);

  const f231 = c.parseRawDataFrame(makeFrame(3, 2, 231, 0xF0), 3, 2);
  assert.equal(f231.frameLen, 240);
  assert.equal(f231.payload.length, 231);
});

test('JNA mini raw decoder builds 464 points from 4x232 and 460 points from 4x231', () => {
  const c = rawContext();
  const even = [0, 1, 2, 3].map(() => new Array(232).fill(0));
  const outEven = c.decodeRawPayload(even);
  assert.equal(outEven.length, 464);
  assert.equal(outEven.filter(v => v != null).length, 464);

  const odd = [0, 1, 2, 3].map(() => new Array(231).fill(0));
  const outOdd = c.decodeRawPayload(odd);
  assert.equal(outOdd.length, 464);
  assert.equal(outOdd.filter(v => v != null).length, 460);
  assert.equal(outOdd[459], 0);
  assert.equal(outOdd[460], null);
  assert.equal(outOdd[463], null);
});

test('JNA mini raw decoder reconstructs a u16 split across the 231-byte segment boundary', () => {
  const c = rawContext();
  const p1 = new Array(231).fill(0);
  const p2 = new Array(231).fill(0);
  p1[230] = 0x12; // high byte of point 115 at end of segment 1
  p2[0] = 0x34;   // low byte at start of segment 2
  const out = c.decodeRawPayload([p1, p2, new Array(231).fill(0), new Array(231).fill(0)]);
  assert.equal(out[115], 0x1234);
});

test('JNA mini raw window defaults to the last valid point and keeps the start window fixed', () => {
  const c = rawContext();
  assert.deepEqual({ ...c.rawWindowBounds(464, 5, 10, 463) }, { ns: 5, ne: 10, end: 463, start: 454 });
  assert.deepEqual({ ...c.rawWindowBounds(460, 5, 10, 459) }, { ns: 5, ne: 10, end: 459, start: 450 });
  // 结尾窗超过起点时，起点钳到 0
  assert.deepEqual({ ...c.rawWindowBounds(464, 5, 10, 3) }, { ns: 5, ne: 10, end: 3, start: 0 });
});

test('JNA mini raw result uses C/Bc/Bt with the JNC ratio convention', () => {
  const c = rawContext();
  const C = new Array(10).fill(100); C[9] = 110;
  const Bc = new Array(10).fill(200); Bc[9] = 210;
  const Bt = new Array(10).fill(300); Bt[9] = 360;
  const r = c.rawCompute(C, Bc, Bt, { ns: 2, ne: 2, end: 9, start: 8 });
  assert.ok(r);
  assert.ok(Math.abs(r.result - 3) < 1e-9, `expected 3, got ${r.result}`);
  assert.equal(r.cs, 100);
  assert.equal(r.bs, 200);
  assert.equal(r.ts, 300);
});

test('JNA mini raw copy text is four groups as rows, 460 columns, no header', () => {
  const c = rawContext();
  const C = Array.from({ length: 464 }, (_, i) => i);
  const Bc = Array.from({ length: 464 }, (_, i) => 2000 + i);
  const Bt = null;
  const T = Array.from({ length: 464 }, (_, i) => 3000 + i);
  const rows = c.buildRawCopyText(['C', 'Bc', 'Bt', 'T'], { C, Bc, Bt, T }).split('\n');
  assert.equal(rows.length, 4);
  rows.forEach(r => assert.equal(r.split('\t').length, 460));
  assert.equal(rows[0].split('\t')[0], '0');
  assert.equal(rows[1].split('\t')[459], '2459');
  assert.equal(rows[2].split('\t')[0], '0');
  assert.equal(rows[3].split('\t')[459], '3459');
  assert.ok(!rows[0].startsWith('点号'));
});

test('JNA mini raw UI is wired to FFE4, four groups, and its own collapsed logs', () => {
  assert.ok(source.includes("const FFE4_SERVICE='0000ffe4-0000-1000-8000-00805f9b34fb'"), 'FFE4 service');
  assert.ok(source.includes('const RAW_LINE_CODES=[1,2,3,4]'), 'four line codes');
  assert.ok(source.includes("const RAW_SERIES_NAMES=['C','Bc','Bt','T']"), 'four series');
  assert.ok(source.includes('id="rawLogWrap" hidden'), 'raw log starts collapsed');
  assert.ok(source.includes('id="rawCmdLog"'), 'raw log panel');
  assert.ok(source.includes('id="btnRawLogToggle"'), 'raw log toggle');
  assert.ok(source.includes('id="cmdLogWrap" hidden'), 'command log starts collapsed');
  assert.ok(source.includes('id="btnCmdLogToggle"'), 'command log toggle');
  assert.ok(source.includes('writeRawCmdRaw'), 'FFE4 write helper');
  assert.ok(!/\bB1\b|\bB2\b/.test(source), 'old B1/B2 labels are gone');
});
