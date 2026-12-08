import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../audit.mjs',import.meta.url));
function run(events, asOf=60) {
  const dir = mkdtempSync(join(tmpdir(),'seat-audit-'));
  try {
    const input = join(dir,'log.json');
    writeFileSync(input, JSON.stringify({asOf, seats:['A1','A2'], events}));
    return invoke(input);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
function invoke(input) {
  const r = spawnSync(process.execPath,[bin,input],{encoding:'utf8'});
  assert.equal(r.signal,null);
  return {status:r.status, error:r.stderr, report:r.stdout ? JSON.parse(r.stdout) : null};
}
const hold = (overrides={}) => ({id:'h1',at:5,seq:0,kind:'hold',seat:'A1',holder:'g1',ttl:10,...overrides});
const claim = (overrides={}) => ({id:'c1',at:14,seq:0,kind:'claim',seat:'A1',holder:'g1',holdId:'h1',...overrides});
const rejection = r => r.report.evidence.find(e=>e.action==='rejected');

test('valid claim just before expiry is protected from later holds',()=>{
  const r=run([hold(),claim(),hold({id:'h2',at:30,holder:'g2'})]);
  assert.equal(r.status,1);
  assert.equal(rejection(r).reason,'seat_already_booked');
  assert.equal(rejection(r).blockingHoldId,'h1');
  assert.deepEqual(r.report.seats[0],{seat:'A1',state:'booked',holder:'g1',holdId:'h1',bookingId:'c1'});
});
test('claim exactly at expiry fails; next hold at same tick succeeds',()=>{
  const r=run([hold(),claim({at:15}),hold({id:'h2',at:15,seq:1,holder:'g2',ttl:100})]);
  assert.equal(rejection(r).reason,'hold_expired');
  assert.equal(r.report.seats[0].holdId,'h2');
});
test('same tick out-of-order delivery replays in sequence',()=>{
  const r=run([claim({at:5,seq:1}),hold()]);
  assert.equal(r.status,1);
  assert.equal(r.report.summary.reordered,1);
  assert.equal(r.report.summary.rejected,0);
  assert.equal(r.report.seats[0].state,'booked');
});
test('duplicate retry with changed key order has no second effect',()=>{
  const e=claim();
  const r=run([hold(),e,Object.fromEntries(Object.entries(e).reverse())]);
  assert.equal(r.status,0);
  assert.equal(r.report.summary.duplicates,1);
  assert.equal(r.report.summary.replayed,2);
  assert.equal(r.report.evidence[0].firstRow,2);
});
test('conflicting duplicate ID and ambiguous ordering are invalid',()=>{
  for(const events of [
    [hold(),hold({at:6})],
    [hold(),hold({id:'h2'})],
  ]) {
    const r=run(events);
    assert.equal(r.status,2);
    assert.equal(r.report,null);
    assert.match(r.error,/conflicting ID|ambiguous order/);
  }
});
test('releasing a hold does not let a stale claim book a replacement',()=>{
  const r=run([hold(),claim({kind:'release',id:'r',at:6}),hold({at:8,id:'h2',ttl:100}),claim()]);
  assert.equal(rejection(r).reason,'hold_released');
  assert.equal(r.report.seats[0].holdId,'h2');
});
test('seat, holder, and hold must all match',()=>{
  for(const c of [claim({seat:'A2'}),claim({holder:'g2'})]){
    const r=run([hold(),c],14);
    assert.equal(rejection(r).reason,'hold_mismatch');
    assert.equal(r.report.seats[0].state,'held');
  }
});
test('as-of expiration works without another event and unknown seat is rejected',()=>{
  const r=run([hold(),hold({at:6,id:'h2',seat:'A3'})],15);
  assert.equal(rejection(r).reason,'unknown_seat');
  assert.equal(r.report.seats[0].state,'available');
  assert.ok(r.report.evidence.some(x=>x.action==='expired'&& x.at===15));
});
test('invalid time values, overflow and malformed event types fail closed',()=>{
  assert.equal(run([hold({at:61})]).status,2);
  assert.equal(run([hold({ttl:0})]).status,2);
  assert.equal(run([hold({ttl:Number.MAX_SAFE_INTEGER})]).status,2);
  assert.equal(run([hold(),claim({kind:['claim']})]).status,2);
});
test('matinee demo exposes intended evidence',()=>{
  const r=invoke(fileURLToPath(new URL('../examples/matinee.json',import.meta.url)));
  assert.equal(r.status,1);
  assert.deepEqual(r.report.summary,{received:10,replayed:9,duplicates:1,reordered:1,rejected:2});
  assert.deepEqual(r.report.seats.map(s=>s.state),['booked','available','available','held']);
});
