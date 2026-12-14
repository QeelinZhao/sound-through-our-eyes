// STOE · 现场同步: one device leads, every other phone or screen that opens the same page follows it — the same piece,
// the same world, the same moment. Made for a hall where the music comes from the speakers and the audience watches
// on their own phones (followers are muted by default), or for several screens around a stage.
//
// Transport: the page's shared room when it runs inside Claude (messages reach whoever has the page open right now;
// nothing is stored), else a BroadcastChannel (other tabs of this browser — for trying it out). The leader sends its
// state once a second and at every change: which piece, which world, playing or not, and the position at a wall-clock
// time. A follower aims at   position + (its own clock − that time)   and only jumps when it is more than 0.12 s off
// (phones keep their clocks to network time within a few tens of milliseconds). Only the built-in soundtracks and
// programs can be followed: music a leader imported exists only on that device.

const TOPIC = 'stoe-sync', SEND_EVERY = 1000, DRIFT = 0.12, LOST_AFTER = 4500;

async function openTransport() {
  let inClaude = false;
  try {
    if (window.claude && typeof window.claude.use === 'function') {
      inClaude = true;
      const room = await window.claude.use('room');
      if (room) return { kind: 'room', emit: d => room.emit(TOPIC, d), on: f => room.on(TOPIC, f),
        presence: p => { try { room.presence(p); } catch {} }, peers: f => { try { room.onPeers(f); } catch {} }, close: () => { try { room.presence({}); } catch {} } };
    }
  } catch {}
  if ('BroadcastChannel' in window) {
    const bc = new BroadcastChannel(TOPIC), fs = [];
    bc.onmessage = e => { for (const f of fs) f(e.data); };
    return { kind: inClaude ? 'noroom' : 'local', emit: d => bc.postMessage(d), on: f => fs.push(f), presence: () => {}, peers: () => {}, close: () => bc.close() };
  }
  return null;
}

// app: { state() → {song, scene, playing, pos, name}, follow(msg, target) , onStatus(text, mode) }
export function createSync(app) {
  const me = Math.random().toString(36).slice(2, 10);
  let T = null, mode = null, timer = 0, leader = null, lastMsg = 0, peers = 0, watch = 0;
  const status = (text) => app.onStatus && app.onStatus(text, mode, peers);
  const send = async () => {
    if (mode !== 'lead' || !T) return;
    const s = app.state();
    try { await T.emit({ v: 1, from: me, ...s, at: Date.now() }); }
    catch (e) { stop(); app.onStatus && app.onStatus(/not_granted|not_writer|admin|denied/i.test(String(e && (e.code || e.message))) ? '只有这个页面的编辑者可以当主控；可以选「跟随」' : '同步发送失败：' + (e && (e.code || e.message) || e), null, 0); }
  };
  const onMsg = msg => {
    if (mode !== 'follow' || !msg || msg.v !== 1 || msg.from === me) return;
    if (leader && msg.from !== leader && Date.now() - lastMsg < LOST_AFTER) return;   // keep the leader we have while it is alive
    leader = msg.from; lastMsg = Date.now();
    const target = msg.pos + (msg.playing ? Math.max(0, (Date.now() - msg.at) / 1000) : 0);
    app.follow(msg, target, DRIFT);
  };
  async function start(m) {
    stop(true);
    T = await openTransport();
    if (!T) { app.onStatus && app.onStatus('这个浏览器不支持同步', null, 0); return false; }
    mode = m; leader = null; lastMsg = 0; peers = 0;
    T.on(onMsg);
    T.presence({ role: m });
    T.peers(list => {
      const arr = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
      const role = p => (p && (p.presence || p.state || p.data || p) || {}).role;
      peers = arr.filter(p => p && !p.self && !p.you && !p.isSelf && role(p) === 'follow').length; status(); });
    if (m === 'lead') { clearInterval(timer); timer = setInterval(send, SEND_EVERY); send(); }
    else { clearInterval(watch); watch = setInterval(() => { if (mode === 'follow') status(); }, 1500); }
    status();
    return true;
  }
  function stop(quiet) {
    clearInterval(timer); clearInterval(watch); timer = watch = 0;
    if (T) { try { T.close(); } catch {} } T = null;
    const was = mode; mode = null; leader = null;
    if (!quiet && was) app.onStatus && app.onStatus('', null, 0);
  }
  return {
    start, stop, poke: send,                         // poke: the leader changed something — tell the room now
    get mode() { return mode; }, get kind() { return T ? T.kind : null; },
    get linked() { return mode === 'follow' && Date.now() - lastMsg < LOST_AFTER; },
  };
}
