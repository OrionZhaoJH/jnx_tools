const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'JNC_tools.html'), 'utf8');
function block(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `Missing block: ${start}`);
  return html.slice(a, b);
}

function fixture(channel, onRead = () => {}) {
  const button = () => ({addEventListener(event, handler) { this[event] = handler; }});
  const writes = [];
  const ctx = {
    writes, device: {gatt: {connected: true}}, ffe4Char: {},
    CHANNELS: 4, LINES: ['C', 'B', 'T'], preSampleChannel: {value: channel},
    preSampleStatus: {}, preSampleEmpty: 'empty', preSampleCopyHint: {}, ffe4ChannelResult: {},
    btnFfe4QueryPreSample: button(), btnPreSampleCopy: button(), btnPreSampleClear: button(),
    refreshFeatureState() {}, setChartButtonsEnabled() {}, renderAllCharts() {}, drawChart() {},
    copyTextWithHint(text) { ctx.copied = text; }, logFfe4() {}, sleep() {},
    performance: {now: () => ctx.clock}, clock: 1,
    setTimeout(fn, ms) { return setTimeout(fn, ms === 5000 ? 15 : 0); }, clearTimeout,
    async writeBleGatt(target, bytes) { writes.push([...new Uint8Array(bytes)]); },
    async readBleGatt() {
      const request = writes.at(-1);
      const data = new DataView(new ArrayBuffer(240), 2, 237);
      [0x5b, 13, 10, 237, request[4], 0x11].forEach((v, i) => data.setUint8(i, v));
      for (let i = 0; i < 115; i++) data.setUint16(6 + 2*i, 0x8000 + writes.length*115 + i);
      data.setUint8(236, 0x5d);
      return onRead(ctx, data) ?? data;
    },
  };
  vm.runInNewContext(
    block('  const SERIAL_SAMPLE_COUNT=', '  // 读取「等待(ms)」') +
    block('  function buildFrame(', '  function dvToHex(') +
    block('  function channelCodeToIndex(', '  function updateJncCell(') +
    block('  function buildChannelLinePacketCode(', '  // 由 queryChannel（串口）启动') +
    block('  async function readFfe4Line(', '  // ---- FFE1 (通道1)') +
    `globalThis.pre = preSampleData; globalThis.normal = serialChannelData;
     globalThis.busy = () => bleFfe4QueryBusy;
     globalThis.reset = () => { preSampleSession++; clearPreSample(); };`, ctx);
  ctx.chartCanvases = Array.from({length: 4}, (_, group) => ({group, data: ctx.pre,
    canvas: {closest: () => ({classList: {remove() {}}})}}));
  return ctx;
}

test('JNC pre-sample card follows channel query and precedes QC', () => {
  new vm.Script(block('<script>', '</script>').slice('<script>'.length));
  const section = block('id="JcChannelQueryBigTitle001"', 'id="qcTest"');
  assert.ok(section.includes('id="preSampleCard"'));
  assert.equal(section.match(/data-source="pre"/g).length, 4);
});

test('0x15 requests all 48 pages in channel/line/page order, independent of 0x04', async () => {
  const f = fixture('all');
  const task = f.btnFfe4QueryPreSample.click();
  assert.ok(f.busy());
  await f.queryPreSample(); // simultaneous request must not start another batch
  await task;
  assert.equal(f.writes.length, 48);
  for (let n = 0; n < 48; n++) {
    const selector = (Math.floor(n/12) << 6) | ((Math.floor(n/4)%3) << 4) | (n%4);
    assert.deepEqual(f.writes[n], [91, 13, 10, 8, 0x15, 1, selector, 93]);
    const row = f.pre[Math.floor(n/4)];
    assert.equal(row.length, 460);
    assert.equal(row[(n%4)*115 + 114], 0x8000 + (n+1)*115 + 114);
  }
  assert.ok(f.normal.every(row => !row.length));
  await f.btnPreSampleCopy.click();
  assert.equal(f.copied, f.pre.map(row => row.join('\t')).join('\n'));
  assert.equal(await f.queryChannelViaFfe4Once(0x43), true);
  assert.deepEqual(f.writes.at(-1), [91, 13, 10, 8, 4, 1, 0xe3, 93]);
  f.btnPreSampleClear.click();
  assert.ok(f.pre.every(row => !row.length));
  assert.equal(f.normal[11].length, 460);
});

test('wrong main or timeout on B discards C and restarts from C0', async () => {
  const f = fixture('3', ({writes}, dv) => {
    if (writes.length === 5) dv.setUint8(4, 4);
    if (writes.length === 10) return new Promise(() => {});
  });
  await f.queryPreSample();
  assert.equal(f.writes.length, 22);
  for (const n of [0, 5, 10]) assert.equal(f.writes[n][6], 0x80);
  assert.equal(f.pre[6][0], 0x8000 + 11*115);
  assert.equal(f.pre.filter(row => row.length).length, 3);
  assert.equal(f.busy(), false);
});

test('invalid length never publishes a partial channel', async () => {
  const f = fixture('1', ({writes}, dv) => { if (writes.at(-1)[6] === 0x23) dv.setUint8(3, 8); });
  await f.queryPreSample();
  assert.equal(f.writes.length, 36);
  assert.match(f.preSampleStatus.textContent, /失败/);
  assert.ok(f.pre.every(row => !row.length));
  assert.equal(f.busy(), false);
});

test('10 second snapshot expiry triggers a new C0 request', async () => {
  const f = fixture('2', ctx => { if (ctx.writes.length === 4) ctx.clock += 10000; });
  await f.queryPreSample();
  assert.equal(f.writes[5][6], 0x40);
  assert.equal(f.pre[3][0], 0x8000 + 6*115);
});

test('disconnect retains only complete channels; new session drops old data', async () => {
  const f = fixture('all', ctx => { if (ctx.writes.length === 20) ctx.ffe4Char = null; });
  await f.queryPreSample();
  assert.equal(f.writes.length, 20);
  assert.equal(f.pre.filter(row => row.length).length, 3);
  assert.match(f.preSampleStatus.textContent, /断开/);
  assert.equal(f.busy(), false);
  f.reset();
  assert.ok(f.pre.every(row => !row.length));
});
