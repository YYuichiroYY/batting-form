/* バッティングフォーム見直しアプリ */
'use strict';

/* ============================================================
 * ストレージアダプタ
 * Electron上では preload の battingApi(ドキュメントフォルダ保存)。
 * スマホ/ブラウザでは IndexedDB に動画ごと永続保存する。
 * ============================================================ */
const isElectron = !!window.battingApi;

/* --- IndexedDB ヘルパー --- */
let idbDbPromise = null;
function idbDb() {
  if (!idbDbPromise) {
    idbDbPromise = new Promise((res, rej) => {
      const req = indexedDB.open('batting-form', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
      };
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }
  return idbDbPromise;
}
function idbReq(r) {
  return new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(store, key) { const d = await idbDb(); return idbReq(d.transaction(store).objectStore(store).get(key)); }
async function idbGetAll(store) { const d = await idbDb(); return idbReq(d.transaction(store).objectStore(store).getAll()); }
async function idbPut(store, val, key) { const d = await idbDb(); return idbReq(d.transaction(store, 'readwrite').objectStore(store).put(val, key)); }
async function idbDel(store, key) { const d = await idbDb(); return idbReq(d.transaction(store, 'readwrite').objectStore(store).delete(key)); }

const urlCache = new Map();
async function idbUrl(id) {
  if (!urlCache.has(id)) {
    const blob = await idbGet('files', id);
    if (!blob) return '';
    urlCache.set(id, URL.createObjectURL(blob));
  }
  return urlCache.get(id);
}

const ALLOWED_PATCH = ['label', 'fps', 'markers', 'thumb', 'recordedAt'];

const adapter = isElectron ? {
  list: () => window.battingApi.list(),
  importVideos: () => window.battingApi.importVideos(),
  update: (id, patch) => window.battingApi.update(id, patch),
  remove: (id) => window.battingApi.remove(id),
  openFolder: () => window.battingApi.openFolder()
} : {
  list: async () => {
    const metas = await idbGetAll('meta');
    metas.sort((a, b) => a.addedAt - b.addedAt);
    const out = [];
    for (const m of metas) {
      out.push({ ...m, url: await idbUrl(m.id), exists: true });
    }
    return out;
  },
  importVideos: () => new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.multiple = true;
    input.onchange = async () => {
      // 端末に「このデータは消さないで」とお願いする(iPhone対策)
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
      const added = [];
      for (const f of input.files) {
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        const meta = {
          id,
          label: f.name.replace(/\.[^.]+$/, ''),
          addedAt: Date.now(),
          recordedAt: f.lastModified || Date.now(),
          fps: 30,
          markers: {},
          thumb: null
        };
        try {
          await idbPut('files', f, id);
          await idbPut('meta', meta);
        } catch (err) {
          toast('保存にしっぱいしました(容量不足かも)');
          break;
        }
        urlCache.set(id, URL.createObjectURL(f));
        added.push({ ...meta, url: urlCache.get(id), exists: true });
      }
      resolve(added);
    };
    input.oncancel = () => resolve([]);
    input.click();
  }),
  update: async (id, patch) => {
    const m = await idbGet('meta', id);
    if (!m) return null;
    for (const k of ALLOWED_PATCH) {
      if (k in patch) m[k] = patch[k];
    }
    await idbPut('meta', m);
    return m;
  },
  remove: async (id) => {
    await idbDel('meta', id);
    await idbDel('files', id);
    if (urlCache.has(id)) {
      URL.revokeObjectURL(urlCache.get(id));
      urlCache.delete(id);
    }
    return true;
  },
  openFolder: async () => {
    try {
      const est = await navigator.storage.estimate();
      toast(`動画はこの端末の中に保存されています (約${Math.round((est.usage || 0) / 1048576)}MB使用中)`);
    } catch (e) {
      toast('動画はこの端末の中に保存されています');
    }
  }
};

/* ============================================================ */
const $ = (id) => document.getElementById(id);

const MARKERS = [
  { key: 'kamae', label: '構え' },
  { key: 'top', label: 'トップ' },
  { key: 'impact', label: 'インパクト' }
];

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  t.style.opacity = '1';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    t.style.opacity = '0';
    setTimeout(() => t.classList.add('hidden'), 300);
  }, 2200);
}

