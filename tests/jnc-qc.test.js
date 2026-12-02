const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'JNC_tools.html'), 'utf8');
const START = '  // ==== JNC 质控条测试：纯函数 ====';
const END = '  // ==== JNC 质控条测试：界面 / 查询 ====';

function extractBlock() {
  const i = source.indexOf(START);
  const j = source.indexOf(END, i + START.length);
  assert.ok(i >= 0, 'pure QC block start marker must exist');
  assert.ok(j > i, 'pure QC block end marker must exist');
  return source.slice(i, j);
}

function loadPure() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(
    extractBlock() + '\n;globalThis.__qc={labels:QC_LABELS,s16:qcS16,parse:qcParseValues,build:qcBuildTsv};',
    sandbox,
  );
  return sandbox.__qc;
}

function pack(values) {
  const out = [];
  for (const v of values) {
    const u = v & 0xffff;
    out.push((u >> 8) & 0xff, u & 0xff);
  }
  return out;
}

test('JNC page has a 12-value QC card wired to FFE2', () => {
  assert.match(source, /id="qcTest"/);
  assert.match(source, /质控条测试 \(FFE2\)/);
  assert.match(source, /QC_MAIN=SINGLE_TEST_MAIN/);
  assert.match(source, /QC_MODE_NORMAL=0x01/);
  assert.match(source, /buildFrame\(QC_MAIN, QC_SUB, \[QC_MODE_NORMAL\]\)/);
  assert.match(source, /findFfe2Reply\(bytes, QC_MAIN, 0x11\)/);
  assert.match(source, /SINGLE_TEST_MAIN_LEGACY, 0x11/);
  assert.match(source, /ffe2Controls\.push\(qcUi\.left\.count,qcUi\.left\.start,qcUi\.right\.count,qcUi\.right\.start\)/);
  assert.match(source, /resetQcResults\(\);\s*\n\s*qcRunning=false;/);
});

test('QC labels are the 12 expected C/B/T values across four channels', () => {
  const qc = loadPure();
  assert.deepEqual(
    Array.from(qc.labels),
    ['C1', 'B1', 'T1', 'C2', 'B2', 'T2', 'C3', 'B3', 'T3', 'C4', 'B4', 'T4'],
  );
});

test('qcParseValues decodes 24 bytes as 12 big-endian signed int16 values', () => {
  const qc = loadPure();
  const input = [1, -1, 258, -258, 32767, -32768, 0, 1000, -1000, 4096, -4096, 12345];
  const decoded = Array.from(qc.parse(pack(input)));
  assert.deepEqual(decoded, input);
  assert.equal(qc.s16(0xffff), -1);
  assert.equal(qc.s16(0x8000), -32768);
  assert.equal(qc.s16(0x7fff), 32767);
});

test('qcBuildTsv emits 12 plain data rows: left columns then right columns', () => {
  const qc = loadPure();
  const left = [Array.from({ length: 12 }, (_, i) => i + 1), Array.from({ length: 12 }, (_, i) => i + 13)];
  const right = [Array.from({ length: 12 }, (_, i) => i + 101)];
  const lines = String(qc.build(left, right)).split('\n');
  assert.equal(lines.length, 12);
  assert.equal(lines[0].split('\t').length, 3);
  assert.deepEqual(lines[0].split('\t'), ['1', '13', '101']);
  assert.deepEqual(lines[11].split('\t'), ['12', '24', '112']);
  assert.notEqual(lines[0].split('\t')[0], '值');
  assert.notEqual(lines[0].split('\t')[0], 'C1');
});

test('qcBuildTsv leaves missing cells empty and keeps zero values', () => {
  const qc = loadPure();
  const left = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]];
  const right = [null];
  const lines = String(qc.build(left, right)).split('\n');
  assert.equal(lines.length, 12);
  assert.deepEqual(lines[0].split('\t'), ['0', '']);
  assert.deepEqual(lines[11].split('\t'), ['11', '']);
});
