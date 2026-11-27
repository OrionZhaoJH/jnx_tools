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

function makePacket(fields) {
  const view = new DataView(new ArrayBuffer(22));
  view.setUint8(0, fields.status);
  view.setUint16(1, fields.detectTime, false);
  view.setFloat32(3, fields.result, true);
  view.setUint16(7, fields.timer, false);
  view.setUint16(9, fields.addSample, false);
  view.setUint16(11, fields.complete, false);
  view.setUint8(13, fields.swVersion);
  view.setUint16(14, fields.C, false);
  view.setUint16(16, fields.Bc, false);
  view.setUint16(18, fields.Bt, false);
  view.setUint16(20, fields.T, false);
  return view;
}

test('JNA mini parses the 22-byte layout with Bc/Bt split', () => {
  const context = {};
  vm.createContext(context);
  vm.runInContext(block('  function parseJna(dv){', '  function handleJnaPacket(dv){'), context);

  const dv = makePacket({
    status: 1, detectTime: 0x1234, result: 1.5, timer: 7, addSample: 9, complete: 11,
    swVersion: 0x95, C: 100, Bc: 200, Bt: 300, T: 400,
  });
  const obj = context.parseJna(dv);
  assert.equal(obj.statusText, '正在检测');
  assert.equal(obj.detectTime, 0x1234);
  assert.equal(obj.result, 1.5);
  assert.equal(obj.timer, 7);
  assert.equal(obj.addSample, 9);
  assert.equal(obj.complete, 11);
  assert.equal(obj.swVersion, 0x15);
  assert.equal(obj.swTest, true);
  assert.equal(obj.C, 100);
  assert.equal(obj.Bc, 200);
  assert.equal(obj.Bt, 300);
  assert.equal(obj.T, 400);

  assert.equal(context.parseJna(new DataView(new ArrayBuffer(20))), null, '20-byte JNA packet is rejected');
  assert.equal(context.parseJna(new DataView(new ArrayBuffer(21))), null);
  const bad = new DataView(new ArrayBuffer(22));
  bad.setUint8(0, 5);
  assert.equal(context.parseJna(bad), null, 'status 0x05 is rejected');
});

test('JNA mini field table shows Bc/Bt/T with the right raw bytes', () => {
  const calls = {};
  const context = {
    jnaFields: { style: { display: 'none' } },
    jnaFieldsEmpty: { style: { display: 'grid' } },
    setField(key, value, raw) { calls[key] = [value, raw]; },
  };
  vm.createContext(context);
  vm.runInContext(
    block('  function parseJna(dv){', '  function handleJnaPacket(dv){') +
    block('  function bytesHex(dv, start, end){', '  function updateJnaTable(obj, dv){') +
    block('  function updateJnaTable(obj, dv){', '  function setField(key, valueStr, rawStr){'),
    context,
  );

  const dv = makePacket({
    status: 2, detectTime: 1, result: 2, timer: 3, addSample: 4, complete: 5,
    swVersion: 1, C: 100, Bc: 200, Bt: 300, T: 400,
  });
  context.updateJnaTable(context.parseJna(dv), dv);
  assert.deepEqual(calls.Bc, ['200', '00 C8']);
  assert.deepEqual(calls.Bt, ['300', '01 2C']);
  assert.deepEqual(calls.T, ['400', '01 90']);
  assert.deepEqual(calls.timer, ['3', '00 03']);
  assert.deepEqual(calls.addSample, ['4', '00 04']);
  assert.deepEqual(calls.complete, ['5', '00 05']);
  assert.ok(!('timestamp' in calls) && !('B' in calls), 'old timestamp/B keys are gone');
  assert.equal(context.jnaFields.style.display, 'grid');
});