function fmtTime(t) {
  if (!isFinite(t)) t = 0;
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

function fmtDate(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* シークバー用: 一度おしたら、指が画面のどこへ動いてもバー操作をつづける。
 * 横方向(clientX)だけを読むので、指が上下にずれても大丈夫。 */
function attachScrub(wrap, opts) {
  wrap.addEventListener('pointerdown', (e) => {
    if (opts.enabled && !opts.enabled()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const calc = (ev) => {
      const r = wrap.getBoundingClientRect();
      const max = opts.getMax() || 0;
      return clamp((ev.clientX - r.left) / r.width, 0, 1) * max;
    };
    if (opts.onStart) opts.onStart();
    opts.onScrub(calc(e));
    const move = (ev) => opts.onScrub(calc(ev));
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (opts.onEnd) opts.onEnd(calc(ev));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
}

/* ============================================================
 * Player: 動画1本ぶんの再生・ズーム・マーカー
 * ============================================================ */
class Player {
  constructor(holder, opts = {}) {
    this.opts = opts;
    this.entry = null;
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.scrubbing = false;

    holder.innerHTML = `
      <div class="player">
        <div class="viewport">
          <div class="layer">
            <video preload="auto" muted></video>
          </div>
          <div class="p-title">動画がえらばれていません</div>
          <div class="viewport-empty">上のリストから動画をえらんでね</div>
          <div class="zoom-label hidden"></div>
        </div>
        <div class="seek-row">
          <div class="seek-wrap">
            <input type="range" class="seek" min="0" max="0" step="0.001" value="0">
            <div class="marks"></div>
          </div>
          <span class="time-label t-label">0:00.000 / 0:00.000</span>
          <button class="big-btn b-gear" title="そうさボタンを出す/かくす">⚙</button>
        </div>
        <div class="ctrl-row">
          <button class="big-btn b-back">◀ コマ戻し</button>
          <button class="big-btn primary b-play">▶ さいせい</button>
          <button class="big-btn b-fwd">コマ送り ▶</button>
          <label>はやさ:
            <select class="s-speed">
              <option value="0.1">0.1倍</option>
              <option value="0.25">0.25倍</option>
              <option value="0.5" selected>0.5倍</option>
              <option value="0.75">0.75倍</option>
              <option value="1">1倍</option>
            </select>
          </label>
          <label>fps:
            <select class="s-fps">
              <option value="30">30</option>
              <option value="60">60</option>
              <option value="120">120</option>
              <option value="240">240</option>
            </select>
          </label>
          <span class="sep"></span>
          <button class="big-btn b-zout">🔍−</button>
          <button class="big-btn b-zin">🔍＋</button>
          <button class="big-btn b-zreset">もとの大きさ</button>
          <button class="big-btn b-mirror">🔁 左右反転</button>
          <button class="big-btn b-mute">🔇 音</button>
          <span class="sep"></span>
          <span class="row-label">📍マーカー:</span>
          <button class="big-btn mk-btn mk-kamae b-mk" data-mk="kamae">構え<span class="mk-time">--</span></button>
          <button class="big-btn mk-btn mk-top b-mk" data-mk="top">トップ<span class="mk-time">--</span></button>
          <button class="big-btn mk-btn mk-impact b-mk" data-mk="impact">インパクト<span class="mk-time">--</span></button>
        </div>
      </div>`;

    const q = (sel) => holder.querySelector(sel);
    this.root = q('.player');
    this.titleEl = q('.p-title');
    this.viewport = q('.viewport');
    this.layer = q('.layer');
    this.video = q('video');
    this.emptyEl = q('.viewport-empty');
    this.zoomLabel = q('.zoom-label');
    this.seek = q('.seek');
    this.marksEl = q('.marks');
    this.timeLabel = q('.t-label');
    this.playBtn = q('.b-play');
    this.speedSel = q('.s-speed');
    this.fpsSel = q('.s-fps');
    this.mirrorBtn = q('.b-mirror');
    this.muteBtn = q('.b-mute');

    /* --- 再生まわり --- */
    this.playBtn.addEventListener('click', () => this.toggle());
    q('.b-back').addEventListener('click', () => this.step(-1));
    q('.b-fwd').addEventListener('click', () => this.step(1));
    this.speedSel.addEventListener('change', () => {
      this.video.playbackRate = parseFloat(this.speedSel.value);
      if (this.opts.onSpeedChange) this.opts.onSpeedChange(this);
    });
    this.fpsSel.addEventListener('change', () => {
      if (!this.entry) return;
      this.entry.fps = parseInt(this.fpsSel.value, 10);
      adapter.update(this.entry.id, { fps: this.entry.fps });
      if (this.opts.onMetaChange) this.opts.onMetaChange(this.entry);
    });

    this.video.addEventListener('play', () => { this.playBtn.textContent = '⏸ とめる'; });
    this.video.addEventListener('pause', () => { this.playBtn.textContent = '▶ さいせい'; });
    this.video.addEventListener('loadedmetadata', () => {
      this.seek.max = this.video.duration;
      if (this.opts.onLoaded) this.opts.onLoaded(this);
    });

    /* --- シーク(指がバーから離れてもドラッグ継続、動画はリアルタイム追従) --- */
    this.seekWrap = q('.seek-wrap');
    attachScrub(this.seekWrap, {
      enabled: () => !!this.entry,
      getMax: () => this.duration,
      onStart: () => { this.scrubbing = true; this.video.pause(); },
      onScrub: (t) => {
        this.seek.value = t;
        this.requestScrub(t);
        if (this.opts.onScrub) this.opts.onScrub(this);
      },
      onEnd: (t) => {
        this.scrubbing = false;
        this.seekTo(t);
        if (this.opts.onScrub) this.opts.onScrub(this);
      }
    });
    this.video.addEventListener('seeked', () => this.flushSeek());
    q('.b-gear').addEventListener('click', () => this.root.classList.toggle('show-ctrl'));

    /* --- ズーム/パン --- */
    q('.b-zin').addEventListener('click', () => this.zoomAtCenter(1.3));
    q('.b-zout').addEventListener('click', () => this.zoomAtCenter(1 / 1.3));
    q('.b-zreset').addEventListener('click', () => this.resetZoom());

    this.viewport.addEventListener('wheel', (e) => {
      if (!this.entry) return;
      e.preventDefault();
      const rect = this.viewport.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    /* 1本指(マウス)ドラッグで移動、スマホは2本指ピンチで拡大縮小 */
    this.pointers = new Map();
    this.viewport.addEventListener('pointerdown', (e) => {
      if (!this.entry) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      try { this.viewport.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 1) this.viewport.classList.add('panning');
    });
    this.viewport.addEventListener('pointermove', (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      const prev = [...this.pointers.values()];
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const cur = [...this.pointers.values()];
      if (cur.length === 1) {
        this.tx += cur[0].x - prev[0].x;
        this.ty += cur[0].y - prev[0].y;
        this.applyTransform();
      } else {
        const rect = this.viewport.getBoundingClientRect();
        const pd = Math.hypot(prev[0].x - prev[1].x, prev[0].y - prev[1].y);
        const cd = Math.hypot(cur[0].x - cur[1].x, cur[0].y - cur[1].y);
        const cmx = (cur[0].x + cur[1].x) / 2 - rect.left;
        const cmy = (cur[0].y + cur[1].y) / 2 - rect.top;
        const pmx = (prev[0].x + prev[1].x) / 2 - rect.left;
        const pmy = (prev[0].y + prev[1].y) / 2 - rect.top;
        this.tx += cmx - pmx;
        this.ty += cmy - pmy;
        if (pd > 0) this.zoomAt(cd / pd, cmx, cmy);
        else this.applyTransform();
      }
    });
    const endPointer = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size === 0) this.viewport.classList.remove('panning');
    };
    this.viewport.addEventListener('pointerup', endPointer);
    this.viewport.addEventListener('pointercancel', endPointer);

    /* --- 反転/音 --- */
    this.mirrorBtn.addEventListener('click', () => {
      this.video.classList.toggle('mirrored');
      this.mirrorBtn.classList.toggle('toggled');
    });
    this.muteBtn.addEventListener('click', () => {
      this.video.muted = !this.video.muted;
      this.muteBtn.textContent = this.video.muted ? '🔇 音' : '🔊 音';
      this.muteBtn.classList.toggle('toggled', !this.video.muted);
    });

    /* --- マーカー --- */
    holder.querySelectorAll('.b-mk').forEach(btn => {
      btn.addEventListener('click', () => this.setMarker(btn.dataset.mk));
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.clearMarker(btn.dataset.mk);
      });
    });

    /* 表示更新は100msごとで十分(動画デコードを優先して軽くする) */
    this.uiTimer = setInterval(() => this.tick(), 100);
  }

  get fps() { return this.entry ? (this.entry.fps || 30) : 30; }
  get time() { return this.video.currentTime; }
  get duration() { return this.video.duration || 0; }
  get isPlaying() { return this.entry && !this.video.paused && !this.video.ended; }

  load(entry) {
    this.entry = entry;
    this.video.src = entry.url;
    this.video.playbackRate = parseFloat(this.speedSel.value);
    this.titleEl.textContent = '🎥 ' + entry.label;
    this.emptyEl.classList.add('hidden');
    this.fpsSel.value = String(entry.fps || 30);
    this.resetZoom();
    this.renderMarks();
  }

  toggle() {
    if (!this.entry) return;
    if (this.video.paused || this.video.ended) this.video.play();
    else this.video.pause();
  }

  seekTo(t) {
    if (!this.entry) return;
    this.pendingSeek = null;
    this.video.currentTime = clamp(t, 0, this.duration || 0);
  }

  /* ドラッグ中のシーク: 前のシークが終わってから最新の位置だけを反映する
   * (シーク要求を渋滞させないことで、動画がリアルタイムに追従する) */
  requestScrub(t) {
    if (!this.entry) return;
    this.pendingSeek = clamp(t, 0, this.duration || 0);
    if (!this.video.seeking) this.flushSeek();
  }

  flushSeek() {
    if (this.pendingSeek == null) return;
    const t = this.pendingSeek;
    this.pendingSeek = null;
    if (this.video.fastSeek) this.video.fastSeek(t);
    else this.video.currentTime = t;
  }

  step(n) {
    if (!this.entry) return;
    this.video.pause();
    this.seekTo(this.time + n / this.fps);
  }

  tick() {
    if (!this.entry) return;
    if (!this.scrubbing) this.seek.value = this.time;
    const frame = Math.round(this.time * this.fps);
    this.timeLabel.textContent = `${fmtTime(this.time)} / ${fmtTime(this.duration)}  (${frame}コマ)`;
  }

  /* ---------- マーカー ---------- */
  setMarker(key) {
    if (!this.entry) return;
    this.entry.markers = this.entry.markers || {};
    this.entry.markers[key] = this.time;
    adapter.update(this.entry.id, { markers: this.entry.markers });
    this.renderMarks();
    const def = MARKERS.find(m => m.key === key);
    toast(`「${def.label}」を ${fmtTime(this.time)} にセットしたよ (けすときは右クリック)`);
    if (this.opts.onMetaChange) this.opts.onMetaChange(this.entry);
  }

  clearMarker(key) {
    if (!this.entry || !this.entry.markers || !(key in this.entry.markers)) return;
    delete this.entry.markers[key];
    adapter.update(this.entry.id, { markers: this.entry.markers });
    this.renderMarks();
    if (this.opts.onMetaChange) this.opts.onMetaChange(this.entry);
  }

  renderMarks() {
    this.marksEl.innerHTML = '';
    this.root.querySelectorAll('.b-mk').forEach(btn => {
      const t = this.entry && this.entry.markers ? this.entry.markers[btn.dataset.mk] : undefined;
      btn.querySelector('.mk-time').textContent = (t !== undefined) ? fmtTime(t) : '--';
    });
    if (!this.entry || !this.entry.markers) return;
    for (const m of MARKERS) {
      const t = this.entry.markers[m.key];
      if (t === undefined) continue;
      const tick = document.createElement('div');
      tick.className = 'mark-tick ' + m.key;
      tick.title = `${m.label} ${fmtTime(t)} (クリックでジャンプ)`;
      const setPos = () => {
        const d = this.duration || 1;
        tick.style.left = `${(t / d) * 100}%`;
      };
      if (this.duration) setPos();
      else this.video.addEventListener('loadedmetadata', setPos, { once: true });
      tick.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        this.video.pause();
        this.seekTo(t);
        if (this.opts.onScrub) this.opts.onScrub(this);
      });
      this.marksEl.appendChild(tick);
    }
  }

  /* ---------- ズーム / パン ---------- */
  applyTransform() {
    this.layer.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    this.zoomLabel.textContent = `×${this.scale.toFixed(1)}`;
    this.zoomLabel.classList.toggle('hidden', this.scale === 1);
  }

  zoomAt(factor, cx, cy) {
    const ns = clamp(this.scale * factor, 1, 10);
    const r = ns / this.scale;
    this.tx = cx - (cx - this.tx) * r;
    this.ty = cy - (cy - this.ty) * r;
    this.scale = ns;
    if (this.scale === 1) { this.tx = 0; this.ty = 0; }
    this.applyTransform();
  }

  zoomAtCenter(factor) {
    if (!this.entry) return;
    this.zoomAt(factor, this.viewport.clientWidth / 2, this.viewport.clientHeight / 2);
  }

  resetZoom() {
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.applyTransform();
  }
}

/* ============================================================
 * 画面切り替え
 * 見えていない画面の動画は止めて、表示中の動画に処理を集中させる
 * ============================================================ */
const screens = {
  library: { tab: $('tabLibrary'), el: $('screenLibrary') },
  single: { tab: $('tabSingle'), el: $('screenSingle') },
  compare: { tab: $('tabCompare'), el: $('screenCompare') }
};
let currentScreen = 'library';

function showScreen(name) {
  if (name !== 'single' && typeof singlePlayer !== 'undefined') {
    singlePlayer.video.pause();
  }
  if (name !== 'compare' && typeof compare !== 'undefined') {
    compare.pauseBoth();
  }
  currentScreen = name;
  for (const [key, s] of Object.entries(screens)) {
    s.tab.classList.toggle('active', key === name);
    s.el.classList.toggle('hidden', key !== name);
  }
}
screens.library.tab.addEventListener('click', () => showScreen('library'));
screens.single.tab.addEventListener('click', () => showScreen('single'));
screens.compare.tab.addEventListener('click', () => showScreen('compare'));

/* ============================================================
 * ライブラリ
 * ============================================================ */
let entries = [];

const singlePlayer = new Player($('singleHolder'), {
  onMetaChange: () => renderLibrary()
});

async function refreshList() {
  entries = await adapter.list();
  renderLibrary();
  renderSelects();
}

function renderSelects() {
  for (const sel of [$('singleSelect'), $('compareSelectL'), $('compareSelectR')]) {
    const prev = sel.value;
    sel.innerHTML = '<option value="">(えらんでね)</option>' +
      entries.map(e => `<option value="${e.id}">${escapeHtml(e.label)}</option>`).join('');
    if (entries.some(e => e.id === prev)) sel.value = prev;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function markerStatus(e) {
  return MARKERS.map(m =>
    `${m.label}${e.markers && e.markers[m.key] !== undefined ? '✅' : '⬜'}`
  ).join(' ');
}

function renderLibrary() {
  const grid = $('libGrid');
  grid.innerHTML = '';
  $('libEmpty').classList.toggle('hidden', entries.length > 0);

  for (const e of entries) {
    const card = document.createElement('div');
    card.className = 'lib-card';
    card.innerHTML = `
      <div class="lib-thumb" ${e.thumb ? `style="background-image:url('${e.thumb}')"` : ''}>${e.thumb ? '' : '🎥'}</div>
      <div class="lib-body">
        <input class="lib-label" value="${escapeHtml(e.label)}" title="クリックして名前をかえられるよ">
        <div class="lib-date">📅 ${fmtDate(e.recordedAt || e.addedAt)}</div>
        <div class="lib-markers">${markerStatus(e)}</div>
        <div class="lib-actions">
          <button class="big-btn a-single">🎬 1画面でみる</button>
          <button class="big-btn a-left">🟦 左にセット</button>
          <button class="big-btn a-right">🟥 右にセット</button>
          <button class="big-btn danger a-del">🗑 けす</button>
        </div>
      </div>`;

    card.querySelector('.lib-label').addEventListener('change', (ev) => {
      e.label = ev.target.value.trim() || e.label;
      ev.target.value = e.label;
      adapter.update(e.id, { label: e.label });
      renderSelects();
    });
    card.querySelector('.a-single').addEventListener('click', () => {
      $('singleSelect').value = e.id;
      singlePlayer.load(e);
      showScreen('single');
    });
    card.querySelector('.a-left').addEventListener('click', () => {
      $('compareSelectL').value = e.id;
      compare.loadSide('L', e);
      showScreen('compare');
    });
    card.querySelector('.a-right').addEventListener('click', () => {
      $('compareSelectR').value = e.id;
      compare.loadSide('R', e);
      showScreen('compare');
    });
    card.querySelector('.a-del').addEventListener('click', async () => {
      if (!confirm(`「${e.label}」をけしますか?\n(ファイルはごみ箱にいきます)`)) return;
      await adapter.remove(e.id);
      await refreshList();
      toast('けしました');
    });

    grid.appendChild(card);
    if (!e.thumb && e.exists !== false) queueThumb(e, card);
  }
}

/* サムネイル生成(順番に処理) */
const thumbQueue = [];
let thumbBusy = false;

function queueThumb(entry, card) {
  thumbQueue.push({ entry, card });
  processThumbQueue();
}

async function processThumbQueue() {
  if (thumbBusy || thumbQueue.length === 0) return;
  thumbBusy = true;
  const { entry, card } = thumbQueue.shift();
  try {
    const thumb = await makeThumb(entry);
    if (thumb) {
      entry.thumb = thumb;
      adapter.update(entry.id, { thumb });
      const el = card.querySelector('.lib-thumb');
      if (el) { el.style.backgroundImage = `url('${thumb}')`; el.textContent = ''; }
    }
  } catch (err) { /* サムネ失敗は無視 */ }
  thumbBusy = false;
  processThumbQueue();
}

function makeThumb(entry) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = entry.url;
    const fail = setTimeout(() => resolve(null), 10000);
    v.addEventListener('loadedmetadata', () => {
      const t = (entry.markers && entry.markers.impact !== undefined)
        ? entry.markers.impact : Math.min(0.5, v.duration * 0.3);
      v.currentTime = t;
    });
    v.addEventListener('seeked', () => {
      clearTimeout(fail);
      const c = document.createElement('canvas');
      const w = 320;
      const h = Math.round(w * v.videoHeight / v.videoWidth) || 180;
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(v, 0, 0, w, h);
      resolve(c.toDataURL('image/jpeg', 0.6));
      v.src = '';
    }, { once: true });
    v.addEventListener('error', () => { clearTimeout(fail); resolve(null); }, { once: true });
  });
}

