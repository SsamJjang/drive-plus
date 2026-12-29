// term.js: the terminal panel, a view over the Shell.
'use strict';
(() => {
  const D = DOS, $ = D.$;

  class Term {
    constructor(os) {
      this.os = os; this.sh = os.shell;
      this.el = $('#term'); this.scroller = $('#term-scroll'); this.out = $('#term-out'); this.in = $('#term-in'); this.promptEl = $('#term-prompt');
      this.busy = false; this.asking = null; this.gen = 0; this.hi = null; this.draft = ''; this.max = 5000;
      this.queue = Promise.resolve();
      this.bind();
    }

    bind() {
      this.in.addEventListener('keydown', e => this.onKey(e));
      this.scroller.addEventListener('mouseup', () => { if (!String(window.getSelection())) this.focus(); });
      // Drag the top edge to resize.
      const grip = $('#term-grip');
      grip.addEventListener('pointerdown', e => {
        e.preventDefault(); grip.setPointerCapture(e.pointerId);
        const y0 = e.clientY, h0 = this.el.getBoundingClientRect().height;
        const move = ev => this.os.setTermHeight(h0 + (y0 - ev.clientY));
        const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); this.os.savePrefs(); };
        grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
      });
    }

    focus() { this.in.focus({ preventScroll: true }); }
    visible() { return !document.body.classList.contains('no-term'); }

    // ---- output ----
    write(line) { this.print(line); }
    print(line) {
      const div = document.createElement('div');
      div.className = 'tl' + (line.grid ? ' grid' : '');
      for (const [text, cls, act] of line.segs) {
        const s = document.createElement('span');
        s.textContent = text;
        if (cls) s.className = cls;
        if (act) { s.classList.add('act'); s.addEventListener('click', ev => { ev.stopPropagation(); act(); }); }
        div.appendChild(s);
      }
      this.out.appendChild(div);
      let extra = this.out.childElementCount - this.max;
      while (extra-- > 0) this.out.firstElementChild.remove();
      if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = null; this.scroller.scrollTop = this.scroller.scrollHeight; });
      if (!this.visible() && line.segs.some(s => s[1] === 'err')) D.toast(D.lineText(line), 'err', 6000);
    }
    clear() { this.out.textContent = ''; }

    promptSegs() {
      return [[this.os.vfs.pathOf(this.os.cwd()), 'p-path'], [' $ ', 'p-user']];
    }
    renderPrompt() {
      this.promptEl.textContent = '';
      requestAnimationFrame(() => { this.scroller.scrollTop = this.scroller.scrollHeight; });
      const segs = this.asking ? [[this.askQ, 'warn']] : this.busy ? [] : this.promptSegs();
      for (const [t, c] of segs) { const s = document.createElement('span'); s.textContent = t; s.className = c; this.promptEl.appendChild(s); }
      this.el.classList.toggle('busy', this.busy && !this.asking);
    }
    setInput(v) { this.in.value = v; this.focus(); this.in.setSelectionRange(v.length, v.length); }

    // ---- running ----
    // Commands run one at a time; GUI actions queue behind whatever's running.
    run(src, { echo = true } = {}) {
      const p = this.queue.then(() => this._run(src, echo));
      this.queue = p.catch(() => {});
      return p;
    }
    async _run(src, echo) {
      let line;
      try { line = this.sh.expandHistory(src); }
      catch (e) { if (echo) this.print({ segs: [...this.promptSegs(), [src]] }); this.print(D.T('dsh: ' + e.message, 'err')); return 1; }
      if (echo) this.print({ segs: [...this.promptSegs(), [src, 'cmd']] });
      if (line !== src) this.print(D.T(line, 'dim'));
      this.sh.remember(line);
      const gen = ++this.gen;
      this.busy = true; this.renderPrompt();
      D.emit('mode');
      const sink = { write: l => { if (this.gen === gen) this.print(l); } };
      let status = 0;
      try { status = await this.sh.run(line, sink); }
      finally {
        if (this.gen === gen) { this.busy = false; this.renderPrompt(); D.emit('mode'); }
      }
      return status;
    }

    interrupt() {
      if (this.asking) { const r = this.asking; this.asking = null; this.print(D.T(this.askQ + '^C', 'dim')); r(null); this.renderPrompt(); return; }
      if (this.busy) {
        this.sh.abort(); this.gen++; this.busy = false;
        this.print(D.T('^C', 'dim'));
        this.queue = Promise.resolve();
        this.renderPrompt(); D.emit('mode');
        return;
      }
      this.print({ segs: [...this.promptSegs(), [this.in.value], ['^C', 'dim']] });
      this.in.value = '';
    }

    // y/N style prompt. Falls back to the status-bar minibuffer when the terminal is hidden.
    ask(q) {
      if (!this.visible()) return this.os.ask(q.trim());
      return new Promise(res => {
        this.asking = res; this.askQ = q;
        this.renderPrompt(); this.focus();
      });
    }

    async onKey(e) {
      const k = e.key;
      if (k === 'Enter') {
        e.preventDefault();
        const v = this.in.value; this.in.value = '';
        if (this.asking) {
          const r = this.asking; this.asking = null;
          this.print({ segs: [[this.askQ, 'warn'], [v]] });
          this.renderPrompt(); r(v);
          return;
        }
        this.hi = null;
        if (!v.trim()) { if (!this.busy) this.print({ segs: this.promptSegs() }); return; }
        // Typeahead while busy queues behind the running command.
        this.run(v);
        return;
      }
      if (e.ctrlKey && (k === 'c' || k === 'C')) {
        if (String(window.getSelection()) && document.activeElement !== this.in) return;
        if (this.in.selectionStart !== this.in.selectionEnd) return;
        e.preventDefault(); this.interrupt(); return;
      }
      if (e.ctrlKey && (k === 'l' || k === 'L')) { e.preventDefault(); this.clear(); return; }
      if (e.ctrlKey && (k === 'u' || k === 'U')) { e.preventDefault(); this.in.value = this.in.value.slice(this.in.selectionStart); this.in.setSelectionRange(0, 0); return; }
      if (k === 'Escape') { e.preventDefault(); if (this.asking) this.interrupt(); else this.os.focusList(); return; }
      if (k === 'ArrowUp' || k === 'ArrowDown') {
        const h = this.sh.history;
        if (!h.length || this.asking) return;
        e.preventDefault();
        if (k === 'ArrowUp') {
          if (this.hi === null) { this.draft = this.in.value; this.hi = h.length; }
          this.hi = Math.max(0, this.hi - 1);
          this.setInput(h[this.hi]);
        } else {
          if (this.hi === null) return;
          this.hi++;
          if (this.hi >= h.length) { this.hi = null; this.setInput(this.draft); } else this.setInput(h[this.hi]);
        }
        return;
      }
      if (k === 'Tab') {
        e.preventDefault();
        if (this.asking) return;
        const v = this.in.value, caret = this.in.selectionStart;
        let r;
        try { r = await this.sh.complete(v, caret); } catch { return; }
        if (this.in.value !== v) return;
        if (r.replace) {
          const [s, end, text] = r.replace;
          this.in.value = v.slice(0, s) + text + v.slice(end);
          const pos = s + text.length;
          this.in.setSelectionRange(pos, pos);
        }
        if (r.options && r.options.length > 1) {
          this.print({ segs: [...this.promptSegs(), [v]] });
          this.print({ grid: true, segs: r.options.slice(0, 200).map(o => [o.label, o.node ? 'k-' + D.kind(o.node).k : 'acc']) });
        }
      }
    }
  }

  D.Term = Term;
})();