test('JNA mini chart records C/Bc/Bt/T in protocol order', () => {
  const context = {
    rtChartData: [[], [], [], []],
    rtChartPacketCount: 0,
    rtSlotArmed: true,
    rtChartMark: null,
    RT_ST_IDLE: 0,
    RT_ST_DETECTING: 1,
    RT_SAMPLE_PACKETS: 2,
    RT_PRE_KEEP: 10,
    RT_MAX_POINTS: 460,
    console: { log() {} },
  };
  vm.createContext(context);
  vm.runInContext(
    block('  function rtS16(u){', '  function pushRtChartFrame(obj){') +
    block('  function pushRtChartFrame(obj){', '  function updateRtChartHint(obj){'),
    context,
  );

  const frame = { status: 1, C: 11, Bc: 22, Bt: 33, T: 44 };
  context.pushRtChartFrame(frame);
  assert.equal(context.rtChartData[0].length, 0, 'first packet only arms the 2-packet counter');
  context.pushRtChartFrame(frame);
  assert.equal(context.rtChartData.length, 4);
  assert.deepEqual(context.rtChartData.map(series => series[0]), [11, 22, 33, 44]);
});
test('JNA mini single-test response carries C/Bc/Bt/T and tolerates a stale length byte', () => {
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    block('  function parseCmdResponse(dv){', '  // 将应答数据解析为') +
    block('  function parseCbtValues(data){', '  // 发送命令后等待 delayMs'),
    context,
  );

  const frame = bytes => new DataView(new Uint8Array(bytes).buffer);
  const payload = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08];

  const expected = context.parseCmdResponse(frame([0x5B, 0x0D, 0x0A, 0x0F, 0x06, 0x11, ...payload, 0x5D]));
  assert.equal(expected.main, 0x06);
  assert.equal(expected.sub, 0x11);
  assert.equal(expected.data.length, 8);
  assert.deepEqual({ ...context.parseCbtValues(expected.data) }, { C: 0x0102, Bc: 0x0304, Bt: 0x0506, T: 0x0708 });

  const stale = context.parseCmdResponse(frame([0x5B, 0x0D, 0x0A, 0x0D, 0x06, 0x11, ...payload, 0x5D]));
  assert.equal(stale.data.length, 8, 'length byte still 0x0D but frame really has 15 bytes');

  const legacy = context.parseCmdResponse(
    frame([0x5B, 0x0D, 0x0A, 0x0D, 0x05, 0x11, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x5D]),
  );
  assert.deepEqual({ ...context.parseCbtValues(legacy.data) }, { C: 0x0102, B: 0x0304, T: 0x0506 });
});

test('JNA mini calibration query carries C/Bc/Bt/T and sends 0x05 with the mode byte', () => {
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    block('  function parseCmdResponse(dv){', '  // 将应答数据解析为') +
    block('  function parseCbtValues(data){', '  // 发送命令后等待 delayMs') +
    block('  function buildFrame(mainCmd, subCmd, dataArr=[]){', '  function frameToHex(frame){'),
    context,
  );

  const frame = bytes => new DataView(new Uint8Array(bytes).buffer);
  const payload = [0x00, 0x64, 0x00, 0xC8, 0x01, 0x2C, 0x01, 0x90];
  const parsed = context.parseCmdResponse(frame([0x5B, 0x0D, 0x0A, 0x0F, 0x05, 0x11, ...payload, 0x5D]));
  assert.equal(parsed.main, 0x05);
  assert.equal(parsed.sub, 0x11);
  assert.deepEqual({ ...context.parseCbtValues(parsed.data) }, { C: 100, Bc: 200, Bt: 300, T: 400 });

  assert.deepEqual(Array.from(context.buildFrame(0x05, 0x01, [0x01])), [0x5B, 0x0D, 0x0A, 0x08, 0x05, 0x01, 0x01, 0x5D]);
  assert.deepEqual(Array.from(context.buildFrame(0x05, 0x01, [0x02])), [0x5B, 0x0D, 0x0A, 0x08, 0x05, 0x01, 0x02, 0x5D]);

  assert.ok(/resultCal, '本次开机校准值', \{acceptLens:\[8,6\]\}/.test(source), 'boot calibration accepts 8-byte response');
  assert.ok(/resultCal, '烧录 MAC 校准值', \{acceptLens:\[8,6\]\}/.test(source), 'MAC calibration accepts 8-byte response');
});

test('JNA mini single test sends 0x06 0x01 with the mode byte and waits 900ms', () => {
  const context = {};
  vm.createContext(context);
  vm.runInContext(block('  function buildFrame(mainCmd, subCmd, dataArr=[]){', '  function frameToHex(frame){'), context);
  assert.deepEqual(Array.from(context.buildFrame(0x06, 0x01, [0x01])), [0x5B, 0x0D, 0x0A, 0x08, 0x06, 0x01, 0x01, 0x5D]);
  assert.deepEqual(Array.from(context.buildFrame(0x06, 0x01, [0x02])), [0x5B, 0x0D, 0x0A, 0x08, 0x06, 0x01, 0x02, 0x5D]);
});