$('btnImport').addEventListener('click', async () => {
  const added = await adapter.importVideos();
  if (added.length > 0) {
    await refreshList();
    toast(`${added.length}本の動画を追加したよ!`);
  }
});
$('btnOpenFolder').addEventListener('click', () => adapter.openFolder());

$('singleSelect').addEventListener('change', () => {
  const e = entries.find(x => x.id === $('singleSelect').value);
  if (e) singlePlayer.load(e);
});

/* ============================================================
 * 左右比較
 * ============================================================ */
class Compare {
  constructor() {
    /* 左の時刻aLと右の時刻aRを「同じしゅんかん」として対応づける基準点(アンカー)。
     * 左右の再生速度がちがっても tR = aR + (tL - aL) × (右速度/左速度) で追従する。
     * (お手本がもともとスロー録画のときは右だけ1倍などにできる) */
    this.aL = 0;
    this.aR = 0;
    this.masterPlaying = false;
    this.masterScrubbing = false;

    this.playerL = new Player($('compareHolderL'), {
      onMetaChange: () => renderLibrary(),
      onLoaded: (p) => { $('masterSeek').max = p.duration; },
      onScrub: () => this.followFromLeft(),
      onSpeedChange: () => this.onSpeedChange()
    });
    this.playerR = new Player($('compareHolderR'), {
      onMetaChange: () => renderLibrary(),
      onSpeedChange: () => this.onSpeedChange()
    });

    $('masterPlay').addEventListener('click', () => this.toggleMaster());
    $('masterSpeed').addEventListener('change', () => {
      // まとめて両方を変更(そのあと左右べつべつに変えてもOK)
      this.playerL.speedSel.value = $('masterSpeed').value;
      this.playerR.speedSel.value = $('masterSpeed').value;
      this.onSpeedChange();
    });
    $('masterStepBack').addEventListener('click', () => this.stepBoth(-1));
    $('masterStepFwd').addEventListener('click', () => this.stepBoth(1));

    attachScrub(document.querySelector('.master-seek-wrap'), {
      enabled: () => !!this.playerL.entry,
      getMax: () => this.playerL.duration,
      onStart: () => { this.masterScrubbing = true; this.pauseBoth(); },
      onScrub: (t) => {
        $('masterSeek').value = t;
        this.playerL.requestScrub(t);
        if (this.playerR.entry) this.playerR.requestScrub(this.mapped(t));
      },
      onEnd: (t) => { this.masterScrubbing = false; this.seekBoth(t); }
    });

    $('offsetBack').addEventListener('click', () => this.nudgeOffset(-1));
    $('offsetFwd').addEventListener('click', () => this.nudgeOffset(1));
    $('offsetReset').addEventListener('click', () => {
      if (!this.ready()) return;
      this.aL = this.playerL.time;
      this.aR = this.playerL.time;
      this.playerR.seekTo(this.mapped(this.playerL.time));
      this.updateOffsetLabel();
    });

    $('alignKamae').addEventListener('click', () => this.alignBy('kamae'));
    $('alignTop').addEventListener('click', () => this.alignBy('top'));
    $('alignImpact').addEventListener('click', () => this.alignBy('impact'));

    $('overlayCheck').addEventListener('change', () => this.setOverlay($('overlayCheck').checked));
    $('overlayOpacity').addEventListener('input', () => {
      this.playerR.viewport.style.opacity = $('overlayOpacity').value / 100;
    });

    /* 同期チェック。再生中のシークは映像が止まるほど重いので、
     * 原則シークせず再生速度をわずかに変えて追いつかせる。 */
    setInterval(() => this.syncTick(), 300);
  }

