// util.js: shared helpers. Everything hangs off the global DOS namespace.
'use strict';
const DOS = (window.DOS = window.DOS || {});

(() => {
  const D = DOS;

  D.FOLDER = 'application/vnd.google-apps.folder';
  D.SHORTCUT = 'application/vnd.google-apps.shortcut';
  D.GAPPS = 'application/vnd.google-apps.';
  D.VERSION = '2.1.0';

  D.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  D.sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---------- file kinds ----------
  const CODE_EXT = new Set('js ts jsx tsx mjs cjs py rb go rs java kt c h cc cpp hpp cs php sh bash zsh ps1 bat lua swift sql html htm css scss sass less json jsonc yaml yml toml xml ini cfg conf env vue svelte r ipynb gradle dockerfile makefile'.split(' '));
  const TEXT_EXT = new Set('txt md markdown log csv tsv srt tex'.split(' '));
  const ARC_EXT = new Set('zip rar 7z tar gz tgz bz2 xz iso dmg'.split(' '));
  const GKIND = {
    document: ['doc', 'GDOC'], spreadsheet: ['sheet', 'GSHT'], presentation: ['slide', 'GSLD'],
    form: ['form', 'FORM'], drawing: ['img', 'DRAW'], script: ['code', 'GAS'],
    site: ['other', 'SITE'], jam: ['other', 'JAM'], map: ['other', 'MAP'], folder: ['dir', 'DIR'],
  };

  D.ext = name => { const m = /\.([a-z0-9]{1,10})$/i.exec(name || ''); return m ? m[1].toLowerCase() : ''; };

  D.kind = n => {
    if (n.v) return { k: 'dir', tag: 'MNT' };
    const m = n.mime || '', e = D.ext(n.name);
    if (m.startsWith(D.GAPPS)) { const g = GKIND[m.slice(D.GAPPS.length)] || ['other', 'GAPP']; return { k: g[0], tag: g[1] }; }
    const tag = (e || 'bin').toUpperCase().slice(0, 4);
    if (m === 'application/pdf') return { k: 'pdf', tag: 'PDF' };
    if (m.startsWith('image/')) return { k: 'img', tag };
    if (m.startsWith('video/')) return { k: 'vid', tag };
    if (m.startsWith('audio/')) return { k: 'aud', tag };
    if (ARC_EXT.has(e) || /zip|compressed|x-tar|x-7z|x-rar/.test(m)) return { k: 'arc', tag };
    if (CODE_EXT.has(e)) return { k: 'code', tag };
    if (TEXT_EXT.has(e) || m.startsWith('text/')) return { k: 'text', tag };
    if (/word|opendocument\.text|rtf/.test(m)) return { k: 'doc', tag };
    if (/sheet|excel|opendocument\.spreadsheet/.test(m)) return { k: 'sheet', tag };
    if (/presentation|powerpoint/.test(m)) return { k: 'slide', tag };
    return { k: 'other', tag };
  };

  D.isNative = n => !!n.mime && n.mime.startsWith(D.GAPPS) && n.mime !== D.FOLDER;
  D.isTextLike = n => {
    const m = n.mime || '', e = D.ext(n.name);
    return m.startsWith('text/') || /json|xml|javascript|x-sh|x-python|yaml|toml|sql/.test(m) || CODE_EXT.has(e) || TEXT_EXT.has(e);
  };

  // Google-native types `new` can create.
  D.NEW_TYPES = {
    doc: ['document', 'Google Doc'], sheet: ['spreadsheet', 'Google Sheet'], slides: ['presentation', 'Google Slides'],
    form: ['form', 'Google Form'], drawing: ['drawing', 'Google Drawing'], script: ['script', 'Apps Script'],
  };

  // ---------- formatting ----------
  D.fmtSize = b => {
    if (b == null || isNaN(b)) return '-';
    if (b < 1024) return b + 'B';
    const u = ['K', 'M', 'G', 'T']; let i = -1;
    do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
    return (b < 10 ? b.toFixed(1) : Math.round(b)) + u[i];
  };
  const p2 = n => String(n).padStart(2, '0');
  D.fmtDate = iso => {
    if (!iso) return '-';
    const d = new Date(iso);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  };
  D.relTime = iso => {
    if (!iso) return '-';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    if (s < 86400 * 14) return Math.floor(s / 86400) + 'd ago';
    if (s < 86400 * 60) return Math.floor(s / 604800) + 'w ago';
    return D.fmtDate(iso).slice(0, 10);
  };

  // Shell-quote a single argument when it needs it.
  D.quote = s => /^[\w@%+=:,./~-]+$/.test(s) ? s : '"' + String(s).replace(/(["\\$`])/g, '\\$1') + '"';
  // Drive names are full of spaces, so `_` stands in for a space when matching:
  // `hello_john` finds "hello john". Exact, then case-insensitive, then
  // underscore-for-space; the looser tiers only win when unambiguous.
  // Leading/trailing spaces are ignored too: Drive names like "Exam Cheer " are common.
  D.normName = s => String(s).trim().toLowerCase().replace(/[\s_]+/g, '_');
  D.matchName = (items, seg) => {
    const exact = items.find(k => k.name === seg);
    if (exact) return exact;
    for (const eq of [a => a.toLowerCase() === seg.toLowerCase(), a => D.normName(a) === D.normName(seg)]) {
      const hits = items.filter(k => eq(k.name));
      if (hits.length === 1) return hits[0];
    }
    return null;
  };
  // How to type a name in the shell: underscores for spaces when that's
  // unambiguous among its siblings, backslash escapes otherwise.
  D.typeRaw = (name, siblings = []) => {
    const u = name.trim().replace(/\s+/g, '_') || name;
    const me = siblings.find(k => k.name === name);
    return u !== name && me && D.matchName(siblings, u) !== me ? name : u;
  };
  D.typeName = (name, siblings) => D.escArg(D.typeRaw(name, siblings));
  D.globTest = (re, name) => re.test(name) || re.test(name.replace(/ /g, '_'));
  D.escArg = s => String(s).replace(/([\s"'\\|&;<>*?#()$`])/g, '\\$1');

  // ---------- sorting ----------
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  D.sortNodes = (items, key = 'name', rev = false) => {
    const val = {
      name: (a, b) => coll.compare(a.name, b.name),
      mtime: (a, b) => (b.mtime || '').localeCompare(a.mtime || ''),
      size: (a, b) => (b.size ?? -1) - (a.size ?? -1),
      type: (a, b) => coll.compare(D.kind(a).tag, D.kind(b).tag) || coll.compare(a.name, b.name),
      owner: (a, b) => coll.compare(a.owner || '', b.owner || ''),
    }[key] || ((a, b) => coll.compare(a.name, b.name));
    const out = items.slice().sort((a, b) => (b.dir - a.dir) || val(a, b) || coll.compare(a.name, b.name));
    if (rev) { const dirs = out.filter(n => n.dir).reverse(), files = out.filter(n => !n.dir).reverse(); return dirs.concat(files); }
    return out;
  };

  // ---------- fuzzy ----------
  D.fuzzy = (q, s) => {
    if (!q) return { score: 0, idx: [] };
    const ql = q.toLowerCase(), sl = s.toLowerCase();
    const sub = sl.indexOf(ql);
    if (sub >= 0) return { score: 1000 - sub * 2 - (s.length - q.length) * 0.5 + (sub === 0 ? 200 : 0), idx: Array.from({ length: q.length }, (_, i) => sub + i) };
    let qi = 0, score = 0, last = -2; const idx = [];
    for (let i = 0; i < sl.length && qi < ql.length; i++) {
      if (sl[i] !== ql[qi]) continue;
      score += (i === last + 1 ? 8 : 1) + (i === 0 || /[\s_\-./()]/.test(sl[i - 1]) ? 6 : 0);
      idx.push(i); last = i; qi++;
    }
    return qi < ql.length ? null : { score: score - s.length * 0.1, idx };
  };
  D.hl = (s, idx) => {
    if (!idx || !idx.length) return D.esc(s);
    const set = new Set(idx); let out = '';
    for (let i = 0; i < s.length; i++) out += set.has(i) ? `<mark>${D.esc(s[i])}</mark>` : D.esc(s[i]);
    return out;
  };

  // ---------- misc ----------
  D.parseDriveId = s => {
    s = String(s || '').trim();
    const m = /\/folders\/([\w-]{10,})/.exec(s) || /\/d\/([\w-]{10,})/.exec(s) || /[?&]id=([\w-]{10,})/.exec(s);
    if (m) return m[1];
    if (/^id:[\w-]+$/.test(s)) return s.slice(3);
    return null;
  };
  D.isIdRef = s => /^id:[\w-]+$/.test(s) || /^https?:\/\/(drive|docs)\.google\.com\//.test(s);

  D.copy = async (text, html) => {
    try {
      if (html) {
        const part = (s, type) => new Blob([s], { type });
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': part(text, 'text/plain'), 'text/html': part(html, 'text/html') })]);
      } else await navigator.clipboard.writeText(text);
      return true;
    } catch { return false; }
  };

  const bus = new EventTarget();
  D.on = (t, fn) => bus.addEventListener(t, e => fn(e.detail));
  D.emit = (t, d) => bus.dispatchEvent(new CustomEvent(t, { detail: d }));

  // Settings and the file clipboard, shared by every open Drive tab.
  // chrome.storage when installed (await init() first), localStorage in the demo.
  // Emits 'store' with the key whenever another tab changes something.
  const ext = window.chrome && chrome.storage && chrome.storage.local;
  const mem = {};
  D.store = {
    async init() {
      if (!ext) {
        window.addEventListener('storage', e => { if (e.key && e.key.startsWith('dos:')) D.emit('store', e.key.slice(4)); });
        return;
      }
      chrome.storage.onChanged.addListener((ch, area) => {
        if (area !== 'local') return;
        for (const [k, { newValue }] of Object.entries(ch)) {
          if (!k.startsWith('dos:') || JSON.stringify(mem[k]) === JSON.stringify(newValue)) continue;
          mem[k] = newValue; D.emit('store', k.slice(4));
        }
      });
      Object.assign(mem, await ext.get(null));
    },
    get(k, d) {
      if (ext) return mem['dos:' + k] == null ? d : structuredClone(mem['dos:' + k]);
      try { const v = localStorage.getItem('dos:' + k); return v == null ? d : JSON.parse(v); } catch { return d; }
    },
    set(k, v) {
      const json = JSON.stringify(v);
      if (ext) { mem['dos:' + k] = JSON.parse(json); ext.set({ ['dos:' + k]: mem['dos:' + k] }).catch(() => {}); return; }
      try { localStorage.setItem('dos:' + k, json); } catch { /* storage unavailable */ }
    },
  };

  D.$ = (sel, root = document) => root.querySelector(sel);

  // ---------- toasts ----------
  D.toast = (msg, kind = 'info', ms = 3500, action = null) => {
    const host = D.$('#toasts');
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.innerHTML = `<span class="t-msg"></span><div class="t-bar"><i></i></div>`;
    el.querySelector('.t-msg').textContent = msg;
    if (action) {
      const b = document.createElement('button');
      b.className = 't-act'; b.textContent = action.label;
      b.addEventListener('click', () => { action.fn(); api.close(); });
      el.insertBefore(b, el.querySelector('.t-bar'));
    }
    host.appendChild(el);
    let timer = null;
    const api = {
      el,
      update(m) { el.querySelector('.t-msg').textContent = m; return api; },
      progress(p) { el.classList.add('has-bar'); el.querySelector('.t-bar i').style.width = Math.round(p * 100) + '%'; return api; },
      close(after = 0) { clearTimeout(timer); timer = setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 200); }, after); return api; },
      kind(k) { el.className = 'toast ' + k + (el.classList.contains('has-bar') ? ' has-bar' : ''); return api; },
    };
    if (ms) api.close(ms);
    return api;
  };

  D.downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
})();
