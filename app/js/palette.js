// palette.js: Ctrl+K launcher.
//   text       fuzzy over this folder, pins, mounts, then a Drive-wide name search
//   >text      app commands
//   :cmd       run a shell command
//   ~/ or /    jump by path, with completion
'use strict';
(() => {
  const D = DOS, $ = D.$;

  class Palette {
    constructor(os) {
      this.os = os;
      this.el = $('#palette'); this.input = $('#pal-in'); this.list = $('#pal-list'); this.hint = { set textContent(_) {} };
      this.items = []; this.cur = 0; this.seq = 0; this.timer = null;
      this.input.addEventListener('input', () => this.update());
      this.input.addEventListener('keydown', e => this.onKey(e));
      this.el.addEventListener('mousedown', e => { if (e.target === this.el) this.close(); });
      this.list.addEventListener('click', e => { const r = e.target.closest('.pi'); if (r) { this.cur = +r.dataset.i; this.choose(); } });
    }
    get open() { return !this.el.hidden; }
    show(prefix = '') {
      this.el.hidden = false; this.input.value = prefix; this.cur = 0;
      this.input.focus(); this.update(); D.emit('mode');
    }
    close() { this.el.hidden = true; clearTimeout(this.timer); this.seq++; this.os.focusList(); D.emit('mode'); }

    commands() {
      const o = this.os, run = s => () => o.term.run(s);
      const cmds = [
        ['New folder', 'N', () => o.newFolder()],
        ...Object.entries(D.NEW_TYPES).map(([k, [, label]]) => [`New ${label}`, '', () => o.newNative(k)]),
        ['Upload files', 'u', () => o.upload()],
        ['Toggle terminal', 'Ctrl+`', () => o.toggleTerm()],
        ['Toggle inspector', 'i', () => o.toggleInspector()],
        ['Toggle grid / list view', 'v', () => o.toggleView()],
        ['Toggle CRT scanlines', '', run('crt')],
        ['New tab', 't', () => o.newTab()],
        ['Open this folder in a new browser tab', 'T', () => o.openBrowserTab(o.here())],
        ['Close tab', 'W', () => o.closeTab()],
        ['Refresh (drop caches)', 'R', run('refresh')],
        ...['name', 'mtime', 'size', 'type', 'owner'].map(k => [`Sort by ${k}`, 'S', () => o.setSort(k)]),
        ['Reverse sort order', 'O', () => o.setSort(null, true)],
        ...D.MOUNTS.map((m, i) => [`Go to ${m.label}`, String(i + 1), () => o.navigate([D.ROOT, m])]),
        ...o.themes.map(t => [`Theme: ${t}`, '', run('theme ' + t)]),
        ['Copy current path', '', () => { D.copy(o.vfs.pathOf(o.cwd())); D.toast('path copied'); }],
        ['Copy share link', 'c', () => o.copyLink()],
        ['Open this folder in classic Drive', 'o', () => o.openClassic()],
        ['Empty trash…', '', run('purge --all')],
        ['Takeover drive.google.com: on', '', run('takeover on')],
        ['Takeover drive.google.com: off', '', run('takeover off')],
        ['System info (neofetch)', '', run('neofetch')],
        ['Disk usage (df)', '', run('df')],
        ['Keyboard shortcuts', '?', () => o.showHelp()],
      ];
      return cmds.map(([label, key, fn]) => ({ label, key, fn }));
    }

    async update() {
      const q = this.input.value;
      const seq = ++this.seq;
      clearTimeout(this.timer);
      let items = [];
      if (q.startsWith('>')) {
        const t = q.slice(1).trim();
        items = this.commands().map(c => ({ ...c, m: D.fuzzy(t, c.label) })).filter(c => c.m)
          .sort((a, b) => b.m.score - a.m.score)
          .map(c => ({ tag: 'CMD', cls: 'acc', html: D.hl(c.label, c.m.idx), hint: c.key, run: c.fn }));
        this.hint.textContent = 'commands';
      } else if (q.startsWith(':')) {
        const cmd = q.slice(1);
        items = [{ tag: '', cls: '', html: D.esc(cmd || 'shell command'), hint: '', run: () => cmd && this.os.term.run(cmd) }];
        this.hint.textContent = 'shell';
      } else if (q.startsWith('/') || q.startsWith('~')) {
        items = await this.pathItems(q);
        this.hint.textContent = 'path: Tab completes';
      } else {
        items = this.localItems(q);
        this.hint.textContent = q ? 'this folder · pins · mounts · drive' : 'type to search · > commands · : shell · ~/ path';
        if (q.trim().length >= 2) {
          this.timer = setTimeout(() => this.remote(q, seq), 220);
          items.push({ tag: '', cls: 'dim', html: 'searching…', hint: '', run: null, pending: true });
        }
      }
      if (seq !== this.seq) return;
      this.items = items; this.cur = Math.min(this.cur, Math.max(0, items.length - 1));
      if (this.items[this.cur] && this.items[this.cur].pending) this.cur = 0;
      this.render();
    }

    localItems(q) {
      const o = this.os, tab = o.tab, out = [];
      const add = (n, stack, src) => {
        const label = n.v ? `${n.name}  ${n.label}` : n.name;
        const m = D.fuzzy(q, label);
        if (!m) return;
        const k = D.kind(n);
        out.push({ score: m.score + (src === 'here' ? 50 : src === 'pin' ? 80 : 0), tag: n.v ? n.glyph : k.tag, cls: 'k-' + k.k, html: D.hl(label, m.idx), hint: src === 'here' ? '' : src, run: () => (n.dir ? o.navigate([...stack, n]) : o.reveal([...stack, n], true)) });
      };
      for (const n of tab.items) add(n, tab.stack, 'here');
      for (const p of o.pins) {
        const m = D.fuzzy(q, p.name);
        if (m) out.push({ score: m.score + 80, tag: '⚑', cls: 'k-dir', html: D.hl(p.name, m.idx), hint: p.path, run: () => o.goPin(p) });
      }
      for (const m of D.MOUNTS) add(m, [D.ROOT], 'mount');
      out.sort((a, b) => b.score - a.score);
      return out.slice(0, 60);
    }

    async remote(q, seq) {
      let res;
      try { res = (await this.os.api.search(q, { nameOnly: true, limit: 25 })).map(D.norm); } catch { res = []; }
      if (seq !== this.seq) return;
      const seen = new Set(this.items.filter(i => i.id).map(i => i.id));
      const here = new Set(this.os.tab.items.map(n => n.id));
      const add = res.filter(n => !seen.has(n.id) && !here.has(n.id)).map(n => {
        const k = D.kind(n), m = D.fuzzy(q, n.name);
        return { id: n.id, tag: k.tag, cls: 'k-' + k.k, html: D.hl(n.name, m && m.idx), hint: D.relTime(n.mtime), run: () => this.os.term.run('goto id:' + n.id, { echo: true }) };
      });
      this.items = this.items.filter(i => !i.pending).concat(add);
      if (!this.items.length) this.items = [{ tag: '', cls: '', html: 'no matches', run: null }];
      this.render();
    }

    async pathItems(q) {
      const i = q.lastIndexOf('/');
      const dir = i < 0 ? q : q.slice(0, i + 1);
      const base = i < 0 ? '' : q.slice(i + 1);
      let st;
      try { st = await this.os.vfs.resolve(dir, this.os.cwd()); }
      catch (e) { return [{ tag: '✗', cls: 'err', html: D.esc(e.message), run: null }]; }
      const node = st[st.length - 1];
      const items = [{ tag: '↵', cls: 'acc', html: `<b>${D.esc(this.os.vfs.pathOf(st))}</b>`, hint: '', run: () => this.os.navigate(st), complete: dir }];
      if (!node.dir) return items;
      const kids = await this.os.vfs.ls(node);
      const scored = kids.map(n => ({ n, m: D.fuzzy(base, n.name) })).filter(x => x.m).sort((a, b) => b.m.score - a.m.score || (b.n.dir - a.n.dir));
      for (const { n, m } of scored.slice(0, 80)) {
        const k = D.kind(n);
        items.push({ tag: n.v ? n.glyph : k.tag, cls: 'k-' + k.k, html: D.hl(n.name, m.idx) + (n.dir ? '/' : ''), hint: '', complete: dir + n.name + (n.dir ? '/' : ''), run: () => (n.dir ? this.os.navigate([...st, n]) : this.os.reveal([...st, n], true)) });
      }
      if (base && items.length > 1) this.cur = 1;
      return items;
    }

    render() {
      this.list.innerHTML = this.items.map((it, i) => `<div class="pi${i === this.cur ? ' cur' : ''}${it.run ? '' : ' inert'}" data-i="${i}"><span class="pl ${it.cls === 'k-dir' ? 'k-dir' : ''}">${it.html}</span><span class="ph">${D.esc(it.hint || '')}</span></div>`).join('');
      const c = this.list.children[this.cur];
      if (c) c.scrollIntoView({ block: 'nearest' });
    }

    choose() {
      const it = this.items[this.cur];
      if (!it || !it.run) return;
      this.close();
      Promise.resolve(it.run()).catch(e => D.toast(e.message, 'err'));
    }

    onKey(e) {
      const k = e.key;
      const move = d => { if (!this.items.length) return; this.cur = (this.cur + d + this.items.length) % this.items.length; this.render(); };
      if (k === 'Escape') { e.preventDefault(); this.close(); }
      else if (k === 'Enter') { e.preventDefault(); this.choose(); }
      else if (k === 'ArrowDown' || (e.ctrlKey && k === 'n')) { e.preventDefault(); move(1); }
      else if (k === 'ArrowUp' || (e.ctrlKey && k === 'p')) { e.preventDefault(); move(-1); }
      else if (k === 'Tab') {
        e.preventDefault();
        const it = this.items[this.cur];
        if (it && it.complete != null) { this.input.value = it.complete; this.cur = 0; this.update(); }
      }
    }
  }

  D.Palette = Palette;
})();