  ready() { return this.playerL.entry && this.playerR.entry; }

  rateL() { return parseFloat(this.playerL.speedSel.value); }
  rateR() { return parseFloat(this.playerR.speedSel.value); }
  k() { return this.rateR() / this.rateL(); }
  mapped(tL) { return this.aR + (tL - this.aL) * this.k(); }

  onSpeedChange() {
    // 速度をかえた瞬間の位置を新しい基準にして、ズレを持ちこさない
    if (this.ready()) {
      this.aL = this.playerL.time;
      this.aR = this.playerR.time;
    }
    this.playerL.video.playbackRate = this.rateL();
    this.playerR.video.playbackRate = this.rateR();
  }

  syncTick() {
    if (this.playerL.entry && !this.masterScrubbing) {
      $('masterSeek').value = this.playerL.time;
      $('masterTime').textContent = fmtTime(this.playerL.time);
    }
    if (!this.masterPlaying || !this.ready()) return;
    if (this.playerL.video.paused || this.playerL.video.ended || this.playerR.video.ended) {
      this.pauseBoth();
      return;
    }
    const base = this.rateR();
    const drift = this.playerR.time - this.mapped(this.playerL.time); // +なら右が先行
    if (Math.abs(drift) > 0.3) {
      // 大きくズレたときだけシークで戻す
      this.playerR.video.currentTime = clamp(this.mapped(this.playerL.time), 0, this.playerR.duration);
      this.playerR.video.playbackRate = base;
    } else if (Math.abs(drift) > 0.02) {
      // 速度を1割だけ変えて、やんわり追いつかせる
      this.playerR.video.playbackRate = base * (drift > 0 ? 0.9 : 1.1);
    } else {
      this.playerR.video.playbackRate = base;
    }
  }

