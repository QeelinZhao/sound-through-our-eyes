// STOE · background integration of the cymbal shell (quadratic + cubic coupling), so a band's other stems
// are analysed at the same time on the main thread.
import { simCymbal } from './audio.js';
self.onmessage = async e => {
  const { C, strikes, F, id } = e.data;
  try {
    const r = await simCymbal(C, strikes, F); delete r.model;
    self.postMessage({ id, ok: true, r }, [r.amp.buffer, r.energy.buffer, r.share.buffer, r.deflection.buffer, r.total.buffer]);
  } catch (err) { self.postMessage({ id, ok: false, err: String(err && err.message || err) }); }
};
