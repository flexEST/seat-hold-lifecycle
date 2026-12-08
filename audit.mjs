import { readFileSync } from 'node:fs';

const validId = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x);
const tick = x => Number.isSafeInteger(x) && x >= 0;
const fields = {
  hold: ['id','at','seq','kind','seat','holder','ttl'],
  claim: ['id','at','seq','kind','seat','holder','holdId'],
  release: ['id','at','seq','kind','seat','holder','holdId'],
};
const compare = (a,b) => a.at - b.at || a.seq - b.seq;
function exactKeys(o, keys) {
  return o && typeof o === 'object' && !Array.isArray(o) &&
    Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
}

function audit(input) {
  if (!exactKeys(input,['asOf','seats','events']) || !tick(input.asOf)
      || !Array.isArray(input.seats) || !input.seats.length || input.seats.length > 100000
      || !Array.isArray(input.events) || input.events.length > 100000) {
    throw Error('expected asOf, 1–100000 seat IDs and at most 100000 events');
  }
  const seats = new Map();
  for (const seat of input.seats) {
    if (!validId(seat) || seats.has(seat)) throw Error('invalid or duplicate seat ID');
    seats.set(seat, {state: 'available'});
  }
  const unique = new Map(), positions = new Set(), evidence = [];
  let prev, reordered = 0, duplicates = 0;
  for (const [index, raw] of input.events.entries()) {
    const row = index + 1;
    const keys = typeof raw?.kind === 'string' && Object.hasOwn(fields, raw.kind) ? fields[raw.kind] : [];
    if (!keys.length || !exactKeys(raw, keys) || !validId(raw.id) || !validId(raw.seat)
        || !validId(raw.holder) || !tick(raw.at) || raw.at > input.asOf || !tick(raw.seq)
        || (raw.kind === 'hold' ? (!tick(raw.ttl) || !raw.ttl || !tick(raw.at + raw.ttl))
           : !validId(raw.holdId))) {
      throw Error(`invalid event at row ${row}`);
    }
    const e = Object.fromEntries(keys.map(k => [k, raw[k]]));
    const signature = JSON.stringify(e);
    if (unique.has(e.id)) {
      const original = unique.get(e.id);
      if (original.signature !== signature) throw Error(`conflicting ID ${e.id} at rows ${original.row} and ${row}`);
      duplicates++;
      evidence.push({row, id: e.id, action: 'duplicate_ignored', firstRow: original.row});
      continue;
    }
    const position = `${e.at}:${e.seq}`;
    if (positions.has(position)) throw Error(`ambiguous order at row ${row}: duplicate (at, seq) ${position}`);
    positions.add(position);
    if (prev && compare(prev, e) > 0) {
      reordered++;
      evidence.push({row, id: e.id, action: 'reordered', previousRow: prev.row});
    }
    prev = {...e,row};
    unique.set(e.id,{e, row, signature});
  }

  const prior = new Map();
  let rejected = 0;
  const expire = (seat, state, at) => {
    if (state.state !== 'held' || at < state.expiresAt) return state;
    prior.get(state.holdId).status = 'expired';
    evidence.push({at: state.expiresAt, seat, action: 'expired', holdId: state.holdId});
    const available = {state: 'available'};
    seats.set(seat, available);
    return available;
  };
  for (const {e,row} of [...unique.values()].sort((a,b) => compare(a.e,b.e))) {
    const result = {row,id:e.id,at:e.at,seq:e.seq,seat:e.seat,kind:e.kind};
    const saved = seats.get(e.seat);
    const current = saved && expire(e.seat, saved, e.at);
    let reason;
    if (!current) reason = 'unknown_seat';
    else if (e.kind === 'hold') {
      if (current.state !== 'available') {
        reason = current.state === 'held' ? 'seat_already_held' : 'seat_already_booked';
        result.blockingHoldId = current.holdId;
      } else {
        seats.set(e.seat,{state:'held', holdId:e.id, holder:e.holder, expiresAt:e.at+e.ttl});
        prior.set(e.id,{seat:e.seat, holder:e.holder, status:'held'});
      }
    } else {
      const expected = prior.get(e.holdId);
      if (!expected) reason = 'unknown_hold';
      else if (expected.seat !== e.seat || expected.holder !== e.holder) reason = 'hold_mismatch';
      else if (expected.status !== 'held') reason = `hold_${expected.status}`;
      else if (current.state !== 'held' || current.holdId !== e.holdId) reason = 'no_matching_active_hold';
      else {
        expected.status = e.kind === 'claim' ? 'claimed' : 'released';
        seats.set(e.seat,e.kind === 'claim'
          ? {state:'booked', holdId:e.holdId, holder:e.holder, bookingId:e.id}
          : {state:'available'});
      }
    }
    if (reason) {
      rejected++;
      evidence.push({...result, action:'rejected', reason});
    } else evidence.push({...result, action:'accepted'});
  }
  const final = [...seats].sort(([a],[b]) => a<b ? -1 : a>b ? 1 : 0).map(
    ([seat,state]) => ({seat, ...expire(seat,state,input.asOf)}),
  );
  return {asOf:input.asOf, summary:{received:input.events.length, replayed:unique.size, duplicates, reordered, rejected},
    seats:final, evidence};
}

try {
  if (process.argv.length !== 3) throw Error('usage: node audit.mjs <reservation-log.json>');
  const file = readFileSync(process.argv[2]);
  if (file.length > 25 * 1024 * 1024) throw Error('input exceeds 25 MiB');
  const result = audit(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(file)));
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  process.exitCode = result.summary.reordered || result.summary.rejected ? 1 : 0;
} catch (error) {
  console.error('seat-hold-lifecycle: '+error.message);
  process.exitCode = 2;
}