  loadSide(side, entry) {
    (side === 'L' ? this.playerL : this.playerR).load(entry);
    this.aL = 0;
    this.aR = 0;
    this.pauseBoth();
    this.updateOffsetLabel();
  }

  followFromLeft() {
    if (!this.ready()) return;
    this.playerR.requestScrub(this.mapped(this.playerL.time));
  }

  seekBoth(t) {
    this.playerL.seekTo(t);
    if (this.playerR.entry) this.playerR.seekTo(this.mapped(t));
  }

  stepBoth(n) {
    if (!this.playerL.entry) { toast('左の動画をえらんでね'); return; }
    this.pauseBoth();
    const fps = Math.max(this.playerL.fps, this.playerR.entry ? this.playerR.fps : 0);
    this.seekBoth(this.playerL.time + n / fps);
  }

  toggleMaster() {
    if (!this.ready()) { toast('左と右の動画をえらんでね'); return; }
    if (this.masterPlaying) {
      this.pauseBoth();
    } else {
      // それぞれの「はやさ」設定のまま同時再生する
      this.playerL.video.playbackRate = this.rateL();
      this.playerR.video.playbackRate = this.rateR();
      this.playerR.video.currentTime = clamp(this.mapped(this.playerL.time), 0, this.playerR.duration);
      this.playerL.video.play();
      this.playerR.video.play();
      this.masterPlaying = true;
      $('masterPlay').textContent = '⏸ 両方とめる';
    }
  }

