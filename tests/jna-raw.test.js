const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'JNA_tools.html'), 'utf8');

function block(start, next) {
  const from = source.indexOf(start);
  const to = source.indexOf(next, from + start.length);
  assert.ok(from >= 0 && to > from, `Cannot locate ${start}`);
  return source.slice(from, to);
}

const pure = block('  // ==== 原始数据回读：纯函数', '  // ==== 原始数据回读：界面 / 查询');

function makeContext() {
  const context = {
    RAW_POINTS: 464,
    RAW_SEGS: 4,
    RAW_SERIES_NAMES: ['C', 'B', 'T'],
    rawData: { C: null, B: null, T: null },
  };
  vm.createContext(context);
  vm.runInContext(pure, context);
  return context;
}

function bytesFromValues(values) {
  const b = new Uint8Array(values.length * 2);
  values.forEach((v, i) => {
    b[i * 2] = (v >> 8) & 0xff;
    b[i * 2 + 1] = v & 0xff;
  });
  return b;
}

function splitEven(values) {
  const b = bytesFromValues(values);
  return [0, 1, 2, 3].map(k => Array.from(b.slice(k * 232, (k + 1) * 232)));
}

function splitOdd(values) {
  // 固件把 920B（460 个 u16）按 231B 切成 4 段，最后 4B 是无效尾料
  const b = new Uint8Array(924);
  values.forEach((v, i) => {
    b[i * 2] = (v >> 8) & 0xff;
    b[i * 2 + 1] = v & 0xff;
  });
  return [0, 1, 2, 3].map(k => Array.from(b.slice(k * 231, (k + 1) * 231)));
}

function frame(payload, ll, line = 1, seg = 1, main = 0x05) {
  return Uint8Array.from([0x5B, 0x0D, 0x0A, ll, main, line, 0x04, seg, ...payload, 0x5D]);
}

test('raw frame parser accepts the 240-byte firmware frame (231B payload)', () => {
  const c = makeContext();
  const payload = Array.from({ length: 231 }, (_, i) => i & 0xff);
  const f = frame(payload, 0xF0);
  assert.equal(f.length, 240);
  const r = c.parseRawDataFrame(f, 1, 1);
  assert.ok(r);
  assert.equal(r.frameLen, 240);
  assert.equal(r.payload.length, 231);
  assert.equal(r.payload[0], 0);
  assert.equal(r.payload[230], 230);
});

test('raw frame parser accepts the 241-byte 232B-payload frame with LL=F0 or F1', () => {
  const c = makeContext();
  const payload = Array.from({ length: 232 }, (_, i) => (i * 3) & 0xff);
  for (const ll of [0xF0, 0xF1]) {
    const f = frame(payload, ll);
    assert.equal(f.length, 241);
    const r = c.parseRawDataFrame(f, 1, 1);
    assert.ok(r, `LL=${ll.toString(16)}`);
    assert.equal(r.frameLen, 241);
    assert.equal(r.payload.length, 232);
    assert.equal(r.payload[231], (231 * 3) & 0xff);
  }
});

test('raw frame parser accepts memory frames only with main 0x15', () => {
  const c = makeContext();
  const payload = Array.from({ length: 231 }, (_, i) => (i + 7) & 0xff);
  const f = frame(payload, 0xF0, 2, 3, 0x15);
  const r = c.parseRawDataFrame(f, 2, 3, 0x15);
  assert.ok(r);
  assert.equal(r.frameLen, 240);
  assert.equal(r.payload.length, 231);
  assert.equal(r.payload[0], 7);
  // 默认主指令 0x05 不应把 0x15 内存帧当成 FLASH 帧
  assert.equal(c.parseRawDataFrame(f, 2, 3), null);
  assert.equal(c.parseRawDataFrame(f, 1, 3, 0x15), null);
});

test('raw frame parser skips the 9-byte request echo and validates line/segment', () => {
  const c = makeContext();
  const echo = Uint8Array.from([0x5B, 0x0D, 0x0A, 0x09, 0x05, 0x01, 0x04, 0x01, 0x5D]);
  const payload = Array.from({ length: 231 }, () => 0x5A);
  const f = frame(payload, 0xF0, 2, 3);
  const stream = Uint8Array.from([...echo, ...f]);
  const r = c.parseRawDataFrame(stream, 2, 3);
  assert.ok(r);
  assert.equal(r.payload.length, 231);
  assert.equal(c.parseRawDataFrame(stream, 1, 3), null);
  assert.equal(c.parseRawDataFrame(stream, 2, 4), null);
});

test('raw payload decoder rebuilds 464 points from 232B segments', () => {
  const c = makeContext();
  const values = Array.from({ length: 464 }, (_, i) => 2000 + i);
  const out = c.decodeRawPayload(splitEven(values));
  assert.equal(out.length, 464);
  assert.equal(out[0], 2000);
  assert.equal(out[231], 2231);
  assert.equal(out[463], 2463);
});

test('raw payload decoder rebuilds 460 points from 231B segments across byte boundaries', () => {
  const c = makeContext();
  const values = Array.from({ length: 460 }, (_, i) => 1000 + i);
  const out = c.decodeRawPayload(splitOdd(values));
  assert.equal(out.length, 464);
  assert.equal(out[0], 1000);
  assert.equal(out[114], 1114);
  assert.equal(out[115], 1115);
  assert.equal(out[230], 1230);
  assert.equal(out[345], 1345);
  assert.equal(out[346], 1346);
  assert.equal(out[459], 1459);
  assert.equal(out[460], null);
  assert.equal(out[463], null);
});

