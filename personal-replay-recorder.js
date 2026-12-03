import {appendPersonalReplay, personalReplayKey} from './personal-replay.js';

// Keep the same queue when a reader reconnects, so a slow draft write cannot
// replace the result. Every operation is bound to the owner at receipt time.
export function createPersonalReplayRecorder(library, getOwner, warn = () => {}) {
  const active = new Map();
  const pending = new Set();
  function accept(owner, receipt) {
    if (!owner || owner !== getOwner() || !receipt?.game) return;
    const view = personalReplayKey(receipt);
    if (!view) return;
    const key = owner + '/' + view;
    let entry = active.get(key);
    if (!entry) {
      entry = {loaded:false, record:null, job:Promise.resolve(), warned:false};
      active.set(key,entry);
      for (const [old,e] of active) if (old !== key && !pending.has(e.job)) active.delete(old);
    }
    const received = Date.now();
    const warning = () => {
      if (!entry.warned && owner === getOwner()) { entry.warned = true; warn(); }
    };
    const job = entry.job.then(async () => {
      if (!entry.loaded) {
        entry.record = await library.get(owner,receipt.handId,receipt.seat);
        entry.loaded = true;
      }
      const next = appendPersonalReplay(entry.record,receipt,received);
      if (!next || next === entry.record) return;
      const saved = await library.save(owner,next);
      entry.record = next;
      if (!saved?.persisted) warning();
    }).catch(warning);
    entry.job = job;
    pending.add(job);
    job.then(() => pending.delete(job));
    return job;
  }
  return {accept, flush:() => Promise.all([...pending]),
    forget:() => active.clear()};
}