  pauseBoth() {
    this.playerL.video.pause();
    this.playerR.video.pause();
    if (this.playerR.entry) this.playerR.video.playbackRate = this.rateR();
    this.masterPlaying = false;
    $('masterPlay').textContent = '▶ 両方さいせい';
  }

  nudgeOffset(n) {
    if (!this.ready()) { toast('左と右の動画をえらんでね'); return; }
    this.pauseBoth();
    this.aR += n / this.playerR.fps;
    this.playerR.seekTo(this.mapped(this.playerL.time));
    this.updateOffsetLabel();
  }

  updateOffsetLabel() {
    const off = this.aR - this.aL;
    const fps = this.playerR.entry ? this.playerR.fps : 30;
    const frames = Math.round(off * fps);
    $('offsetLabel').textContent = `ズレ: ${off >= 0 ? '+' : ''}${off.toFixed(3)}秒 (${frames >= 0 ? '+' : ''}${frames}コマ)`;
  }

  alignBy(key) {
    if (!this.ready()) { toast('左と右の動画をえらんでね'); return; }
    const def = MARKERS.find(m => m.key === key);
    const tL = this.playerL.entry.markers ? this.playerL.entry.markers[key] : undefined;
    const tR = this.playerR.entry.markers ? this.playerR.entry.markers[key] : undefined;
    if (tL === undefined || tR === undefined) {
      toast(`左右どちらの動画にも「${def.label}」マーカーをつけてね`);
      return;
    }
    this.pauseBoth();
    this.aL = tL;
    this.aR = tR;
    this.seekBoth(tL);
    this.updateOffsetLabel();
    toast(`「${def.label}」のしゅんかんで合わせたよ!`);
  }