test('raw window bounds follow JNC start/end-window semantics', () => {
  const c = makeContext();
  assert.deepEqual({ ...c.rawWindowBounds(464, 5, 10, 459) }, { ns: 5, ne: 10, end: 459, start: 450 });
  assert.deepEqual({ ...c.rawWindowBounds(464, 5, 10, null) }, { ns: 5, ne: 10, end: 463, start: 454 });
  assert.deepEqual({ ...c.rawWindowBounds(10, 20, 20, 9) }, { ns: 10, ne: 10, end: 9, start: 0 });
});

test('raw result uses the JNC ratio formula with fixed start window', () => {
  const c = makeContext();
  const C = Array(10).fill(0), B = Array(10).fill(0), T = Array(10).fill(0);
  C[0] = C[1] = 100; C[8] = C[9] = 110;
  B[0] = B[1] = 200; B[8] = B[9] = 210;
  T[0] = T[1] = 300; T[8] = T[9] = 360;
  const r = c.rawCompute(C, B, T, { ns: 2, ne: 2, end: 9, start: 8 });
  assert.ok(r);
  assert.ok(Math.abs(r.result - 3) < 1e-9, `result=${r.result}`);
  assert.equal(r.cs, 100);
  assert.equal(r.ce, 110);
  assert.equal(r.bs, 200);
  assert.equal(r.be, 210);
  assert.equal(r.ts, 300);
  assert.equal(r.te, 360);
  assert.ok(Math.abs(r.tB - 1.05) < 1e-12);
  assert.ok(Math.abs(r.tT - 1.2) < 1e-12);
});

test('raw result returns null when the end window has no data', () => {
  const c = makeContext();
  const C = Array(10).fill(100), B = Array(10).fill(200), T = Array(10).fill(300);
  C[8] = C[9] = null; B[8] = B[9] = null; T[8] = T[9] = null;
  assert.equal(c.rawCompute(C, B, T, { ns: 2, ne: 2, end: 9, start: 8 }), null);
});

test('raw helpers convert int16 and find the last valid index', () => {
  const c = makeContext();
  assert.equal(c.rawS16(0xFFFF), -1);
  assert.equal(c.rawS16(0x8000), -32768);
  assert.equal(c.rawS16(1000), 1000);
  c.rawData.C = Array(464).fill(null);
  c.rawData.B = Array(464).fill(null);
  c.rawData.C[459] = 5;
  assert.equal(c.rawLastValidIndex(), 459);
  c.rawData.B[463] = 7;
  assert.equal(c.rawLastValidIndex(), 463);
});

test('raw copy text is groups as rows, 460 columns, no header', () => {
  const c = makeContext();
  const C = Array.from({ length: 464 }, (_, i) => i);
  const T = Array.from({ length: 464 }, (_, i) => 1000 + i);
  const rows = c.buildRawCopyText(['C', 'B', 'T'], { C, B: null, T }).split('\n');
  assert.equal(rows.length, 3);
  rows.forEach(r => assert.equal(r.split('\t').length, 460));
  assert.equal(rows[0].split('\t')[0], '0');
  assert.equal(rows[0].split('\t')[459], '459');
  assert.equal(rows[1].split('\t')[0], '0');
  assert.equal(rows[1].split('\t')[459], '0');
  assert.equal(rows[2].split('\t')[459], '1459');
  assert.ok(!rows[0].startsWith('点号'));
});

test('raw query talks to FFE4, not FFE2', () => {
  const ui = block('  // ==== 原始数据回读：界面 / 查询', '  // ---- Clear log ----');
  assert.match(ui, /async function writeRawCmdRaw\(frame\)\{[\s\S]*?ffe4Char\.writeValue/);
  assert.match(ui, /const canUse=!!\(ffe4Char/);
  assert.match(ui, /if\(!ffe4Char\)\{ rawSetStatus\('FFE4 未就绪'/);
  assert.doesNotMatch(ui, /ffe2Char/);
  assert.doesNotMatch(ui, /logCmd\(/);
  assert.match(ui, /function logRaw\(/);
  assert.match(source, /原始数据回读\(FFE4\)/);
  assert.match(source, /id="rawCmdLog"/);
  assert.match(source, /id="btnRawLogToggle"[^>]*>显示日志/);
  assert.match(source, /id="cmdLogWrap" hidden/);
  assert.match(source, /id="rawLogWrap" hidden/);
  assert.match(source, /const FFE4_SERVICE='0000ffe4-0000-1000-8000-00805f9b34fb';/);
  assert.match(source, /COMMON_SERVICES=\[[^\]]*FFE4_SERVICE/);
  assert.match(source, /id="btnRawQuery"[^>]*>读取FLASH</);
  assert.match(source, /class="btn btn-primary btn-sm" id="btnRawMemQuery"[^>]*>读取内存</);
  assert.match(ui, /buildFrame\(main,line,\[0x04,seg\]\)/);
  assert.match(pure, /function parseRawDataFrame\(bytes, line, seg, main=0x05\)/);
  assert.match(source, /runRawQuery\(0x15\)/);
});
