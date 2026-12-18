const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../dist/terrain.js','utf8');
const {contourInk: ink, contourStep: interval} = vm.runInNewContext(
  source + '\n({contourInk,contourStep})', {L:{GridLayer:{extend:spec => spec}}});

test('Contour intervals follow tile resolution with darker index lines and antialiasing', () => {
  assert.deepEqual([9,11,13,14,16,18].map(interval),[500,200,100,50,20,10]);
  const line = height => ink(height,0.5,0,10,100);
  assert.ok(line(2000) > line(2100));
  assert.ok(line(2100) > line(2102) && line(2102) > line(2110));
  assert.equal(line(2098),line(2102));
  assert.equal(ink(2100,1,0,100,100),0);
});

test('Fixed light reveals southeast faces without darkening flats or filling missing data', () => {
  assert.ok(ink(2050,-0.5,-0.5,10,100) > ink(2050,0.5,0.5,10,100));
  assert.equal(ink(2000,0,0,10,100),0);
  assert.equal(ink(NaN,1,1,10,100),0);
  assert.equal(ink(2000,NaN,1,10,100),0);
});