  setOverlay(on) {
    const rv = this.playerR.viewport;
    if (on) {
      if (!this.ready()) {
        toast('左と右の動画をえらんでね');
        $('overlayCheck').checked = false;
        return;
      }
      this.overlayRestore = { parent: rv.parentElement, next: rv.nextElementSibling };
      rv.classList.add('as-overlay');
      rv.style.opacity = $('overlayOpacity').value / 100;
      this.playerL.viewport.appendChild(rv);
      const note = document.createElement('div');
      note.className = 'overlay-note';
      note.textContent = '👻 左の画面にかさねて表示中';
      note.id = 'overlayNote';
      this.overlayRestore.parent.insertBefore(note, this.overlayRestore.next);
      $('overlayOpacityWrap').classList.remove('hidden');
    } else {
      if (!this.overlayRestore) return;
      rv.classList.remove('as-overlay');
      rv.style.opacity = '';
      const note = $('overlayNote');
      this.overlayRestore.parent.insertBefore(rv, note);
      if (note) note.remove();
      this.overlayRestore = null;
      $('overlayOpacityWrap').classList.add('hidden');
    }
  }
}

const compare = new Compare();

$('compareSelectL').addEventListener('change', () => {
  const e = entries.find(x => x.id === $('compareSelectL').value);
  if (e) compare.loadSide('L', e);
});
$('compareSelectR').addEventListener('change', () => {
  const e = entries.find(x => x.id === $('compareSelectR').value);
  if (e) compare.loadSide('R', e);
});

/* ============================================================
 * キーボードそうさ
 * スペース = さいせい/とめる、← → = コマ送り/戻し
 * ============================================================ */
document.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  if (e.key === ' ') {
    e.preventDefault();
    if (currentScreen === 'single') singlePlayer.toggle();
    else if (currentScreen === 'compare') compare.toggleMaster();
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const n = e.key === 'ArrowLeft' ? -1 : 1;
    if (currentScreen === 'single') singlePlayer.step(n);
    else if (currentScreen === 'compare') compare.stepBoth(n);
    e.preventDefault();
  }
});

/* ============================================================
 * PWA: オフライン対応(公開URLで開いたときだけ有効)
 * ============================================================ */
if (!isElectron && 'serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* ignore */ });
}

/* ============================================================ */
refreshList();
