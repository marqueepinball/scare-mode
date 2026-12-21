/* Scare Mode: shared connection helpers.
 * Every page joins a "room" (a short code). The TV display is the hub:
 * phones and the control page connect to it over WebRTC (PeerJS).
 * Signaling uses the free PeerJS cloud by default; video and heartbeat
 * then flow directly between devices on the venue network.
 */
const SM = (() => {
  const qs = new URLSearchParams(location.search);
  const room = (qs.get('room') || localStorage.getItem('sm-room') || 'marquee')
    .toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'marquee';
  try { localStorage.setItem('sm-room', room); } catch (e) {}

  // Optional self-hosted signaling server: ?server=host:port[:path][:secure]
  // Relay (TURN) servers for phones that can't reach the TV directly (e.g. Android Chrome).
  // Paste the ICE servers array from the TURN provider here.
  const TURN_SERVERS = [
    { urls: 'stun:stun.relay.metered.ca:80' },
    { urls: 'turn:global.relay.metered.ca:80', username: 'b6da8b5add71e6c906421fea', credential: 'FJlexxDMZ3zWHgjk' },
    { urls: 'turn:global.relay.metered.ca:80?transport=tcp', username: 'b6da8b5add71e6c906421fea', credential: 'FJlexxDMZ3zWHgjk' },
    { urls: 'turn:global.relay.metered.ca:443', username: 'b6da8b5add71e6c906421fea', credential: 'FJlexxDMZ3zWHgjk' },
    { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: 'b6da8b5add71e6c906421fea', credential: 'FJlexxDMZ3zWHgjk' },
  ];
  // Optional extra relay from the link: ?turn=turn:host:port|username|password
  function iceServers() {
    const list = [{ urls: 'stun:stun.l.google.com:19302' }, ...TURN_SERVERS];
    const t = qs.get('turn');
    if (t) { const [urls, username, credential] = t.split('|'); list.push({ urls, username, credential }); }
    return list;
  }

  function peerOptions() {
    const o = { debug: 1 };
    if (TURN_SERVERS.length || qs.get('turn')) o.config = { iceServers: iceServers() };
    const s = qs.get('server');
    if (s) {
      const [host, port, path, secure] = s.split(':');
      Object.assign(o, { host, port: Number(port || 443), path: path || '/', secure: secure !== 'insecure' });
    }
    return o;
  }

  const tvId = `scaremode-${room}-tv`;
  // Stream viewer (display.html?viewer=1, e.g. OBS for YouTube). Phones send it
  // their camera directly; the TV hub sends it the game state and heartbeat.
  const viewerId = `scaremode-${room}-viewer`;

  /* Video quality for phone cameras: ?q=low (default) | med | high */
  const Q = { low: [480, 360, 15, 350], med: [640, 480, 24, 700], high: [1280, 720, 30, 1500] };
  const quality = Q[qs.get('q')] ? qs.get('q') : 'low';
  const [qW, qH, qFps, qKbps] = Q[quality];
  function videoSize() { return { width: { ideal: qW }, height: { ideal: qH }, frameRate: { ideal: qFps, max: qFps } }; }

  /* Prefer H.264 so TV boxes can decode in hardware (VP8 is decoded in software). */
  function preferH264(sdp) {
    try {
      const L = sdp.split('\r\n');
      const mi = L.findIndex(l => l.startsWith('m=video'));
      if (mi < 0) return sdp;
      let end = L.findIndex((l, i) => i > mi && l.startsWith('m='));
      if (end < 0) end = L.length;
      const sec = L.slice(mi, end);
      const h264 = sec.filter(l => /^a=rtpmap:\d+ H264\//i.test(l)).map(l => l.match(/^a=rtpmap:(\d+)/)[1]);
      if (!h264.length) return sdp;
      // keep each H.264 payload's RTX partner right behind it
      const rtx = sec.filter(l => /^a=fmtp:\d+ apt=\d+/.test(l)).map(l => l.match(/^a=fmtp:(\d+) apt=(\d+)/));
      const first = [];
      h264.forEach(pt => { first.push(pt); rtx.filter(m => m[2] === pt).forEach(m => first.push(m[1])); });
      const parts = L[mi].split(' ');
      const pts = parts.slice(3);
      L[mi] = [...parts.slice(0, 3), ...first.filter(p => pts.includes(p)), ...pts.filter(p => !first.includes(p))].join(' ');
      return L.join('\r\n');
    } catch (e) { return sdp; }
  }

  /* Cap the camera's send bitrate/framerate once the call is up. */
  function capSender(call) {
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      const pc = call && call.peerConnection;
      const snd = pc && pc.getSenders && pc.getSenders().find(x => x.track && x.track.kind === 'video');
      if (snd) {
        clearInterval(t);
        try {
          const p = snd.getParameters();
          if (!p.encodings || !p.encodings.length) p.encodings = [{}];
          p.encodings[0].maxBitrate = qKbps * 1000;
          p.encodings[0].maxFramerate = qFps;
          snd.setParameters(p).catch(() => {});
        } catch (e) {}
      } else if (tries > 20) clearInterval(t);
    }, 500);
  }
  const rid = () => Math.random().toString(36).slice(2, 8);

  /* A phone/control "client": keeps a data link (and optional media call)
   * to the TV (or another target, e.g. the stream viewer) alive, reconnecting forever. */
  function client({ role, getStream, onMessage, onStatus, target = tvId, retryMs = 6000 }) {
    let peer = null, conn = null, call = null, lastSeen = 0, timer = null, connecting = false, tvCode = '';
    const status = s => onStatus && onStatus(s);

    function start() {
      peer = new Peer(`scaremode-${room}-${role}-${rid()}`, peerOptions());
      peer.on('open', () => { status('searching'); tick(); });
      peer.on('error', err => {
        if (err.type === 'peer-unavailable') { status('waiting for TV'); connecting = false; }
        else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) { status('offline'); }
        else console.warn(err.type, err);
      });
      peer.on('disconnected', () => { status('reconnecting'); setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 1500); });
      timer = setInterval(tick, 2000);
    }

    function alive() { return conn && conn.open && Date.now() - lastSeen < 7000; }

    function tick() {
      if (!peer || !peer.open) return;
      if (alive()) { send({ t: 'ping' }); return; }
      if (connecting && Date.now() - connecting < retryMs) return;
      teardown();
      connecting = Date.now();
      conn = peer.connect(target, { reliable: true, metadata: { role } });
      conn.on('open', () => {
        connecting = false; lastSeen = Date.now(); status('connected');
        send({ t: 'hello', role });
        const stream = getStream && getStream();
        if (stream) { call = peer.call(target, stream, { metadata: { role }, sdpTransform: preferH264 }); capSender(call); }
      });
      conn.on('data', d => {
        lastSeen = Date.now();
        if (d && d.tv && d.tv !== tvCode) { tvCode = d.tv; status('connected (TV code ' + tvCode + ')'); }
        if (d && d.t !== 'ping' && onMessage) onMessage(d);
      });
      conn.on('close', () => { tvCode = ''; status('searching'); });
      conn.on('error', () => {});
    }

    function teardown() {
      try { conn && conn.close(); } catch (e) {}
      try { call && call.close(); } catch (e) {}
      conn = null; call = null;
    }

    function send(msg) { if (conn && conn.open) { try { conn.send(msg); } catch (e) {} } }

    // Re-send the camera (e.g. after switching cameras)
    function restream() { teardown(); connecting = false; tick(); }

    start();
    return { send, restream, isConnected: alive };
  }

  /* Camera zoom: hardware zoom where the phone supports it (Chrome on Android),
   * otherwise a digital zoom that the TV applies to that camera's picture.
   * ?zoom=2 sets it from the link; a picker on the page changes it live. */
  function zoomControl({ role, getStream, link, preview, after, mirror }) {
    const key = 'sm-' + role + '-zoom';
    let z = parseFloat(qs.get('zoom') || localStorage.getItem(key) || '1') || 1;
    const sel = document.createElement('select');
    sel.id = 'zoomSel';
    [1, 1.5, 2, 2.5, 3].forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = 'Zoom ' + v + 'x'; sel.appendChild(o); });
    if (![1, 1.5, 2, 2.5, 3].includes(z)) { const o = document.createElement('option'); o.value = z; o.textContent = 'Zoom ' + z + 'x'; sel.appendChild(o); }
    sel.value = String(z);
    const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px'; row.appendChild(sel);
    after.parentNode.insertBefore(row, after.nextSibling);
    // clip the preview so a digital zoom shows what the TV will show
    const box = document.createElement('div');
    box.style.cssText = 'overflow:hidden;border-radius:8px;background:#000';
    preview.parentNode.insertBefore(box, preview); box.appendChild(preview);
    let digital = 1;
    async function apply() {
      digital = z;
      const stream = getStream && getStream();
      const t = stream && stream.getVideoTracks()[0];
      try {
        const caps = t && t.getCapabilities ? t.getCapabilities() : {};
        if (caps.zoom) {
          const hw = Math.max(caps.zoom.min, Math.min(caps.zoom.max, z));
          await t.applyConstraints({ advanced: [{ zoom: hw }] });
          digital = Math.max(1, z / hw);
        }
      } catch (e) {}
      preview.style.transform = `scale(${mirror ? -digital : digital}, ${digital})`;
      send();
    }
    function send() { link.send({ t: 'zoom', v: digital }); }
    sel.onchange = () => { z = parseFloat(sel.value) || 1; try { localStorage.setItem(key, String(z)); } catch (e) {} apply(); };
    return { apply, send };
  }

  /* Keep the phone screen on. */
  async function keepAwake() {
    let lock = null;
    async function get() { try { lock = await navigator.wakeLock.request('screen'); } catch (e) {} }
    if ('wakeLock' in navigator) {
      await get();
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') get(); });
    }
  }

  /* Camera phones: one link to the TV, plus a second one to the stream viewer
   * (only used while a viewer page is open). Messages and restreams go to both. */
  function cameraLinks({ role, getStream, onMessage, onStatus, onViewerStatus }) {
    const tv = client({ role, getStream, onMessage, onStatus });
    const viewer = client({ role, getStream, onStatus: onViewerStatus, target: viewerId, retryMs: 10000 });
    return {
      send(m) { tv.send(m); viewer.send(m); },
      restream() { tv.restream(); viewer.restream(); },
      isConnected: tv.isConnected,
    };
  }

