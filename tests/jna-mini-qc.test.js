'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'JNA_mini.html'), 'utf8');

function sourceBlock(startMarker, endMarker) {
  const start = page.indexOf(startMarker);
  assert.ok(start >= 0, 'missing start marker: ' + startMarker);
  const end = page.indexOf(endMarker, start);
  assert.ok(end > start, 'missing end marker: ' + endMarker);
  return page.slice(start, end);
}

test('JNA mini has a 4-row QC card named 质控条测试', () => {
  assert.match(page, /id="qcTest"/);
  assert.match(page, /质控条测试 \(FFE2\)/);
  assert.doesNotMatch(page, /质检测试/);
  assert.match(page, /4 行 × 两侧列数/);
});

test('QC copy is 4 rows of tab-separated values in C/Bc/Bt/T order', () => {
  const block = sourceBlock(
    "  const QC_KEYS=['C','Bc','Bt','T'];",
    '  let qcCopyTimer=null;'
  );
  const context = { console };
  vm.createContext(context);
  vm.runInContext(block + '\nthis.qcTableTsv=qcTableTsv; this.qcValues=qcValues;', context);
  context.qcValues.left = [{ C: 1, Bc: 2, Bt: 3, T: 4 }];
  context.qcValues.right = [{ C: 5, Bc: 6, Bt: 7, T: 8 }];
  const rows = context.qcTableTsv().split('\n');
  assert.equal(rows.length, 4);
  assert.deepEqual(rows, [
    '1\t5',
    '2\t6',
    '3\t7',
    '4\t8',
  ]);
});

test('QC controls are wired to FFE2 readiness', () => {
  assert.match(page, /ffe2Controls\.push\(qcUi\.left\.count,qcUi\.left\.start,qcUi\.right\.count,qcUi\.right\.start\)/);
  assert.match(page, /qcUi\.left\.start\.addEventListener\('click', \(\)=>runQc\('left'\)\)/);
  assert.match(page, /qcUi\.right\.start\.addEventListener\('click', \(\)=>runQc\('right'\)\)/);
});
