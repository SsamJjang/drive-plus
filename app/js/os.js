// os.js: the desktop. Explorer, tabs, inspector, rail, status bar, editor, menus, keys.
//
// Design rule: every GUI mutation is executed as a shell command (it echoes into
// the terminal), so the GUI and dsh can never disagree about what an action does.
'use strict';
(() => {
  const D = DOS, $ = D.$, esc = D.esc;
  const THEMES = ['graphite', 'mono', 'paper', 'amber', 'ice'];
  const COLS = [['name', 'name'], ['type', 'type'], ['size', 'size'], ['mtime', 'modified']];
  const NATURAL = new Set(['root', 'recent', 'hot', 'shared', 'trash']);
  const DEFAULT_PREFS = { theme: 'graphite', view: 'list', insp: false, term: true, termH: 260, crt: false, sortKey: 'name', sortRev: false };
  const PREFS_KEY = 'prefs.v2';

  let tabSeq = 0;
  const mkTab = stack => ({ id: ++tabSeq, stack, items: [], view: [], marks: new Map(), cursor: 0, sel: new Set(), anchor: null, filter: '', loading: false, error: null, sorted: false, stale: false });

  class OS {
    constructor(api, about) {
      this.api = api; this.about = about; this.vfs = new D.VFS(api);
      this.prefs = { ...DEFAULT_PREFS, ...D.store.get(PREFS_KEY, {}) };
      if (!THEMES.includes(this.prefs.theme)) this.prefs.theme = 'graphite';
      this.pins = D.store.get('pins', []);
      this.themes = THEMES; this.bootTime = Date.now();
      this.clip = null; this.drag = null; this.locs = new Map(); this.locSig = null; this.restoring = false; this.keybuf = ''; this.mini = null; this.peekCache = new Map();
      this.tabs = []; this.active = 0;
      this.shell = new D.Shell(this);
    }
    get tab() { return this.tabs[this.active]; }
    cwd() { return this.tab.stack; }
    cur() { return this.tab.view[this.tab.cursor]; }
    here() { const s = this.cwd(); return s[s.length - 1]; }

    // ================= lifecycle =================
    async start(initial) {
      this.term = new D.Term(this);
      this.palette = new D.Palette(this);
      this.applyPrefs();
      this.bindUI();
      this.renderRail(); this.renderUser(); this.tick();
      setInterval(() => this.tick(), 1000);
      D.on('net', n => this.renderNet(n));
      D.on('fs-change', tids => this.onFsChange(tids));
      D.on('mode', () => this.renderStatus());
      D.on('store', k => {
        if (k === 'clip') { this.loadClip(); this.renderList(); this.renderStatus(); }
        if (k === 'pins') { this.pins = D.store.get('pins', []); this.renderRail(); }
      });
      D.host.onPop((key, url) => this.onPop(key, url).catch(e => D.toast(e.message, 'err')));
      this.loadClip();

      let stack = [D.ROOT, D.MOUNT.mydrive], select = null;
      if (initial) {
        try { stack = await this.vfs.resolve(initial, stack); }
        catch (e) { D.toast(`${initial}: ${e.message}`, 'err'); }
      }
      if (!stack[stack.length - 1].dir) { select = stack[stack.length - 1].id; stack = stack.slice(0, -1); }
      this.tabs.push(mkTab(stack));
      const saved = this.savedTabs();
      this.restoring = !!saved;
      await this.load(this.tab, { select });
      if (saved) this.restoreTabs(saved);
      this.greet();
      this.focusList();
    }

    greet() {
      const t = this.term;
      t.print(D.L([`drive//os ${D.VERSION}${this.api.mode === 'demo' ? ' (demo)' : ''}. type `, 'dim'], ['help', '', () => t.run('help')], [' or press ', 'dim'], ['?', '', () => this.showHelp()], ['.', 'dim']));
      t.print(D.L(''));
      t.renderPrompt();
    }

    // ================= data =================
    async load(tab, { fresh = false, select = null, keep = false } = {}) {
      const node = tab.stack[tab.stack.length - 1];
      const prev = keep ? tab.view[tab.cursor] : null;
      const tok = (tab.loadTok = {});
      tab.loading = true; tab.error = null; tab.stale = false;
      if (!keep) { tab.items = []; tab.view = []; }
      if (tab === this.tab) this.render();
      try {
        const items = await this.vfs.ls(node, { fresh });
        if (tab.loadTok !== tok) return;
        tab.items = items;
      } catch (e) {
        if (tab.loadTok !== tok) return;
        tab.items = []; tab.error = e.message;
      }
      tab.loading = false;
      this.applyView(tab);
      const want = select || (prev && prev.id);
      if (want) { const i = tab.view.findIndex(n => n.id === want || n.tid === want); if (i >= 0) tab.cursor = i; }
      tab.cursor = Math.max(0, Math.min(tab.cursor, tab.view.length - 1));
      const ids = new Set(tab.items.map(n => n.id));
      for (const s of tab.sel) if (!ids.has(s)) tab.sel.delete(s);
      if (tab === this.tab) this.render();
    }

    applyView(tab) {
      const node = tab.stack[tab.stack.length - 1];
      tab.marks = new Map();
      if (tab.filter) {
        tab.view = tab.items.map(n => ({ n, m: D.fuzzy(tab.filter, n.name) })).filter(x => x.m)
          .sort((a, b) => b.m.score - a.m.score).map(x => { tab.marks.set(x.n.id, x.m.idx); return x.n; });
      } else if (NATURAL.has(node.v) && !tab.sorted) tab.view = tab.items.slice();
      else tab.view = D.sortNodes(tab.items, this.prefs.sortKey, this.prefs.sortRev);
    }

    onFsChange(tids) {
      (this._pend = this._pend || new Set());
      for (const t of tids) this._pend.add(t);
      clearTimeout(this._fsT);
      this._fsT = setTimeout(() => {
        const set = this._pend; this._pend = null;
        for (const tab of this.tabs) {
          const n = tab.stack[tab.stack.length - 1];
          if (set.has('*') || set.has(n.tid) || (n.v && n.v !== 'root' && n.v !== 'drives')) {
            if (tab === this.tab) this.load(tab, { keep: true }); else tab.stale = true;
          }
        }
        if (set.has('*')) this.refreshAbout().catch(() => {});
      }, 60);
    }

    async refreshAbout() { this.about = await this.api.about(); this.renderUser(); return this.about; }
    reload() { return this.load(this.tab, { fresh: true, keep: true }); }

    // ================= navigation =================
    async navigate(stack, { select = null } = {}) {
      const tab = this.tab;
      tab.stack = stack; tab.filter = ''; tab.cursor = 0; tab.sel.clear(); tab.anchor = null; tab.sorted = false;
      this.hideFilter(true);
      await this.load(tab, { select });
    }
    up() {
      const s = this.cwd();
      if (s.length > 1) return this.navigate(s.slice(0, -1), { select: s[s.length - 1].id });
    }
    // Back and forward are the browser's own, so the toolbar buttons, the mouse
    // buttons and Alt+arrows all walk the same history.
    back() { D.host.go(-1); }
    forward() { D.host.go(1); }

    // The address bar: always the real Drive link of the folder on screen.
    locUrl(n) { return this.urlOf(n) + (n.v === 'root' ? '#root' : n.v === 'hot' ? '#hot' : ''); }
    syncLoc() {
      const stack = this.cwd(), url = this.locUrl(this.here()), sig = this.tab.id + ' ' + url;
      const n = this.here(), title = n.label || n.name;
      if (sig === this.locSig) D.host.setTitle(title);
      else {
        const key = crypto.randomUUID();
        this.locs.set(key, { tab: this.tab.id, stack });
        D.host.setLoc({ url, title, key, push: this.locSig !== null });
        this.locSig = sig;
      }
      this.saveTabs();
    }
    async onPop(key, url) {
      const loc = this.locs.get(key);
      const seq = (this.popSeq = (this.popSeq || 0) + 1);
      const stack = loc ? loc.stack : await this.vfs.resolve(D.pathFromUrl(url) || '~', this.cwd());
      if (seq !== this.popSeq) return;
      const i = loc ? this.tabs.findIndex(t => t.id === loc.tab) : -1;
      const id = i >= 0 ? this.tabs[i].id : this.tab.id;
      this.locSig = id + ' ' + this.locUrl(stack[stack.length - 1]); // already in the address bar
      if (i >= 0 && i !== this.active) this.active = i;
      const from = this.here();
      if (from.tid === stack[stack.length - 1].tid) return this.switchTab(this.active);
      return this.navigate(stack, { select: from.id });
    }

    // Tabs survive a page reload.
    saveTabs() {
      if (this.restoring) return;
      try { sessionStorage.setItem('dos:tabs', JSON.stringify({ urls: this.tabs.map(t => this.locUrl(t.stack[t.stack.length - 1])), active: this.active })); } catch { /* storage blocked */ }
    }
    savedTabs() {
      try {
        const s = JSON.parse(sessionStorage.getItem('dos:tabs'));
        return s && s.urls.length > 1 && s.urls[s.active] === this.locUrl(this.here()) ? s : null;
      } catch { return null; }
    }
    async restoreTabs({ urls, active }) {
      const made = await Promise.all(urls.map(async (u, i) => {
        if (i === active) return null;
        try {
          const stack = await this.vfs.resolve(D.pathFromUrl(u) || '~', [D.ROOT]);
          return Object.assign(mkTab(stack), { stale: true });
        } catch { return null; } // folder is gone
      }));
      const before = made.slice(0, active).filter(Boolean), after = made.slice(active + 1).filter(Boolean);
      this.tabs = [...before, ...this.tabs, ...after];
      this.active += before.length;
      this.restoring = false;
      this.renderTabs(); this.saveTabs();
    }

    async reveal(stack, focus = false) {
      const n = stack[stack.length - 1];
      if (n.dir) await this.navigate(stack);
      else {
        const parent = stack.slice(0, -1);
        if (parent[parent.length - 1].tid === this.here().tid) {
          if (this.tab.filter) { this.tab.filter = ''; this.hideFilter(true); this.applyView(this.tab); this.renderList(); }
          const i = this.tab.view.findIndex(x => x.id === n.id);
          if (i >= 0) this.setCursor(i);
        } else await this.navigate(parent, { select: n.id });
      }
      if (focus) this.focusList();
    }
    open(n) {
      if (!n) return;
      if (n.dir) return this.navigate([...this.cwd(), n]);
      this.openExternal(n);
    }
    urlOf(n) {
      const base = 'https://drive.google.com/drive/';
      if (n.v) return base + ({ root: 'my-drive', mydrive: 'my-drive', shared: 'shared-with-me', starred: 'starred', recent: 'recent', hot: 'recent', trash: 'trash', drives: 'shared-drives' })[n.v];
      if (n.dir) return base + 'folders/' + n.tid;
      return n.url || `https://drive.google.com/file/d/${n.tid}/view`;
    }
    openBrowserTab(n) { return D.host.openTab(this.locUrl(n)); }
    openClassic(n = this.here()) { window.open(this.urlOf(n) + '?dos=0', '_blank', 'noopener'); }
    openExternal(n) {
      if (n.dir) return this.openClassic(n);
      const u = this.urlOf(n); if (u) window.open(u, '_blank', 'noopener');
    }

    // ================= tabs =================
    newTab(stack) {
      this.hideFilter(true);
      this.tabs.splice(this.active + 1, 0, mkTab((stack || this.cwd()).slice()));
      this.active++;
      this.load(this.tab);
    }
    closeTab(i = this.active) {
      if (this.tabs.length === 1) return D.toast('last tab stays open', 'warn');
      this.tabs.splice(i, 1);
      if (this.active > i || this.active >= this.tabs.length) this.active--;
      this.switchTab(this.active);
    }
    switchTab(i) {
      if (i < 0 || i >= this.tabs.length) return;
      this.active = i;
      const t = this.tab;
      if (t.stale) this.load(t, { keep: true });
      else { this.applyView(t); this.render(); }
      this.hideFilter(true);
      if (t.filter) this.showFilter(false);
    }

    // ================= GUI actions → shell =================
    async exec(cmd) {
      const status = await this.term.run(cmd);
      if (status && !this.prefs.term) D.toast('that didn\'t work', 'err', 6000, { label: 'details', fn: () => this.toggleTerm(true) });
      return status;
    }
    // A shell argument that resolves back to exactly this node.
    ref(n, stack = this.cwd()) {
      const items = this.vfs.peek(stack[stack.length - 1]) || [];
      const dup = items.filter(x => x.name === n.name).length > 1;
      if (dup || n.name.includes('/') || n.name === '.' || n.name === '..' || n.name === '~') return 'id:' + n.id;
      const nm = D.typeRaw(n.name, items);
      const p = stack === this.cwd() ? nm : this.vfs.childPath(stack, { name: nm });
      return D.escArg(p.startsWith('-') ? './' + p : p);
    }
    targets() {
      const t = this.tab;
      const sel = t.view.filter(n => t.sel.has(n.id));
      return sel.length ? sel : (this.cur() ? [this.cur()] : []);
    }
    mutable(nodes) { return nodes.filter(n => !n.v && !n.driveRoot); }
    async selectByName(name) {
      const i = this.tab.view.findIndex(n => n.name === name);
      if (i >= 0) this.setCursor(i);
    }
    requireWritable() {
      if (this.vfs.writable(this.here())) return true;
      D.toast(`${this.vfs.pathOf(this.cwd())} is read-only`, 'warn');
      return false;
    }

    async rename() {
      const n = this.cur();
      if (!n || n.v || n.driveRoot) return;
      const name = await this.ask('rename ›', n.name, true);
      if (!name || name === n.name) return;
      await this.exec(`rename ${this.ref(n)} ${D.escArg(name)}`);
    }
    async newFolder() {
      if (!this.requireWritable()) return;
      const name = await this.ask('mkdir ›', 'untitled folder');
      if (!name) return;
      await this.exec(`mkdir ${D.escArg(name)}`);
      await this.load(this.tab, { keep: true });
      this.selectByName(name);
    }
    async newNative(type) {
      if (!this.requireWritable()) return;
      const label = D.NEW_TYPES[type][1];
      const name = await this.ask(`new ${type} ›`, 'Untitled ' + label.replace('Google ', ''));
      if (!name) return;
      await this.exec(`new ${type} ${D.escArg(name)}`);
      await this.load(this.tab, { keep: true });
      this.selectByName(name);
    }
    async trash() {
      const nodes = this.mutable(this.targets());
      if (!nodes.length) return;
      if (this.here().v === 'trash') return this.exec(`purge ${nodes.map(n => 'id:' + n.id).join(' ')}`);
      const status = await this.exec(`rm -r ${nodes.map(n => this.ref(n)).join(' ')}`);
      if (status === 0) {
        D.toast(`trashed ${nodes.length === 1 ? nodes[0].name : nodes.length + ' items'}`, 'info', 6000,
          { label: 'undo', fn: () => this.exec(`restore ${nodes.map(n => 'id:' + n.id).join(' ')}`) });
      }
    }
    restore() {
      const nodes = this.mutable(this.targets());
      if (nodes.length) return this.exec(`restore ${nodes.map(n => 'id:' + n.id).join(' ')}`);
    }
    star() {
      const nodes = this.mutable(this.targets());
      if (!nodes.length) return;
      const on = !nodes.every(n => n.starred);
      return this.exec(`${on ? 'star' : 'unstar'} ${nodes.map(n => this.ref(n)).join(' ')}`);
    }
    // The clipboard is shared: copy in one Drive tab, paste in any other.
    loadClip() {
      const c = D.store.get('clip', null);
      const live = c && Date.now() - c.t < 12 * 36e5 ? c : null;
      if (live && this.clip && this.clip.t === live.t) return; // ours, keep the stack
      this.clip = live;
    }
    setClip(clip) {
      this.clip = clip;
      D.store.set('clip', clip && { t: clip.t, mode: clip.mode, nodes: clip.nodes.map(({ id, tid, name }) => ({ id, tid, name })) });
      this.renderList(); this.renderStatus();
    }
    yank(mode) {
      const nodes = this.mutable(this.targets());
      if (!nodes.length) return;
      this.setClip({ t: Date.now(), mode, nodes, stack: this.cwd().slice() });
      // Pasting outside Drive gives the links.
      const links = nodes.map(n => [this.urlOf(n), n.name]);
      D.copy(links.map(l => l[0]).join('\n'), links.map(([u, name]) => `<a href="${esc(u)}">${esc(name)}</a>`).join('<br>'));
      D.toast(`${mode === 'cut' ? 'cut' : 'copied'} ${nodes.length === 1 ? nodes[0].name : nodes.length + ' items'}`, 'info', 2500);
    }
    async paste() {
      const clip = this.clip;
      if (!clip) return D.toast('nothing copied yet', 'warn');
      if (!this.requireWritable()) return;
      const { mode, nodes, stack } = clip;
      const refs = nodes.map(n => (stack ? this.ref(n, stack) : 'id:' + n.id)).join(' ');
      const dest = D.escArg('id:' + this.here().tid);
      const busy = D.toast(`${mode === 'cut' ? 'moving' : 'copying'} ${nodes.length === 1 ? nodes[0].name : nodes.length + ' items'}…`, 'info', 0);
      let status = 1;
      try { status = await this.exec(`${mode === 'cut' ? 'mv' : 'cp -r'} ${refs} ${this.here().v ? '~' : dest}`); }
      finally { busy.close(); }
      if (status === 0) {
        D.toast(`pasted ${nodes.length === 1 ? nodes[0].name : nodes.length + ' items'}`, 'info', 2500);
        if (mode === 'cut' && this.clip && this.clip.t === clip.t) this.setClip(null);
      }
    }
    download() {
      const nodes = this.targets().filter(n => !n.dir);
      if (nodes.length) return this.exec(`get ${nodes.map(n => this.ref(n)).join(' ')}`);
    }
    edit(arg) {
      if (arg && arg.stack) return this.editor(arg);
      const n = this.cur();
      if (!n || n.dir) return;
      if (D.isNative(n)) return this.openExternal(n);
      if (!D.isTextLike(n)) return D.toast(`${n.name} isn't a text file`, 'warn');
      return this.exec(`nano ${this.ref(n)}`);
    }
    async copyLink(n = this.cur() || this.here()) {
      const u = this.urlOf(n);
      if (u && await D.copy(u)) D.toast('link copied: ' + n.name);
    }
    async copyPath() {
      const n = this.cur();
      const p = n ? this.vfs.childPath(this.cwd(), n) : this.vfs.pathOf(this.cwd());
      if (await D.copy(p)) D.toast('copied ' + p);
    }

    pickFiles() {
      return new Promise(res => {
        const inp = $('#file-picker');
        inp.value = '';
        const done = () => { inp.removeEventListener('change', done); inp.removeEventListener('cancel', done); res([...inp.files]); };
        inp.addEventListener('change', done); inp.addEventListener('cancel', done);
        inp.click();
      });
    }
    async upload() {
      if (!this.requireWritable()) return;
      const files = await this.pickFiles();
      if (files.length) await this.uploadFiles(files, this.here());
    }
    async uploadFiles(files, dir) {
      if (!this.vfs.writable(dir)) return D.toast(`${dir.name || dir.label}: read-only`, 'warn');
      let ok = 0;
      for (const f of files) {
        const t = D.toast(`↑ ${f.name}`, 'info', 0).progress(0);
        try {
          await this.api.upload(f, dir.tid, p => t.progress(p));
          t.update(`↑ ${f.name} ✓`).progress(1).close(1500);
          this.term.print(D.L(['upload: ', 'dim'], [f.name, 'ok'], [`  ${D.fmtSize(f.size)} → ${dir.name || dir.label}`, 'dim']));
          ok++;
        } catch (e) {
          t.update(`↑ ${f.name}: ${e.message}`).kind('err').close(6000);
          this.term.print(D.T(`upload: ${f.name}: ${e.message}`, 'err'));
        }
      }
      this.vfs.invalidate(dir.tid);
      return ok;
    }

    selectWhere(fn) {
      const t = this.tab;
      t.sel = new Set(t.view.filter(fn).map(n => n.id));
      const first = t.view.findIndex(n => t.sel.has(n.id));
      if (first >= 0) t.cursor = first;
      this.renderList(); this.renderInspector(); this.renderStatus();
      return t.sel.size;
    }

    // ================= pins / prefs =================
    pin(stack) {
      const n = stack[stack.length - 1];
      if (this.pins.some(p => p.tid === n.tid)) return D.toast('already pinned');
      this.pins.push({ tid: n.tid, name: n.name || '/', path: this.vfs.pathOf(stack) });
      D.store.set('pins', this.pins); this.renderRail();
      D.toast('pinned ' + (n.name || '/'));
    }
    unpin(tid) { this.pins = this.pins.filter(p => p.tid !== tid); D.store.set('pins', this.pins); this.renderRail(); }
    async goPin(p) {
      let st;
      try { st = await this.vfs.resolve(p.path, this.cwd()); if (st[st.length - 1].tid !== p.tid) throw new Error('moved'); }
      catch { st = await this.vfs.resolve('id:' + p.tid, this.cwd()); p.path = this.vfs.pathOf(st); D.store.set('pins', this.pins); }
      return this.navigate(st);
    }
    savePrefs() { D.store.set(PREFS_KEY, this.prefs); }
    setPref(k, v) { this.prefs[k] = v; this.savePrefs(); this.applyPrefs(); }
    setTheme(t) { this.setPref('theme', t); }
    applyPrefs() {
      const p = this.prefs, b = document.body;
      document.documentElement.dataset.theme = p.theme;
      b.classList.toggle('no-term', !p.term);
      b.classList.toggle('no-insp', !p.insp);
      b.classList.toggle('crt', !!p.crt);
      this.setTermHeight(p.termH);
      if (this.tabs.length) this.renderStatus();
    }
    setTermHeight(h) {
      h = Math.max(110, Math.min(window.innerHeight - 170, h));
      this.prefs.termH = h;
      document.documentElement.style.setProperty('--term-h', h + 'px');
    }
    maxTerm() {
      const big = window.innerHeight - 170;
      this.setTermHeight(this.prefs.termH >= big - 4 ? (this._termPrev || 260) : (this._termPrev = this.prefs.termH, big));
      this.savePrefs();
    }
    toggleTerm(force) {
      const v = force ?? !this.prefs.term;
      this.setPref('term', v);
      if (v) this.term.focus(); else this.focusList();
    }
    toggleInspector() { this.setPref('insp', !this.prefs.insp); this.renderInspector(); }
    toggleView() { this.setPref('view', this.prefs.view === 'list' ? 'grid' : 'list'); this.renderList(); }
    setSort(key, reverse = false) {
      if (reverse) this.prefs.sortRev = !this.prefs.sortRev;
      else if (key === this.prefs.sortKey) this.prefs.sortRev = !this.prefs.sortRev;
      else { this.prefs.sortKey = key; this.prefs.sortRev = false; }
      this.savePrefs();
      const id = this.cur() && this.cur().id;
      this.tab.sorted = true;
      this.applyView(this.tab);
      if (id) this.tab.cursor = Math.max(0, this.tab.view.findIndex(n => n.id === id));
      this.renderList(); this.renderStatus();
    }
    cycleSort() {
      const keys = COLS.map(c => c[0]);
      this.setSort(keys[(keys.indexOf(this.prefs.sortKey) + 1) % keys.length]);
      D.toast('sort: ' + this.prefs.sortKey, 'info', 1200);
    }
    async takeover(v) {
      if (!(window.chrome && chrome.storage && chrome.storage.sync)) { D.toast('takeover needs the extension build', 'warn'); return false; }
      if (v === undefined) v = !(await chrome.storage.sync.get({ takeover: false })).takeover;
      await chrome.storage.sync.set({ takeover: v });
      return v;
    }

    // ================= minibuffer =================
    ask(prompt, def = '', stem = false) {
      if (this.mini) this.mini.done(null);
      return new Promise(res => {
        const box = $('#mini'), inp = $('#mini-in');
        $('#mini-q').textContent = prompt;
        box.hidden = false; inp.value = def; inp.focus();
        const dot = def.lastIndexOf('.');
        if (stem && dot > 0) inp.setSelectionRange(0, dot); else inp.select();
        const done = v => {
          if (!this.mini || this.mini.done !== done) return;
          this.mini = null; box.hidden = true;
          inp.onkeydown = inp.onblur = null;
          this.focusList(); D.emit('mode'); res(v);
        };
        this.mini = { done };
        inp.onkeydown = e => {
          if (e.key === 'Enter') { e.preventDefault(); done(inp.value.trim()); }
          else if (e.key === 'Escape') { e.preventDefault(); done(null); }
        };
        inp.onblur = () => setTimeout(() => done(null), 120);
        D.emit('mode');
      });
    }

    // ================= filter =================
    showFilter(focus = true) {
      const f = $('#filter');
      f.hidden = false; f.querySelector('input').value = this.tab.filter;
      if (focus) f.querySelector('input').focus();
      D.emit('mode');
    }
    hideFilter(silent) {
      const f = $('#filter');
      f.hidden = true;
      if (!silent) { this.tab.filter = ''; this.applyView(this.tab); this.renderList(); this.renderStatus(); this.focusList(); }
    }

    // ================= editor =================
    editor({ stack, node, name, text }) {
      return new Promise(resolve => {
        const ed = $('#editor'), ta = $('#ed-text'), gut = $('#ed-gutter'), st = $('#ed-status'), msg = $('#ed-msg');
        const parent = node ? stack[stack.length - 2] : stack[stack.length - 1];
        const path = node ? this.vfs.pathOf(stack) : this.vfs.childPath(stack, { name });
        let saved = text, cur = node, confirming = false;
        $('#ed-title').textContent = path;
        ta.value = text; ed.hidden = false; D.emit('mode');
        ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0;

        const flash = (m, cls = '') => { msg.textContent = m; msg.className = cls; };
        const update = () => {
          const lines = ta.value.split('\n');
          if (gut.childElementCount !== lines.length) gut.textContent = lines.map((_, i) => i + 1).join('\n');
          const before = ta.value.slice(0, ta.selectionStart).split('\n');
          st.textContent = `Ln ${before.length}, Col ${before[before.length - 1].length + 1} · ${lines.length} lines · ${D.fmtSize(new Blob([ta.value]).size)}${ta.value !== saved ? ' · modified' : ''}`;
          gut.scrollTop = ta.scrollTop;
        };
        const save = async () => {
          flash('writing…');
          try {
            if (cur) await this.api.writeText(cur.id, ta.value, cur.mime && cur.mime.startsWith('text/') ? cur.mime : 'text/plain');
            else cur = D.norm(await this.api.createFile(name, parent.tid, 'text/plain', new Blob([ta.value], { type: 'text/plain' })));
            saved = ta.value;
            this.vfs.invalidate(parent.tid);
            flash(`[ wrote ${ta.value.split('\n').length} lines ]`, 'ok');
            return true;
          } catch (e) { flash('[ error: ' + e.message + ' ]', 'err'); return false; }
          finally { update(); }
        };
        const close = () => {
          ed.hidden = true;
          ta.removeEventListener('keydown', key); ta.removeEventListener('input', update);
          ta.removeEventListener('scroll', update); ta.removeEventListener('click', update);
          $('#ed-close').onclick = $('#ed-save').onclick = null;
          D.emit('mode');
          if (this.prefs.term) this.term.focus(); else this.focusList();
          resolve();
        };
        const exit = () => {
          if (ta.value === saved) return close();
          confirming = true;
          flash('Save modified buffer?  Y yes · N no · Esc cancel', 'warn');
        };
        const key = async e => {
          const k = e.key.toLowerCase();
          if (confirming) {
            e.preventDefault();
            if (k === 'y') { confirming = false; if (await save()) close(); }
            else if (k === 'n') { confirming = false; close(); }
            else if (k === 'escape' || (e.ctrlKey && k === 'c')) { confirming = false; flash(''); }
            return;
          }
          if (e.ctrlKey && (k === 's' || k === 'o')) { e.preventDefault(); save(); }
          else if ((e.ctrlKey && k === 'x') || k === 'escape') { e.preventDefault(); exit(); }
          else if (k === 'tab') {
            e.preventDefault();
            const s = ta.selectionStart;
            ta.setRangeText('  ', s, ta.selectionEnd, 'end'); update();
          } else requestAnimationFrame(update);
        };
        ta.addEventListener('keydown', key); ta.addEventListener('input', update);
        ta.addEventListener('scroll', update); ta.addEventListener('click', update);
        $('#ed-close').onclick = exit; $('#ed-save').onclick = save;
        flash(cur ? '' : '[ new file ]', 'dim');
        update();
      });
    }

    // ================= help / menu =================
    showHelp(v) {
      const h = $('#help');
      h.hidden = v === undefined ? !h.hidden : !v;
      if (h.hidden) this.focusList();
    }

    menu(x, y, items) {
      const m = $('#ctxmenu');
      m.innerHTML = items.map((it, i) => it === '-' ? '<div class="sep"></div>'
        : `<div class="mi${it[3] ? ' ' + it[3] : ''}" data-i="${i}"><span>${esc(it[0])}</span><kbd>${esc(it[1] || '')}</kbd></div>`).join('');
      m.hidden = false;
      const r = m.getBoundingClientRect();
      m.style.left = Math.min(x, window.innerWidth - r.width - 6) + 'px';
      m.style.top = Math.min(y, window.innerHeight - r.height - 6) + 'px';
      m.onclick = e => {
        const el = e.target.closest('.mi');
        if (!el) return;
        m.hidden = true;
        Promise.resolve(items[+el.dataset.i][2]()).catch(err => D.toast(err.message, 'err'));
      };
    }
    menuFor(n) {
      const inTrash = this.here().v === 'trash';
      if (!n) {
        const w = this.vfs.writable(this.here());
        return [
          ...(w ? [['New folder', 'N', () => this.newFolder()], ['New Google Doc', '', () => this.newNative('doc')], ['New Google Sheet', '', () => this.newNative('sheet')], ['New Google Slides', '', () => this.newNative('slides')], ['Upload files…', 'u', () => this.upload()], '-'] : []),
          ...(this.clip && w ? [[`Paste ${this.clip.nodes.length} item(s)`, 'Ctrl+V', () => this.paste()]] : []),
          ['Open in new browser tab', 'T', () => this.openBrowserTab(this.here())],
          ['Refresh', 'R', () => this.exec('refresh')],
          ['Open terminal here', ':', () => this.toggleTerm(true)],
          ['Pin this folder', 'P', () => this.pin(this.cwd())],
          ['Copy link', '', () => this.copyLink(this.here())],
          ['Open in classic Drive', 'o', () => this.openClassic()],
        ];
      }
      if (inTrash) return [['Restore', '', () => this.restore()], ['Delete forever…', 'Del', () => this.trash(), 'danger']];
      const multi = this.tab.sel.size > 1;
      const items = [
        ['Open', '↵', () => this.open(n)],
        ...(n.dir ? [['Open in new tab', 'Middle-click', () => this.newTab([...this.cwd(), n])], ['Open in new browser tab', 'T', () => this.openBrowserTab(n)]] : []),
        [n.dir ? 'Open in classic Drive' : 'Open in Google Drive', 'o', () => this.openExternal(n)],
      ];
      if (!n.dir && !D.isNative(n) && D.isTextLike(n)) items.push(['Edit in nano', 'e', () => this.edit()]);
      if (n.v) return items;
      items.push('-',
        ...(multi ? [] : [['Rename', 'r', () => this.rename()]]),
        ['Copy', 'Ctrl+C', () => this.yank('copy')],
        ['Cut', 'Ctrl+X', () => this.yank('cut')],
        ...(this.clip && n.dir ? [['Paste into', '', async () => { await this.navigate([...this.cwd(), n]); this.paste(); }]] : []),
        [n.starred ? 'Unstar' : 'Star', 's', () => this.star()],
        '-',
        ...(n.dir ? [] : [['Download', 'D', () => this.download()]]),
        ['Copy link', 'c', () => this.copyLink()],
        ['Copy path', 'Y', () => this.copyPath()],
        ['Copy id', '', () => D.copy(n.id).then(() => D.toast('id copied'))],
        n.dir ? ['cd in terminal', '', () => { this.toggleTerm(true); this.exec(`cd ${this.ref(n)}`); }] : ['stat in terminal', '', () => { this.toggleTerm(true); this.exec(`stat ${this.ref(n)}`); }],
        ...(n.dir ? [['Pin to sidebar', 'P', () => this.pin([...this.cwd(), n])]] : []),
        ['Revision log', '', () => { this.toggleTerm(true); this.exec(`log ${this.ref(n)}`); }],
        '-',
        [multi ? `Trash ${this.tab.sel.size} items` : 'Move to trash', 'Del', () => this.trash(), 'danger'],
      );
      return items;
    }

    // ================= rendering =================
    render() {
      if (!this.tab) return;
      this.renderTabs(); this.renderCrumbs(); this.renderList(); this.renderInspector(); this.renderStatus(); this.renderRailActive();
      this.term.renderPrompt();
      this.syncLoc();
    }

    renderTabs() {
      const el = $('#tabs');
      el.innerHTML = this.tabs.map((t, i) => {
        const n = t.stack[t.stack.length - 1];
        const name = n.label || n.name;
        return `<div class="tab${i === this.active ? ' on' : ''}" data-t="${i}"><span class="tn">${esc(name)}</span><span class="tx" title="Close tab" data-x="${i}">×</span></div>`;
      }).join('') + '<div class="tab-new" title="New tab">+</div>';
    }

    renderCrumbs() {
      const s = this.cwd();
      let html = s.length === 1 ? `<span class="cr last" data-crumb="0">/</span>` : '';
      s.slice(1).forEach((n, j) => {
        const i = j + 1;
        const name = n.v === 'mydrive' ? '~' : n.name;
        if (i === 1 && n.v !== 'mydrive') html += `<span class="cr" data-crumb="0">/</span>`;
        html += (i > 1 ? '<span class="sep">/</span>' : '') + `<span class="cr${i === s.length - 1 ? ' last' : ''}" data-crumb="${i}">${esc(name)}</span>`;
      });
      $('#crumbs').innerHTML = html;
    }

    renderHead() {
      const { sortKey, sortRev } = this.prefs;
      const natural = NATURAL.has(this.here().v) && !this.tab.sorted;
      $('#listhead').innerHTML = COLS.map(([k, l]) => `<span class="c-${k === 'type' ? 'tag' : k}" data-sort="${k}">${l}${!natural && k === sortKey ? (sortRev ? ' ↑' : ' ↓') : ''}</span>`).join('');
    }

    typeOf(n) { return n.v ? '' : n.dir ? 'dir' : D.kind(n).tag.toLowerCase(); }

    rowHTML(n, i, cut) {
      const t = this.tab;
      const cls = `row${n.dir ? ' dir' : ''}${t.sel.has(n.id) ? ' sel' : ''}${cut && cut.has(n.id) ? ' cut' : ''}${n.trashed && this.here().v !== 'trash' ? ' trashed' : ''}`;
      const badges = (n.link ? '<span class="badge">↗</span>' : '') + (n.starred ? '<span class="star">★</span>' : '');
      return `<div class="${cls}" data-i="${i}" draggable="${!n.v}">`
        + `<span class="c-name"><span class="nm">${D.hl(n.name, t.marks.get(n.id))}${n.dir ? '<i>/</i>' : ''}</span>${badges}</span>`
        + `<span class="c-tag">${esc(this.typeOf(n))}</span>`
        + `<span class="c-size">${n.dir ? '' : D.fmtSize(n.size)}</span>`
        + `<span class="c-mtime">${n.mtime ? D.relTime(n.mtime) : ''}</span></div>`;
    }
    tileHTML(n, i, cut) {
      const t = this.tab;
      const thumb = n.thumb && !n.dir ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(n.thumb)}" alt="">` : '';
      return `<div class="tile${n.dir ? ' dir' : ''}${t.sel.has(n.id) ? ' sel' : ''}${cut && cut.has(n.id) ? ' cut' : ''}" data-i="${i}" draggable="${!n.v}">`
        + `<div class="thumb">${thumb}<span class="big">${esc(this.typeOf(n))}</span>${n.starred ? '<span class="star">★</span>' : ''}</div>`
        + `<div class="tname">${D.hl(n.name, t.marks.get(n.id))}${n.dir ? '/' : ''}</div></div>`;
    }

    renderList() {
      const t = this.tab, list = $('#list'), grid = this.prefs.view === 'grid';
      list.className = grid ? 'grid' : 'rows';
      $('#listhead').hidden = grid;
      this.renderHead();
      if (t.loading && !t.view.length) { list.innerHTML = `<div class="state">loading…</div>`; return; }
      if (t.error) { list.innerHTML = `<div class="state err">${esc(t.error)}<br><br><button class="btn" data-retry>retry</button></div>`; return; }
      if (!t.view.length) { list.innerHTML = `<div class="state">${t.filter ? 'no match' : 'empty'}</div>`; return; }
      const cut = this.clip && this.clip.mode === 'cut' ? new Set(this.clip.nodes.map(n => n.id)) : null;
      list.innerHTML = t.view.map((n, i) => (grid ? this.tileHTML(n, i, cut) : this.rowHTML(n, i, cut))).join('');
      this.paintCursor();
    }
    paintCursor(scroll = true) {
      const list = $('#list');
      const old = list.querySelector('.cur');
      if (old) old.classList.remove('cur');
      const el = list.children[this.tab.cursor];
      if (el && el.dataset.i !== undefined) {
        el.classList.add('cur');
        if (scroll) el.scrollIntoView({ block: 'nearest' });
      }
    }
    paintSel() {
      const t = this.tab;
      for (const el of $('#list').children) if (el.dataset.i !== undefined) el.classList.toggle('sel', t.sel.has(t.view[+el.dataset.i].id));
    }
    setCursor(i, { extend = false } = {}) {
      const t = this.tab, n = t.view.length;
      if (!n) return;
      i = Math.max(0, Math.min(n - 1, i));
      if (extend) {
        const a = t.anchor ?? t.cursor;
        t.anchor = a;
        t.sel = new Set(t.view.slice(Math.min(a, i), Math.max(a, i) + 1).map(x => x.id));
        this.paintSel();
      } else t.anchor = i;
      t.cursor = i;
      this.paintCursor();
      this.renderInspector(); this.renderStatus();
    }
    pageSize() {
      const row = $('#list').firstElementChild;
      const h = row ? row.getBoundingClientRect().height : 28;
      const cols = this.prefs.view === 'grid' ? this.gridCols() : 1;
      return Math.max(1, Math.floor($('#list').clientHeight / h) * cols);
    }
    gridCols() {
      const els = $('#list').children;
      if (els.length < 2) return 1;
      const top = els[0].getBoundingClientRect().top;
      let c = 0;
      for (const el of els) { if (el.getBoundingClientRect().top !== top) break; c++; }
      return Math.max(1, c);
    }

    renderInspector() {
      if (!this.prefs.insp) return;
      const box = $('#inspector'), t = this.tab;
      clearTimeout(this._peekT);
      if (t.sel.size > 1) {
        const nodes = t.view.filter(n => t.sel.has(n.id));
        const size = nodes.reduce((s, n) => s + (n.size || 0), 0);
        box.innerHTML = `<div class="i-name">${nodes.length} selected</div><dl class="kv"><dt>size</dt><dd>${D.fmtSize(size)}</dd></dl>`;
        return;
      }
      const n = this.cur() || this.here();
      const kv = [
        ['type', this.typeOf(n)], ['size', n.dir ? null : D.fmtSize(n.size)],
        ['modified', n.mtime && D.fmtDate(n.mtime)], ['owner', n.owner],
      ].filter(([, v]) => v && v !== '-');
      const idRow = n.v ? '' : `<dt>id</dt><dd class="mono-id" data-a="copyid" title="copy">${esc(n.id)}</dd>`;
      const text = !n.dir && !D.isNative(n) && D.isTextLike(n) && (n.size || 0) < 1e6;
      box.innerHTML = `<div class="i-name">${esc(n.name || '/')}${n.dir ? '/' : ''}</div>
        ${n.thumb && !n.dir ? `<div class="i-thumb"><img referrerpolicy="no-referrer" src="${esc(n.thumb)}" alt=""></div>` : ''}
        <dl class="kv">${kv.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('')}${idRow}</dl>
        ${text ? `<pre class="i-peek" id="peek"></pre>` : ''}`;
      if (text) this._peekT = setTimeout(() => this.peek(n), 220);
    }
    async peek(n) {
      const key = n.id + n.mtime;
      let txt = this.peekCache.get(key);
      if (txt === undefined) {
        try { txt = (await this.api.readText(n)).slice(0, 6000); } catch (e) { txt = e.message; }
        this.peekCache.set(key, txt);
      }
      const el = $('#peek');
      if (el && this.cur() === n) el.textContent = txt || '(empty)';
    }

    renderStatus() {
      if (!this.tab) return;
      const t = this.tab;
      $('#sb-mode').textContent = this.mode();
      const count = t.view.length !== t.items.length ? `${t.view.length}/${t.items.length}` : String(t.items.length);
      $('#sb-main').textContent = `${count} items${t.sel.size ? ` · ${t.sel.size} selected` : ''}`;
      $('#sb-clip').textContent = this.clip ? `${this.clip.nodes.length} ${this.clip.mode === 'cut' ? 'cut' : 'copied'}` : '';
      $('#sb-api').textContent = this.api.mode === 'demo' ? 'demo' : '';
    }
    mode() {
      if (this.mini) return 'prompt';
      if (this.palette && this.palette.open) return 'search';
      if (!$('#editor').hidden) return 'edit';
      const a = document.activeElement;
      if (a && a.id === 'term-in') return this.term.busy ? 'running' : 'term';
      if (a && a.closest && a.closest('#filter')) return 'filter';
      if (this.tab && this.tab.sel.size) return 'select';
      return 'normal';
    }
    renderNet(n) { $('#netlight').classList.toggle('on', n > 0); }
    renderUser() { /* account info lives in `whoami` / `df` */ }
    tick() {
      $('#clock').textContent = new Date().toTimeString().slice(0, 5);
    }

    renderRail() {
      $('#rail-mounts').innerHTML = D.MOUNTS.map(m => `<div class="ri" data-mount="${m.v}"><span class="rl">${m.v === 'mydrive' ? '~' : esc(m.name)}</span></div>`).join('');
      $('#rail-pins').innerHTML = this.pins.map((p, i) => `<div class="ri" data-pin="${i}" title="${esc(p.path)}"><span class="rl">${esc(p.name)}</span><span class="rx" data-unpin="${i}">×</span></div>`).join('');
      this.renderRailActive();
    }
    renderRailActive() {
      if (!this.tab) return;
      const s = this.cwd(), top = s[1], here = s[s.length - 1];
      document.querySelectorAll('#rail .ri').forEach(el => {
        const on = el.dataset.mount ? !!top && top.v === el.dataset.mount
          : el.dataset.pin !== undefined && this.pins[+el.dataset.pin] && this.pins[+el.dataset.pin].tid === here.tid;
        el.classList.toggle('on', on);
      });
    }

    focusList() { const l = $('#list'); if (document.activeElement !== l) l.focus({ preventScroll: true }); D.emit('mode'); }

    // ================= events =================
    bindUI() {
      const list = $('#list');
      document.addEventListener('keydown', e => this.onKey(e));
      document.addEventListener('focusin', () => D.emit('mode'));
      document.addEventListener('mousedown', e => { if (!e.target.closest('#ctxmenu')) $('#ctxmenu').hidden = true; });
      window.addEventListener('resize', () => this.setTermHeight(this.prefs.termH));

      list.addEventListener('click', e => {
        if (e.target.closest('[data-retry]')) return this.load(this.tab, { fresh: true });
        const r = e.target.closest('[data-i]');
        const t = this.tab;
        if (!r) { if (t.sel.size) { t.sel.clear(); this.paintSel(); this.renderInspector(); this.renderStatus(); } return; }
        const i = +r.dataset.i;
        if (e.shiftKey) return this.setCursor(i, { extend: true });
        if (e.ctrlKey || e.metaKey) {
          const id = t.view[i].id;
          if (!t.sel.size && this.cur() && i !== t.cursor) t.sel.add(this.cur().id);
          t.sel.has(id) ? t.sel.delete(id) : t.sel.add(id);
          this.paintSel(); return this.setCursor(i);
        }
        if (t.sel.size) { t.sel.clear(); this.paintSel(); }
        this.setCursor(i);
      });
      list.addEventListener('dblclick', e => { const r = e.target.closest('[data-i]'); if (r) this.open(this.tab.view[+r.dataset.i]); });
      // Middle-click opens a folder in a new tab, like links in a browser.
      const middle = (box, find) => {
        $(box).addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); }); // no autoscroll
        $(box).addEventListener('auxclick', e => { if (e.button !== 1) return; const st = find(e); if (st) this.newTab(st); });
      };
      middle('#list', e => {
        const r = e.target.closest('[data-i]'), n = r && this.tab.view[+r.dataset.i];
        if (n && !n.dir) this.openExternal(n);
        return n && n.dir ? [...this.cwd(), n] : null;
      });
      middle('#crumbs', e => { const c = e.target.closest('[data-crumb]'); return c && this.cwd().slice(0, +c.dataset.crumb + 1); });
      middle('#rail-mounts', e => { const m = e.target.closest('[data-mount]'); return m && [D.ROOT, D.MOUNT[m.dataset.mount]]; });

      document.addEventListener('paste', e => {
        if (e.target.closest && e.target.closest('input, textarea')) return;
        if (!$('#editor').hidden || !$('#help').hidden || this.palette.open) return;
        e.preventDefault();
        const files = [...e.clipboardData.files];
        const p = files.length ? (this.requireWritable() ? this.uploadFiles(files, this.here()) : null) : this.paste();
        Promise.resolve(p).catch(err => D.toast(err.message, 'err'));
      });

      list.addEventListener('contextmenu', e => {
        e.preventDefault();
        const r = e.target.closest('[data-i]');
        let n = null;
        if (r) {
          const i = +r.dataset.i; n = this.tab.view[i];
          if (!this.tab.sel.has(n.id)) { this.tab.sel.clear(); this.paintSel(); }
          this.setCursor(i);
        }
        this.menu(e.clientX, e.clientY, this.menuFor(n));
      });
      list.addEventListener('error', e => {
        if (e.target.tagName === 'IMG') e.target.remove();
      }, true);
      $('#inspector').addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.closest('.i-thumb').remove(); }, true);

      $('#listhead').addEventListener('click', e => { const s = e.target.closest('[data-sort]'); if (s) this.setSort(s.dataset.sort); });

      $('#inspector').addEventListener('click', e => {
        const a = e.target.closest('[data-a]');
        if (!a) return;
        const n = this.cur() || this.here();
        ({
          open: () => this.open(n), get: () => this.download(), edit: () => this.edit(), link: () => this.copyLink(),
          star: () => this.star(), rename: () => this.rename(), trash: () => this.trash(),
          yank: () => this.yank('copy'), cut: () => this.yank('cut'),
          copyid: () => D.copy(n.id).then(() => D.toast('id copied')),
        })[a.dataset.a]();
      });

      $('#tabs').addEventListener('click', e => {
        const x = e.target.closest('[data-x]');
        if (x) return this.closeTab(+x.dataset.x);
        const t = e.target.closest('[data-t]');
        if (t) return this.switchTab(+t.dataset.t);
        if (e.target.closest('.tab-new')) this.newTab();
      });
      $('#tabs').addEventListener('auxclick', e => { const t = e.target.closest('[data-t]'); if (t && e.button === 1) this.closeTab(+t.dataset.t); });

      $('#crumbs').addEventListener('click', e => {
        const c = e.target.closest('[data-crumb]');
        if (c) return this.navigate(this.cwd().slice(0, +c.dataset.crumb + 1));
      });
      $('#crumbs').addEventListener('dblclick', () => this.jumpPath());

      $('#rail').addEventListener('click', e => {
        const un = e.target.closest('[data-unpin]');
        if (un) { e.stopPropagation(); return this.unpin(this.pins[+un.dataset.unpin].tid); }
        const m = e.target.closest('[data-mount]');
        if (m) return this.navigate([D.ROOT, D.MOUNT[m.dataset.mount]]);
        const p = e.target.closest('[data-pin]');
        if (p) return this.goPin(this.pins[+p.dataset.pin]).catch(err => D.toast(err.message, 'err'));
      });
      $('#help').addEventListener('click', e => { if (e.target === $('#help') || e.target.closest('[data-close]')) this.showHelp(false); });

      const fin = $('#filter input');
      fin.addEventListener('input', () => {
        this.tab.filter = fin.value; this.tab.cursor = 0;
        this.applyView(this.tab); this.renderList(); this.renderInspector(); this.renderStatus();
      });
      fin.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); this.hideFilter(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (!fin.value) this.hideFilter(); else if (this.tab.view.length === 1) this.open(this.tab.view[0]); else this.focusList(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); this.setCursor(this.tab.cursor + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); this.setCursor(this.tab.cursor - 1); }
      });
      $('#filter .fx').addEventListener('click', () => this.hideFilter());

      this.bindDnD();
    }

    jumpPath() {
      const p = this.vfs.pathOf(this.cwd());
      this.palette.show(p.endsWith('/') ? p : p + '/');
    }

    // ---------- drag & drop ----------
    dropTarget(el) {
      if (!el || !el.closest) return null;
      const row = el.closest('#list [data-i]');
      if (row) {
        const n = this.tab.view[+row.dataset.i];
        if (n.v === 'trash') return { el: row, kind: 'trash' };
        if (n.v === 'starred') return { el: row, kind: 'star' };
        if (n.dir && this.vfs.writable(n)) return { el: row, kind: 'dir', stack: [...this.cwd(), n] };
      }
      const tb = el.closest('#tabs [data-t]');
      if (tb) {
        const st = this.tabs[+tb.dataset.t].stack;
        return this.vfs.writable(st[st.length - 1]) ? { el: tb, kind: 'dir', stack: st } : null;
      }
      // Dragged in from another tab: anywhere in the list means "this folder".
      if (this.drag && el.closest('#listwrap')) {
        const src = this.drag.stack, dst = this.here();
        return src[src.length - 1].tid !== dst.tid && this.vfs.writable(dst) ? { el: $('#listwrap'), kind: 'dir', stack: this.cwd() } : null;
      }
      const m = el.closest('#rail [data-mount]');
      if (m) {
        const v = m.dataset.mount;
        if (v === 'mydrive') return { el: m, kind: 'dir', stack: [D.ROOT, D.MOUNT.mydrive] };
        if (v === 'trash') return { el: m, kind: 'trash' };
        if (v === 'starred') return { el: m, kind: 'star' };
        return null;
      }
      const p = el.closest('#rail [data-pin]');
      if (p) return { el: p, kind: 'pin', pin: this.pins[+p.dataset.pin] };
      const c = el.closest('#crumbs [data-crumb]');
      if (c) {
        const st = this.cwd().slice(0, +c.dataset.crumb + 1);
        if (this.vfs.writable(st[st.length - 1])) return { el: c, kind: 'dir', stack: st };
      }
      return null;
    }
    bindDnD() {
      const list = $('#list'), dz = $('#dropzone');
      let hot = null, dzT = null, tabT = null, tabI = -1;
      // Hovering a tab while dragging switches to it.
      const hoverTab = i => {
        if (i === tabI) return;
        clearTimeout(tabT); tabI = i;
        if (i >= 0 && i !== this.active) tabT = setTimeout(() => this.switchTab(i), 600);
      };
      const setHot = el => { if (hot === el) return; if (hot) hot.classList.remove('drop'); hot = el; if (hot) hot.classList.add('drop'); };
      const hideDz = () => { dz.hidden = true; };

      list.addEventListener('dragstart', e => {
        const r = e.target.closest('[data-i]');
        if (!r) return;
        const t = this.tab, n = t.view[+r.dataset.i];
        if (!t.sel.has(n.id)) { t.sel = new Set([n.id]); t.cursor = +r.dataset.i; this.paintSel(); this.paintCursor(false); }
        this.drag = { nodes: this.mutable(this.targets()), stack: this.cwd().slice() };
        e.dataTransfer.effectAllowed = 'copyMove';
        e.dataTransfer.setData('text/plain', this.drag.nodes.map(x => this.urlOf(x)).join('\n'));
        const g = $('#dragghost');
        g.textContent = this.drag.nodes.length === 1 ? this.drag.nodes[0].name : `${this.drag.nodes.length} items`;
        e.dataTransfer.setDragImage(g, -12, -8);
      });
      const endDrag = () => { this.drag = null; setHot(null); hoverTab(-1); };
      list.addEventListener('dragend', endDrag);
      // Switching tabs removes the dragged row, and then dragend never fires.
      document.addEventListener('mousemove', () => { if (this.drag) endDrag(); });

      document.addEventListener('dragover', e => {
        const files = !this.drag && [...e.dataTransfer.types].includes('Files');
        if (!this.drag && !files) return;
        const over = e.target.closest && e.target.closest('#tabs [data-t]');
        hoverTab(over ? +over.dataset.t : -1);
        const t = this.dropTarget(e.target);
        if (t && (files ? t.kind === 'dir' || t.kind === 'pin' : true)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = this.drag && (e.ctrlKey || e.altKey) ? 'copy' : this.drag ? 'move' : 'copy';
          setHot(t.el); hideDz();
          return;
        }
        setHot(null);
        if (files && e.target.closest('#listwrap') && this.vfs.writable(this.here())) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          dz.hidden = false;
          $('#dz-path').textContent = this.vfs.pathOf(this.cwd());
          clearTimeout(dzT); dzT = setTimeout(hideDz, 200);
        }
      });
      document.addEventListener('drop', async e => {
        const t = this.dropTarget(e.target);
        const drag = this.drag;
        const files = [...(e.dataTransfer.files || [])];
        setHot(null); hideDz(); hoverTab(-1); this.drag = null;
        if (!t && !(files.length && e.target.closest('#listwrap'))) return;
        e.preventDefault();
        try {
          if (drag) {
            const refs = drag.nodes.map(n => this.ref(n, drag.stack)).join(' ');
            if (!refs) return;
            if (t.kind === 'trash') return this.exec(`rm -r ${refs}`);
            if (t.kind === 'star') return this.exec(`star ${refs}`);
            const dest = t.kind === 'pin' ? (await this.vfs.resolve('id:' + t.pin.tid, this.cwd())) : t.stack;
            const copy = e.ctrlKey || e.altKey;
            return await this.exec(`${copy ? 'cp -r' : 'mv'} ${refs} ${D.escArg(this.vfs.pathOf(dest))}`);
          }
          if (files.length) {
            let dir = this.here();
            if (t && t.kind === 'dir') dir = t.stack[t.stack.length - 1];
            if (t && t.kind === 'pin') { const st = await this.vfs.resolve('id:' + t.pin.tid, this.cwd()); dir = st[st.length - 1]; }
            await this.uploadFiles(files, dir);
          }
        } catch (err) { D.toast(err.message, 'err'); }
      });
    }

    // ---------- keyboard ----------
    onKey(e) {
      const k = e.key, ctrl = e.ctrlKey || e.metaKey;
      const field = e.target.closest && e.target.closest('input, textarea');

      if (ctrl && !e.shiftKey && (k === 'k' || k === 'K' || k === 'p' || k === 'P')) {
        e.preventDefault();
        if (!$('#editor').hidden) return;
        return this.palette.open ? this.palette.close() : this.palette.show();
      }
      if (e.ctrlKey && (e.code === 'Backquote' || k === '`')) { e.preventDefault(); return this.toggleTerm(); }
      if (field) return;
      if (!$('#ctxmenu').hidden && k === 'Escape') { $('#ctxmenu').hidden = true; return; }
      if (!$('#help').hidden) { if (k === 'Escape' || k === '?' || k === 'q') { e.preventDefault(); this.showHelp(false); } return; }
      if (!$('#editor').hidden || this.palette.open) return;

      const t = this.tab, n = this.cur();
      const run = (fn, ...a) => { e.preventDefault(); Promise.resolve(fn.apply(this, a)).catch(err => D.toast(err.message, 'err')); };

      if (e.altKey) {
        if (k === 'ArrowLeft') return run(this.back);
        if (k === 'ArrowRight') return run(this.forward);
        if (k === 'ArrowUp') return run(this.up);
        if (/^[1-9]$/.test(k)) return run(this.switchTab, +k - 1);
        return;
      }
      if (ctrl) {
        if (k === 'a') { e.preventDefault(); t.sel = new Set(t.view.map(x => x.id)); this.paintSel(); this.renderInspector(); return this.renderStatus(); }
        if (k === 'c' && !String(window.getSelection())) return run(this.yank, 'copy');
        if (k === 'x') return run(this.yank, 'cut');
        if (k === 'v') return; // the 'paste' event handles it
        if (k === 'd') return run(this.setCursor, t.cursor + (this.pageSize() >> 1));
        if (k === 'u') return run(this.setCursor, t.cursor - (this.pageSize() >> 1));
        if (k === 'l') return run(this.jumpPath);
        if (k === 'r') return run(this.reload);
        return;
      }

      if (this.keybuf === 'g') {
        this.keybuf = '';
        const go = v => run(this.navigate, [D.ROOT, D.MOUNT[v]]);
        if (k === 'g') return run(this.setCursor, 0);
        if (k === 'h' || k === '~') return go('mydrive');
        if (k === 's') return go('shared');
        if (k === '*') return go('starred');
        if (k === 'r') return go('recent');
        if (k === 'H') return go('hot');
        if (k === 'd') return go('drives');
        if (k === 'x') return go('trash');
        if (k === '/') return run(this.navigate, [D.ROOT]);
        if (k === 't') return run(this.switchTab, (this.active + 1) % this.tabs.length);
        if (k === 'T') return run(this.switchTab, (this.active - 1 + this.tabs.length) % this.tabs.length);
        return;
      }

      const grid = this.prefs.view === 'grid';
      const step = grid ? this.gridCols() : 1;
      const ext = e.shiftKey;
      switch (k) {
        case 'j': case 'ArrowDown': return run(this.setCursor, t.cursor + step, { extend: ext && k === 'ArrowDown' });
        case 'k': case 'ArrowUp': return run(this.setCursor, t.cursor - step, { extend: ext && k === 'ArrowUp' });
        case 'J': return run(this.setCursor, t.cursor + 1, { extend: true });
        case 'K': return run(this.setCursor, t.cursor - 1, { extend: true });
        case 'ArrowRight': if (grid) return run(this.setCursor, t.cursor + 1); // falls through
        case 'l': return n && n.dir ? run(this.open, n) : undefined;
        case 'ArrowLeft': if (grid) return run(this.setCursor, t.cursor - 1); // falls through
        case 'h': case 'Backspace': return run(this.up);
        case 'Enter': return run(this.open, n);
        case 'PageDown': return run(this.setCursor, t.cursor + this.pageSize());
        case 'PageUp': return run(this.setCursor, t.cursor - this.pageSize());
        case 'Home': return run(this.setCursor, 0);
        case 'End': case 'G': return run(this.setCursor, t.view.length - 1);
        case 'g': e.preventDefault(); this.keybuf = 'g'; clearTimeout(this._kbT); this._kbT = setTimeout(() => { this.keybuf = ''; }, 900); return;
        case ' ':
          e.preventDefault();
          if (n) { t.sel.has(n.id) ? t.sel.delete(n.id) : t.sel.add(n.id); this.paintSel(); this.setCursor(t.cursor + 1); }
          return;
        case 'Escape':
          e.preventDefault();
          if (t.filter) return this.hideFilter();
          if (t.sel.size) { t.sel.clear(); this.paintSel(); this.renderInspector(); return this.renderStatus(); }
          if (this.clip) return this.setClip(null);
          return;
        case '/': return run(this.showFilter);
        case ':': e.preventDefault(); return this.toggleTerm(true);
        case '?': return run(this.showHelp);
        case 'N': return run(this.newFolder);
        case 'n': e.preventDefault(); return this.palette.show('>new ');
        case 'r': case 'F2': return run(this.rename);
        case 'Delete': case 'd': return run(this.trash);
        case 'y': return run(this.yank, 'copy');
        case 'x': return run(this.yank, 'cut');
        case 'p': return run(this.paste);
        case 's': return run(this.star);
        case 'i': return run(this.toggleInspector);
        case 'o': return run(this.openExternal, n || this.here());
        case 'c': return run(this.copyLink);
        case 'Y': return run(this.copyPath);
        case 'e': return run(this.edit);
        case 'v': return run(this.toggleView);
        case 'S': return run(this.cycleSort);
        case 'O': return run(this.setSort, null, true);
        case 'R': case 'F5': e.preventDefault(); return this.exec('refresh');
        case 'u': return run(this.upload);
        case 'D': return run(this.download);
        case 'P': {
          e.preventDefault();
          const here = this.here();
          return this.pins.some(p => p.tid === here.tid) ? this.unpin(here.tid) : this.pin(this.cwd());
        }
        case 't': return run(this.newTab);
        case 'T': return run(this.openBrowserTab, n && n.dir ? n : this.here());
        case 'W': return run(this.closeTab);
        case '[': return run(this.switchTab, (this.active - 1 + this.tabs.length) % this.tabs.length);
        case ']': return run(this.switchTab, (this.active + 1) % this.tabs.length);
        case '-': return run(this.back);
        default:
          if (/^[1-7]$/.test(k)) return run(this.navigate, [D.ROOT, D.MOUNTS[+k - 1]]);
      }
    }
  }

  D.OS = OS;
})();