/* Auto-find: in a dark arcade the lit playfield is the biggest bright area in the picture.
     Shrink the frame, keep the brighter pixels, take the biggest connected patch, then trim
     rows/columns that are mostly dark (side rails, glare). Only a starting point: adjust by hand. */
  function findPlayfield(src) {
    const SW = src.videoWidth || src.width, SH = src.videoHeight || src.height;
    const W = 120, H = Math.max(8, Math.round(W * SH / SW));
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, W, H);
    const px = g.getImageData(0, 0, W, H).data, N = W * H, lum = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const r = px[i * 4], gg = px[i * 4 + 1], b = px[i * 4 + 2];
      lum[i] = 0.5 * (0.299 * r + 0.587 * gg + 0.114 * b) + 0.5 * Math.max(r, gg, b); // colour counts as lit too
    }
    // Otsu threshold
    const hist = new Array(256).fill(0); for (let i = 0; i < N; i++) hist[Math.min(255, lum[i] | 0)]++;
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sB = 0, wB = 0, best = 0, th = 60;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += t * hist[t]; const d = sB / wB - (sum - sB) / wF, v = wB * wF * d * d; if (v > best) { best = v; th = t; } }
    let m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = lum[i] > th ? 1 : 0;
    // close small gaps (inserts, dark plastics): dilate twice, erode twice
    const morph = (a, dil) => { const o = new Uint8Array(N); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = dil ? 0 : 1; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; const q = X < 0 || Y < 0 || X >= W || Y >= H ? (dil ? 0 : 1) : a[Y * W + X]; if (dil ? q : !q) v = dil ? 1 : 0; } o[y * W + x] = v; } return o; };
    m = morph(morph(m, 1), 1); m = morph(morph(m, 0), 0);
    // biggest connected patch
    const lab = new Int32Array(N).fill(-1); let bestId = -1, bestN = 0; const stack = [];
    for (let i = 0; i < N; i++) {
      if (!m[i] || lab[i] >= 0) continue;
      let n = 0; stack.push(i); lab[i] = i;
      while (stack.length) { const j = stack.pop(); n++; const x = j % W, y = (j / W) | 0; [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= W || Y >= H) return; const k = Y * W + X; if (m[k] && lab[k] < 0) { lab[k] = i; stack.push(k); } }); }
      if (n > bestN) { bestN = n; bestId = i; }
    }
    if (bestN < N * 0.08) return null;
    // trim rows/columns where the patch covers less than a third of its own width/height
    const rows = new Array(H).fill(0), cols = new Array(W).fill(0);
    for (let i = 0; i < N; i++) if (lab[i] === bestId) { rows[(i / W) | 0]++; cols[i % W]++; }
    const span = (a, len) => { const mx = Math.max(...a); let s = 0, e = len - 1; while (s < e && a[s] < mx / 3) s++; while (e > s && a[e] < mx / 3) e--; return [s, e + 1]; };
    const [x1, x2] = span(cols, W), [y1, y2] = span(rows, H);
    const pad = 0.015, r = n => Math.round(n * 1000) / 1000;
    const x = Math.max(0, x1 / W - pad), y = Math.max(0, y1 / H - pad), w = Math.min(1, x2 / W + pad) - x, h = Math.min(1, y2 / H + pad) - y;
    if (w < 0.15 || h < 0.15) return null;
    return { x: r(x), y: r(y), w: r(w), h: r(h), ar: r(SW / SH) };
  }

  function link(page) {
    const p = new URLSearchParams(location.search); p.set('room', room);
    return `${page}?${p.toString()}`;
  }

  return { room, tvId, viewerId, peerOptions, client, cameraLinks, keepAwake, link, qs, zoomControl, videoSize, preferH264, quality, findPlayfield };
})();
