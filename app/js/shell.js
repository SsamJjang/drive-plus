// shell.js: dsh, the DRIVE//OS shell. Quotes, escapes, globs, pipes, &&, ||, ;, > and >>.
'use strict';
(() => {
  const D = DOS;
  class ShellError extends Error {}
  const fail = m => { throw new ShellError(m); };

  // ---------- output lines ----------
  // A line is { segs: [[text, cssClass?, onClick?], ...], grid?: true }.
  const L = (...segs) => ({ segs: segs.map(s => (Array.isArray(s) ? s : [String(s)])) });
  const T = (text, cls) => ({ segs: [[String(text), cls]] });
  const textOf = l => l.segs.map(s => s[0]).join('');
  const toStrings = lines => (lines || []).flatMap(l => (l.grid ? l.segs.map(s => s[0]) : textOf(l).split('\n')));
  D.lineText = textOf;

  // ---------- lexer / parser ----------
  function tokenize(src) {
    const toks = []; let cur = null, glob = false, i = 0;
    const push = () => { if (cur !== null) toks.push({ t: 'w', v: cur, glob }); cur = null; glob = false; };
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t') { push(); i++; continue; }
      if (c === '|') { push(); if (src[i + 1] === '|') { toks.push({ t: 'op', v: '||' }); i += 2; } else { toks.push({ t: 'op', v: '|' }); i++; } continue; }
      if (c === '&' && src[i + 1] === '&') { push(); toks.push({ t: 'op', v: '&&' }); i += 2; continue; }
      if (c === ';') { push(); toks.push({ t: 'op', v: ';' }); i++; continue; }
      if (c === '>') { push(); if (src[i + 1] === '>') { toks.push({ t: 'op', v: '>>' }); i += 2; } else { toks.push({ t: 'op', v: '>' }); i++; } continue; }
      if (c === '#' && cur === null) break;
      if (cur === null) cur = '';
      if (c === '\\' && i + 1 < src.length) { cur += src[i + 1]; i += 2; continue; }
      if (c === '"' || c === "'") {
        const q = c; i++;
        while (i < src.length && src[i] !== q) {
          if (q === '"' && src[i] === '\\' && i + 1 < src.length) { cur += src[i + 1]; i += 2; } else cur += src[i++];
        }
        if (i >= src.length) fail('unexpected EOF while looking for matching `' + q + "'");
        i++; continue;
      }
      if (c === '*' || c === '?') glob = true;
      cur += c; i++;
    }
    push();
    return toks;
  }

  function parse(toks) {
    const chains = []; let pipe = [], words = [], redir = null;
    const endCmd = op => { if (!words.length) fail(`syntax error near unexpected token \`${op}'`); pipe.push(words); words = []; };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'w') { words.push(t); continue; }
      if (t.v === '|') { endCmd('|'); continue; }
      if (t.v === '>' || t.v === '>>') {
        const tgt = toks[++i];
        if (!tgt || tgt.t !== 'w') fail(`syntax error near unexpected token \`${t.v}'`);
        redir = { op: t.v, path: tgt.v }; continue;
      }
      endCmd(t.v); chains.push({ pipe, redir, sep: t.v }); pipe = []; redir = null;
    }
    const last = toks[toks.length - 1];
    if (last && last.t === 'op' && last.v !== ';') fail(`syntax error: unexpected end of input after \`${last.v}'`);
    if (words.length) endCmd('newline');
    if (pipe.length) chains.push({ pipe, redir, sep: null });
    return chains;
  }

  // Commands whose arguments are patterns or text, never paths.
  const NOGLOB = new Set(['grep', 'echo', 'find', 'select', 'alias', 'search', 'help', 'man']);
  const globRe = pat => new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');

  // ---------- command context ----------
  class Ctx {
    constructor(sh, name, args, stdin, out, tty, tok) {
      Object.assign(this, { sh, name, args, stdin, out, tty, tok, status: 0 });
      this.vfs = sh.vfs; this.api = sh.api; this.os = sh.os;
    }
    get aborted() { return this.sh.tok !== this.tok; }
    get piped() { return this.out !== this.tty; }
    print(...segs) { this.out.write(L(...segs)); }
    line(l) { this.out.write(l); }
    text(str, cls) { for (const s of String(str).split('\n')) this.out.write(T(s, cls)); }
    err(msg) { this.tty.write(T(`${this.name}: ${msg}`, 'err')); this.status = 1; }
    warn(msg) { this.tty.write(T(msg, 'warn')); }
    ok(msg) { this.tty.write(T(msg, 'dim')); }
    input() { return this.stdin ? toStrings(this.stdin) : null; }
    cwd() { return this.sh.os.cwd(); }
    resolve(p) { return this.vfs.resolve(p, this.cwd()); }
    async node(p) { const s = await this.resolve(p); return s[s.length - 1]; }
    parentOf(p) { return this.vfs.parentOf(p, this.cwd()); }
    confirm(q) { return this.os.term.ask(q + ' [y/N] ').then(a => /^y(es)?$/i.test((a || '').trim())); }
    path(stack) { return this.vfs.pathOf(stack); }

    // Flag parser. bools: string of single-letter switches. valued: { letter: 'num'|'str' }.
    opts(bools = '', valued = {}) {
      const f = {}, a = []; let stop = false;
      const args = this.args;
      for (let i = 0; i < args.length; i++) {
        const s = args[i];
        if (stop || s === '-' || !s.startsWith('-') || s.length < 2) { a.push(s); continue; }
        if (s === '--') { stop = true; continue; }
        if (/^-\d+$/.test(s) && valued.n) { f.n = +s.slice(1); continue; }
        if (s.startsWith('--')) {
          const eq = s.indexOf('=');
          const k = eq < 0 ? s.slice(2) : s.slice(2, eq);
          f[k] = eq < 0 ? ((k in valued) ? args[++i] : true) : s.slice(eq + 1);
          continue;
        }
        for (let j = 1; j < s.length; j++) {
          const c = s[j];
          if (c in valued) { f[c] = s.slice(j + 1) || args[++i]; break; }
          if (!bools.includes(c)) fail(`invalid option -- '${c}'\nTry 'help ${this.name}' for more information.`);
          f[c] = true;
        }
      }
      for (const [k, t] of Object.entries(valued)) if (t === 'num' && f[k] !== undefined) {
        if (isNaN(+f[k])) fail(`invalid number: '${f[k]}'`);
        f[k] = +f[k];
      }
      return { f, a };
    }
  }

  // ---------- registry ----------
  const CMDS = {};
  const def = (name, meta, run) => { CMDS[name] = { name, ...meta, run }; };

  const tagSeg = n => [(n.dir ? 'dir' : D.kind(n).tag.toLowerCase()).padEnd(5), 'dim'];
  const nameCls = n => 'k-' + D.kind(n).k + (n.link ? ' is-link' : '') + (n.trashed ? ' is-trashed' : '');
  const display = n => n.name + (n.dir ? '/' : n.link ? '@' : '');

  // Clicking a name in terminal output: dirs cd, files get revealed in the explorer.
  function nameSeg(sh, stack, n, label) {
    return [label ?? display(n), nameCls(n), () => {
      if (n.dir) sh.os.term.run('cd ' + D.escArg(sh.vfs.childPath(stack, n)));
      else sh.os.reveal([...stack, n]);
    }];
  }
  function writableDir(c, stack, what) {
    const n = stack[stack.length - 1];
    if (!n.dir) fail(`${c.path(stack)}: not a directory`);
    if (!c.vfs.writable(n)) fail(`${what || c.path(stack)}: read-only mount`);
    return n;
  }
  const parentTid = stack => (stack.length > 1 ? stack[stack.length - 2].tid : null);

  // ===== navigation =====
  def('ls', { cat: 'nav', usage: 'ls [-lartSdh1] [path...]', desc: 'list directory contents. -l long, -t by mtime, -S by size, -r reverse, -d dir itself' }, async c => {
    const { f, a } = c.opts('lartSdh1');
    const order = (items, node) => (node && node.v && !f.t && !f.S ? items : D.sortNodes(items, f.t ? 'mtime' : f.S ? 'size' : 'name', !!f.r));
    // pairs: [node, stack-of-its-parent]
    const emit = (pairs, total) => {
      if (!pairs.length) return;
      if (f.l) {
        if (total) c.print([`total ${pairs.length}`, 'dim']);
        for (const [n, base] of pairs) {
          c.print(tagSeg(n), [D.fmtSize(n.size).padStart(6) + '  ', 'dim'], [(n.mtime ? D.fmtDate(n.mtime) : '').padEnd(18), 'dim'],
            nameSeg(c.sh, base, n), n.starred ? [' ★', 'dim'] : '');
        }
      } else if (f['1'] || c.piped) {
        for (const [n, base] of pairs) c.print(nameSeg(c.sh, base, n, n.name));
      } else {
        c.line({ grid: true, segs: pairs.map(([n, base]) => nameSeg(c.sh, base, n)) });
      }
    };
    const files = [], dirs = [];
    for (const p of a.length ? a : ['.']) {
      let stack;
      try { stack = await c.resolve(p); } catch (e) { c.err(`cannot access '${p}': ${e.message}`); continue; }
      const node = stack[stack.length - 1];
      if (node.dir && !f.d) dirs.push([p, stack]); else files.push([node, stack.slice(0, -1)]);
    }
    emit(order(files.map(x => x[0])).map(n => files.find(x => x[0] === n)), false);
    const many = files.length + dirs.length > 1;
    for (const [i, [p, stack]] of dirs.entries()) {
      const node = stack[stack.length - 1];
      if (many) { if (i || files.length) c.print(''); c.print([p + ':', 'dim']); }
      emit(order(await c.vfs.ls(node), node).map(n => [n, stack]), true);
    }
  });

  def('cd', { cat: 'nav', usage: 'cd [path | - | id:ID | drive-url]', desc: 'change directory. Accepts paths, `-`, raw ids and pasted Drive URLs' }, async c => {
    let p = c.args[0];
    if (p === undefined) p = '~';
    if (p === '-') {
      if (!c.sh.prev) fail('OLDPWD not set');
      c.ok(c.path(c.sh.prev));
      return c.sh.cd(c.sh.prev);
    }
    const st = await c.resolve(p);
    const n = st[st.length - 1];
    if (!n.dir) { await c.os.reveal(st); fail(`${p}: not a directory (revealed it in the explorer)`); }
    await c.sh.cd(st);
  });

  def('pwd', { cat: 'nav', usage: 'pwd [-i]', desc: 'print working directory. -i also prints the folder id' }, async c => {
    const { f } = c.opts('i');
    const cwd = c.cwd(); const n = cwd[cwd.length - 1];
    c.print(c.path(cwd), f.i ? [`  ${n.tid}`, 'dim'] : '');
  });

  def('tree', { cat: 'nav', usage: 'tree [-d] [-L depth] [path]', desc: 'recursive directory listing (default depth 2)' }, async c => {
    const { f, a } = c.opts('d', { L: 'num' });
    const depth = f.L ?? 2;
    const st = await c.resolve(a[0] ?? '.');
    c.print([a[0] ?? '.', 'k-dir']);
    let nd = 0, nf = 0, budget = 3000;
    const walk = async (stack, prefix, lvl) => {
      let kids = await c.vfs.ls(stack[stack.length - 1]);
      if (stack[stack.length - 1].v !== 'root') kids = D.sortNodes(kids, 'name');
      if (f.d) kids = kids.filter(k => k.dir);
      for (let i = 0; i < kids.length; i++) {
        if (c.aborted) return;
        if (--budget < 0) { c.warn(prefix + '... (output truncated)'); return; }
        const k = kids[i], last = i === kids.length - 1;
        c.print([prefix + (last ? '└── ' : '├── '), 'dim'], nameSeg(c.sh, stack, k));
        k.dir ? nd++ : nf++;
        if (k.dir && lvl < depth && k.v !== 'trash') await walk([...stack, k], prefix + (last ? '    ' : '│   '), lvl + 1);
      }
    };
    await walk(st, '', 1);
    c.print('');
    c.print([`${nd} directories, ${nf} files`, 'dim']);
  });

  def('goto', { cat: 'nav', usage: 'goto <id | drive-url | path>', desc: 'jump to any file or folder; files get revealed and selected' }, async c => {
    if (!c.args[0]) fail('missing operand');
    const raw = c.args[0];
    const st = await c.vfs.resolve(D.parseDriveId(raw) ? 'id:' + D.parseDriveId(raw) : raw, c.cwd());
    await c.os.reveal(st);
    c.ok('→ ' + c.path(st));
  });

  def('open', { cat: 'nav', usage: 'open [path...]', desc: 'open in Google Drive / Docs in a new browser tab' }, async c => {
    const targets = c.args.length ? c.args : ['.'];
    for (const p of targets) { const st = await c.resolve(p); c.os.openExternal(st[st.length - 1]); }
  });

  // ===== reading =====
  def('cat', { cat: 'read', usage: 'cat [-n] [file...]', desc: 'print file contents. Docs export as text, Sheets as CSV' }, async c => {
    const { f, a } = c.opts('n');
    let lines;
    const emit = ls => ls.forEach((s, i) => c.print(f.n ? [String(i + 1).padStart(5) + '  ', 'dim'] : '', s));
    if (!a.length) { lines = c.input(); if (!lines) fail('no input (pipe something in or pass a file)'); return emit(lines); }
    for (const p of a) {
      const n = await c.node(p);
      if (n.dir) { c.err(`${p}: Is a directory`); continue; }
      const txt = await c.api.readText(n);
      lines = txt.replace(/\r\n?/g, '\n').split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      emit(lines);
    }
  });

  const takeLines = async (c, a) => {
    if (!a.length) { const s = c.input(); if (!s) fail('no input'); return s; }
    const out = [];
    for (const p of a) {
      const n = await c.node(p);
      if (n.dir) fail(`${p}: Is a directory`);
      const t = (await c.api.readText(n)).replace(/\r\n?/g, '\n').split('\n');
      if (t[t.length - 1] === '') t.pop();
      out.push(...t);
    }
    return out;
  };

  def('head', { cat: 'read', usage: 'head [-n N] [file]', desc: 'first N lines (default 10)' }, async c => {
    const { f, a } = c.opts('', { n: 'num' });
    (await takeLines(c, a)).slice(0, f.n ?? 10).forEach(s => c.print(s));
  });
  def('tail', { cat: 'read', usage: 'tail [-n N] [file]', desc: 'last N lines (default 10)' }, async c => {
    const { f, a } = c.opts('', { n: 'num' });
    (await takeLines(c, a)).slice(-(f.n ?? 10)).forEach(s => c.print(s));
  });
  def('grep', { cat: 'read', usage: 'grep [-ivcnF] pattern [file...]', desc: 'filter lines by regex. Works on stdin: ls | grep pdf' }, async c => {
    const { f, a } = c.opts('ivcnFE');
    if (!a.length) fail('usage: grep [-ivcnF] pattern [file...]');
    const pat = a.shift();
    let re;
    try { re = new RegExp(f.F ? pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pat, f.i ? 'gi' : 'g'); }
    catch { re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), f.i ? 'gi' : 'g'); }
    const lines = await takeLines(c, a);
    let count = 0;
    lines.forEach((s, i) => {
      re.lastIndex = 0;
      const hit = re.test(s);
      if (hit === !!f.v) return;
      count++;
      if (f.c) return;
      const segs = f.n ? [[String(i + 1) + ':', 'dim']] : [];
      if (f.v) segs.push([s]);
      else {
        let last = 0; re.lastIndex = 0; let m;
        while ((m = re.exec(s)) && m[0] !== '') { segs.push([s.slice(last, m.index)], [m[0], 'hl']); last = m.index + m[0].length; }
        segs.push([s.slice(last)]);
      }
      c.print(...segs);
    });
    if (f.c) c.print(String(count));
    if (!count) c.status = 1;
  });
  def('wc', { cat: 'read', usage: 'wc [-lwc] [file]', desc: 'count lines, words, chars' }, async c => {
    const { f, a } = c.opts('lwc');
    const lines = await takeLines(c, a);
    const txt = lines.join('\n');
    const n = { l: lines.length, w: txt.split(/\s+/).filter(Boolean).length, c: txt.length };
    const pick = ['l', 'w', 'c'].filter(k => f[k]);
    c.print((pick.length ? pick : ['l', 'w', 'c']).map(k => String(n[k]).padStart(7)).join(''));
  });
  def('sort', { cat: 'read', usage: 'sort [-rnu]', desc: 'sort lines' }, async c => {
    const { f, a } = c.opts('rnu');
    let lines = await takeLines(c, a);
    lines.sort(f.n ? (x, y) => parseFloat(x) - parseFloat(y) : (x, y) => x.localeCompare(y, undefined, { numeric: true }));
    if (f.r) lines.reverse();
    if (f.u) lines = [...new Set(lines)];
    lines.forEach(s => c.print(s));
  });
  def('uniq', { cat: 'read', usage: 'uniq [-c]', desc: 'collapse adjacent duplicate lines' }, async c => {
    const { f, a } = c.opts('c');
    const lines = await takeLines(c, a);
    const out = [];
    for (const s of lines) { const l = out[out.length - 1]; if (l && l[0] === s) l[1]++; else out.push([s, 1]); }
    out.forEach(([s, n]) => c.print(f.c ? String(n).padStart(7) + ' ' + s : s));
  });
  def('echo', { cat: 'read', usage: 'echo [text...]', desc: 'print text. Try: echo hi > note.txt' }, async c => { c.print(c.args.join(' ')); });

  // ===== search =====
  def('find', { cat: 'search', usage: 'find [path] [-name pat] [-iname pat] [-type f|d] [-maxdepth N]', desc: 'walk the tree and match names (globs ok, quote them)' }, async c => {
    const args = c.args.slice(); let start = '.';
    if (args[0] && !args[0].startsWith('-')) start = args.shift();
    let name = null, type = null, maxd = 8;
    for (let i = 0; i < args.length; i++) {
      const k = args[i], v = args[i + 1];
      if (k === '-name' || k === '-iname') { name = globRe(v || '*'); i++; }
      else if (k === '-type') { type = v; i++; }
      else if (k === '-maxdepth') { maxd = +v; i++; }
      else fail(`unknown predicate '${k}'`);
    }
    const st = await c.resolve(start);
    let hits = 0, seen = 0;
    const q = [[st, 0]];
    while (q.length && !c.aborted) {
      const [stack, d] = q.shift();
      const kids = await c.vfs.ls(stack[stack.length - 1]);
      for (const k of kids) {
        if (++seen > 20000) { c.warn('find: stopped after 20000 entries'); return; }
        const okType = !type || (type === 'd' ? k.dir : !k.dir);
        if (okType && (!name || D.globTest(name, k.name))) { hits++; c.print(nameSeg(c.sh, stack, k, c.vfs.childPath(stack, k) + (k.dir ? '/' : ''))); }
        if (k.dir && d + 1 < maxd && k.v !== 'trash') q.push([[...stack, k], d + 1]);
      }
    }
    if (!hits) c.status = 1;
  });

  def('search', { cat: 'search', usage: 'search [-n] terms...', desc: 'Drive-wide search across names and file contents. -n names only' }, async c => {
    const { f, a } = c.opts('n');
    const q = a.join(' ');
    if (!q) fail('missing search terms');
    const res = (await c.api.search(q, { nameOnly: !!f.n })).map(D.norm);
    if (!res.length) { c.ok('no matches'); c.status = 1; return; }
    for (const n of res) {
      c.print([n.name + (n.dir ? '/' : ''), nameCls(n), () => c.sh.os.term.run('goto id:' + n.id)], [`  ${D.relTime(n.mtime)}`, 'dim']);
    }
  });

  def('hot', { cat: 'search', usage: 'hot [-n N]', desc: 'files ranked by recency/frequency gravity (core/algorithm.js)' }, async c => {
    const { f } = c.opts('', { n: 'num' });
    const items = (await c.vfs.ls(D.MOUNT.hot, { fresh: true })).slice(0, f.n ?? 20);
    items.forEach((n, i) => c.print([String(i + 1).padStart(3) + '  ', 'dim'], tagSeg(n), ' ',
      [n.name, nameCls(n), () => c.sh.os.term.run('goto id:' + n.id)], [`  ${D.relTime(n.atime || n.mtime)}`, 'dim']));
  });

  def('select', { cat: 'search', usage: 'select <glob>', desc: 'select matching items in the explorer, e.g. select *.pdf' }, async c => {
    const pat = c.args[0];
    if (!pat) fail('missing pattern');
    const re = globRe(pat);
    const n = c.os.selectWhere(x => D.globTest(re, x.name));
    c.ok(`${n} selected`);
  });

  // ===== writing =====
  def('mkdir', { cat: 'write', usage: 'mkdir [-p] dir...', desc: 'create folders. -p creates parents as needed' }, async c => {
    const { f, a } = c.opts('pv');
    if (!a.length) fail('missing operand');
    for (const p of a) {
      if (f.p) {
        const abs = p.startsWith('/') || p.startsWith('~');
        let stack = abs ? (p.startsWith('~') ? [D.ROOT, D.MOUNT.mydrive] : [D.ROOT]) : c.cwd().slice();
        for (const seg of p.replace(/^~/, '').split('/')) {
          if (!seg || seg === '.') continue;
          if (seg === '..') { if (stack.length > 1) stack.pop(); continue; }
          const parent = stack[stack.length - 1];
          const ex = (await c.vfs.ls(parent)).find(k => k.name === seg);
          if (ex) { if (!ex.dir) fail(`${seg}: exists and is not a directory`); stack.push(ex); continue; }
          writableDir(c, stack);
          const made = D.norm(await c.api.mkdir(seg, parent.tid));
          c.vfs.invalidate(parent.tid);
          stack.push(made);
          if (f.v) c.ok(`mkdir: created '${c.path(stack)}'`);
        }
      } else {
        const { stack, base } = await c.parentOf(p);
        const parent = writableDir(c, stack);
        if ((await c.vfs.ls(parent)).some(k => k.name === base)) { c.err(`cannot create directory '${p}': File exists`); continue; }
        await c.api.mkdir(base, parent.tid);
        c.vfs.invalidate(parent.tid);
      }
    }
  });

  def('touch', { cat: 'write', usage: 'touch file...', desc: 'create an empty text file, or bump its modified time' }, async c => {
    if (!c.args.length) fail('missing file operand');
    for (const p of c.args) {
      const { stack, base } = await c.parentOf(p);
      const parent = stack[stack.length - 1];
      const ex = (await c.vfs.ls(parent)).find(k => k.name === base);
      if (ex) await c.api.touch(ex.id);
      else { writableDir(c, stack); await c.api.createFile(base, parent.tid, D.isTextLike({ name: base }) ? 'text/plain' : 'application/octet-stream'); }
      c.vfs.invalidate(parent.tid);
    }
  });

  def('new', { cat: 'write', usage: 'new <doc|sheet|slides|form|drawing|script> <name> [-o]', desc: 'create a Google-native file. -o opens it' }, async c => {
    const { f, a } = c.opts('o');
    const type = a.shift();
    const t = D.NEW_TYPES[type];
    if (!t) fail(`unknown type '${type || ''}'. Types: ${Object.keys(D.NEW_TYPES).join(', ')}`);
    const name = a.join(' ') || 'Untitled ' + t[1].replace('Google ', '');
    const { stack, base } = await c.parentOf(name);
    const parent = writableDir(c, stack);
    const made = D.norm(await c.api.createFile(base, parent.tid, D.GAPPS + t[0]));
    c.vfs.invalidate(parent.tid);
    c.print([made.name, nameCls(made), () => c.os.openExternal(made)]);
    if (f.o) c.os.openExternal(made);
  });

  def('rm', { cat: 'write', usage: 'rm [-rfv] path...', desc: 'move to trash (recoverable with restore). -r for folders' }, async c => {
    const { f, a } = c.opts('rRfv');
    if (!a.length) fail('missing operand');
    for (const p of a) {
      let st;
      try { st = await c.resolve(p); } catch (e) { if (!f.f) c.err(`cannot remove '${p}': ${e.message}`); continue; }
      const n = st[st.length - 1];
      if (n.v || n.driveRoot) { c.err(`cannot remove '${p}': is a mount`); continue; }
      if (n.dir && !(f.r || f.R)) { c.err(`cannot remove '${p}': Is a directory (use -r)`); continue; }
      await c.api.setTrashed(n.id, true);
      c.vfs.invalidate(parentTid(st), n.tid);
      if (f.v || a.length < 4) c.ok(`trashed '${n.name}'`);
    }
  });

  def('rmdir', { cat: 'write', usage: 'rmdir dir...', desc: 'trash empty folders' }, async c => {
    for (const p of c.args) {
      const st = await c.resolve(p); const n = st[st.length - 1];
      if (!n.dir || n.v) { c.err(`failed to remove '${p}': Not a directory`); continue; }
      if ((await c.vfs.ls(n, { fresh: true })).length) { c.err(`failed to remove '${p}': Directory not empty`); continue; }
      await c.api.setTrashed(n.id, true);
      c.vfs.invalidate(parentTid(st));
    }
  });

  def('mv', { cat: 'write', usage: 'mv src... dest', desc: 'move or rename. Into a folder if dest is one' }, async c => {
    const { f, a } = c.opts('fvn');
    if (a.length < 2) fail(a.length ? `missing destination file operand after '${a[0]}'` : 'missing file operand');
    const destP = a.pop();
    let dest = null;
    try { dest = await c.resolve(destP); } catch { /* new name */ }
    if (dest && dest[dest.length - 1].dir) {
      const dn = writableDir(c, dest, destP);
      for (const p of a) {
        const st = await c.resolve(p); const n = st[st.length - 1];
        if (n.v || n.driveRoot) { c.err(`cannot move '${p}': is a mount`); continue; }
        if (dest.some(x => x.tid === n.tid)) { c.err(`cannot move '${p}' into itself`); continue; }
        if (parentTid(st) === dn.tid) continue; // already there
        await c.api.move(n.id, dn.tid, n.parents.join(',') || undefined);
        c.vfs.invalidate(parentTid(st), dn.tid);
        if (f.v) c.ok(`'${p}' -> '${c.path(dest)}/${n.name}'`);
      }
      return;
    }
    if (a.length > 1) fail(`target '${destP}' is not a directory`);
    if (dest && !f.f && !(await c.confirm(`mv: overwrite? '${destP}' exists (Drive keeps both)`))) return;
    const st = await c.resolve(a[0]); const n = st[st.length - 1];
    if (n.v || n.driveRoot) fail(`cannot move '${a[0]}': is a mount`);
    const { stack, base } = await c.parentOf(destP);
    const np = writableDir(c, stack, destP);
    const op = st[st.length - 2];
    if (np.tid === op.tid) await c.api.rename(n.id, base);
    else await c.api.move(n.id, np.tid, n.parents.join(',') || undefined, base);
    c.vfs.invalidate(op.tid, np.tid);
  });

  def('rename', { cat: 'write', usage: 'rename path newname', desc: 'rename in place (never moves, unlike mv)' }, async c => {
    const [p, name] = c.args;
    if (!p || !name) fail('usage: rename path newname');
    if (name.includes('/')) fail('new name may not contain /');
    const st = await c.resolve(p); const n = st[st.length - 1];
    if (n.v || n.driveRoot) fail(`cannot rename '${p}': is a mount`);
    await c.api.rename(n.id, name);
    c.vfs.invalidate(parentTid(st));
  });

  def('cp', { cat: 'write', usage: 'cp [-r] src... dest', desc: 'copy files. -r copies folders recursively' }, async c => {
    const { f, a } = c.opts('rRv');
    if (a.length < 2) fail('missing destination file operand');
    const destP = a.pop();
    let dest = null;
    try { dest = await c.resolve(destP); } catch { /* new name */ }
    const copyInto = async (n, parentTidV, name) => {
      if (c.aborted) return;
      if (!n.dir) { await c.api.copy(n.tid, name, parentTidV); if (f.v) c.ok(`copied ${n.name}`); return; }
      if (!(f.r || f.R)) { c.err(`-r not specified; omitting directory '${n.name}'`); return; }
      const made = D.norm(await c.api.mkdir(name, parentTidV));
      for (const k of await c.vfs.ls(n)) await copyInto(k, made.tid, k.name);
    };
    if (dest && dest[dest.length - 1].dir) {
      const dn = writableDir(c, dest, destP);
      const taken = new Set((await c.vfs.ls(dn)).map(k => k.name));
      for (const p of a) {
        const n = await c.node(p);
        if (n.dir && dest.some(x => x.tid === n.tid)) { c.err(`cannot copy '${n.name}' into itself`); continue; }
        let name = n.name;
        while (taken.has(name)) name = 'Copy of ' + name;
        taken.add(name);
        await copyInto(n, dn.tid, name);
      }
      c.vfs.invalidate(dn.tid);
      return;
    }
    if (a.length > 1) fail(`target '${destP}' is not a directory`);
    const n = await c.node(a[0]);
    const { stack, base } = await c.parentOf(destP);
    const np = writableDir(c, stack, destP);
    await copyInto(n, np.tid, base);
    c.vfs.invalidate(np.tid);
  });

  def('restore', { cat: 'write', usage: 'restore path...', desc: 'restore from trash (paths relative to /trash work too)' }, async c => {
    if (!c.args.length) fail('missing operand');
    for (const p of c.args) {
      let st;
      try { st = await c.resolve(p); } catch { st = await c.vfs.resolve('/trash/' + p, c.cwd()); }
      const n = st[st.length - 1];
      await c.api.setTrashed(n.id, false);
      c.vfs.invalidate(...n.parents);
      c.ok(`restored '${n.name}'`);
    }
  });

  def('purge', { cat: 'write', usage: 'purge path... | purge --all', desc: 'PERMANENTLY delete (asks first). --all empties the trash' }, async c => {
    const { f, a } = c.opts('');
    if (f.all) {
      if (!(await c.confirm('permanently empty the trash? this cannot be undone'))) return c.ok('aborted');
      await c.api.emptyTrash(); c.vfs.invalidate('v:trash'); return c.ok('trash emptied');
    }
    if (!a.length) fail('missing operand');
    const nodes = [];
    for (const p of a) { const st = await c.resolve(p); nodes.push([st, st[st.length - 1]]); }
    if (!(await c.confirm(`permanently delete ${nodes.length} item(s)? this cannot be undone`))) return c.ok('aborted');
    for (const [st, n] of nodes) { await c.api.purge(n.id); c.vfs.invalidate(parentTid(st)); c.ok(`purged '${n.name}'`); }
  });

  for (const [name, v] of [['star', true], ['unstar', false]]) {
    def(name, { cat: 'write', usage: `${name} path...`, desc: v ? 'star items' : 'unstar items' }, async c => {
      if (!c.args.length) fail('missing operand');
      for (const p of c.args) {
        const st = await c.resolve(p);
        const n = st[st.length - 1];
        await c.api.setStarred(n.id, v);
        c.vfs.invalidate(parentTid(st));
      }
    });
  }

  def('nano', { cat: 'write', usage: 'nano file', desc: 'edit a text file in place (^S save, ^X exit). Creates it if missing' }, async c => {
    const p = c.args[0];
    if (!p) fail('missing file operand');
    let st = null;
    try { st = await c.resolve(p); } catch { /* new file */ }
    if (st) {
      const n = st[st.length - 1];
      if (n.dir) fail(`${p}: Is a directory`);
      if (D.isNative(n)) fail(`${n.name} is a ${D.kind(n).tag}; edit it in Docs with: open ${D.quote(p)}`);
      const text = await c.api.readText(n);
      await c.os.edit({ stack: st, node: n, text });
    } else {
      const { stack, base } = await c.parentOf(p);
      writableDir(c, stack);
      await c.os.edit({ stack, name: base, text: '' });
    }
  });

  def('upload', { cat: 'write', usage: 'upload [dir]', desc: 'pick files from your computer and upload them (or just drag & drop)' }, async c => {
    const st = await c.resolve(c.args[0] ?? '.');
    writableDir(c, st);
    const files = await c.os.pickFiles();
    if (!files.length) return c.ok('nothing selected');
    await c.os.uploadFiles(files, st[st.length - 1]);
    c.ok(`uploaded ${files.length} file(s) to ${c.path(st)}`);
  });

  def('get', { cat: 'write', usage: 'get [-f fmt] path...', desc: 'download to your computer. Docs export as -f pdf|docx|txt|md|xlsx|csv|pptx|png' }, async c => {
    const { f, a } = c.opts('', { f: 'str' });
    if (!a.length) fail('missing operand');
    for (const p of a) {
      const n = await c.node(p);
      if (n.dir) { c.err(`${p}: is a directory`); continue; }
      const { blob, filename } = await c.api.download(n, f.f);
      D.downloadBlob(blob, filename);
      c.ok(`↓ ${filename} (${D.fmtSize(blob.size)})`);
    }
  });

  const ROLES = ['reader', 'commenter', 'writer'];
  const isEmail = s => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

  // A recipient is an email, or the name of a Google Contacts label (`@label` also works).
  async function expandRecipients(c, words) {
    const out = [];
    let labels = null;
    for (const w of words) {
      if (isEmail(w)) { out.push({ email: w, name: w }); continue; }
      labels = labels || await c.api.labels();
      const g = D.matchName(labels, w.replace(/^@/, ''));
      if (!g) fail(`'${w}' is neither an email nor a contact label. Try: labels`);
      const members = await c.api.labelMembers(g.id);
      if (!members.length) fail(`label '${g.name}' has no contacts with an email address`);
      out.push(...members.map(m => ({ ...m, label: g.name })));
    }
    const seen = new Set();
    return out.filter(r => !seen.has(r.email.toLowerCase()) && seen.add(r.email.toLowerCase()));
  }

  def('share', { cat: 'write', usage: 'share [path] <email|label>... [reader|commenter|writer] [--notify]', desc: 'grant access. path defaults to the current folder; a contacts label shares with everyone in it' }, async c => {
    const { f, a } = c.opts('');
    let role = 'reader';
    if (a.length && ROLES.includes(a[a.length - 1])) role = a.pop();
    if (!a.length) fail('usage: share [path] <email|label>... [role]');
    // First word is a path only if more words follow, it isn't itself a recipient,
    // and it actually resolves. Otherwise everything is a recipient and we share `.`.
    let st = null;
    if (a.length > 1 && !isEmail(a[0]) && !a[0].startsWith('@')) {
      try { st = await c.resolve(a[0]); a.shift(); } catch { /* it's a label */ }
    }
    if (!st) st = c.cwd();
    const n = st[st.length - 1];
    if (n.v) fail(`can't share ${c.path(st)}, it's a mount. cd into a folder first`);
    const who = await expandRecipients(c, a);
    const label = who.every(r => r.label) && new Set(who.map(r => r.label)).size === 1 ? who[0].label : null;
    const desc = label ? `${who.length} people in '${label}'` : who.length === 1 ? who[0].email : `${who.length} people`;
    if (who.length > 1) for (const r of who) c.print('  ' + r.name, r.name !== r.email ? [`  ${r.email}`, 'dim'] : '');
    if (!(await c.confirm(`give ${desc} ${role} access to '${n.name}'?`))) return c.ok('aborted');
    let ok = 0;
    for (const r of who) {
      if (c.aborted) return;
      try { await c.api.share(n.tid, r.email, role, !!f.notify); ok++; }
      catch (e) {
        const hint = /notif/i.test(e.message) ? ' (non-Google account: retry with --notify)' : '';
        c.err(`${r.email}: ${e.message}${hint}`);
      }
    }
    if (ok) c.ok(`shared '${n.name}' with ${ok === who.length ? desc : `${ok}/${who.length}`} as ${role}`);
  });

  def('labels', { cat: 'info', usage: 'labels [label]', desc: 'your Google Contacts labels, or the people in one' }, async c => {
    const labels = await c.api.labels();
    if (!c.args.length) {
      for (const g of labels) c.print([D.typeRaw(g.name, labels).padEnd(24), '', () => c.os.term.run('labels ' + D.typeName(g.name, labels))], [String(g.count), 'dim']);
      return;
    }
    const g = D.matchName(labels, c.args.join(' ').replace(/^@/, ''));
    if (!g) fail(`no label '${c.args.join(' ')}'`);
    for (const m of await c.api.labelMembers(g.id)) c.print(m.name.padEnd(24), [m.email, 'dim']);
  });

  // ===== info =====
  def('stat', { cat: 'info', usage: 'stat path', desc: 'full metadata' }, async c => {
    const st = await c.resolve(c.args[0] ?? '.');
    const n = st[st.length - 1];
    const kv = (k, v, cls) => v != null && v !== '' && c.print([k.padEnd(10), 'dim'], [String(v), cls]);
    kv('File', n.name || '/', nameCls(n));
    kv('Path', c.path(st));
    kv('Type', `${D.kind(n).tag}  ${n.mime || 'mount'}`);
    kv('Id', n.id);
    if (n.link) kv('Target', n.tid);
    kv('Size', n.size != null ? `${D.fmtSize(n.size)} (${n.size} bytes)` : null);
    kv('Owner', n.owner);
    kv('Modified', n.mtime && `${D.fmtDate(n.mtime)}  (${D.relTime(n.mtime)})${n.editor ? ' by ' + n.editor : ''}`);
    kv('Created', n.ctime && D.fmtDate(n.ctime));
    kv('Viewed', n.atime && `${D.fmtDate(n.atime)}  (${D.relTime(n.atime)})`);
    kv('Flags', [n.starred && 'starred', n.shared && 'shared', n.trashed && 'trashed', n.link && 'shortcut'].filter(Boolean).join(' ') || null);
    kv('md5', n.md5);
    kv('URL', n.url, 'link');
    kv('Note', n.desc);
  });

  def('du', { cat: 'info', usage: 'du [-s] [path]', desc: 'disk usage per subfolder (Google-native files count as 0)' }, async c => {
    const { f, a } = c.opts('sh');
    const st = await c.resolve(a[0] ?? '.');
    let budget = 15000;
    const sum = async n => {
      if (c.aborted || --budget < 0) return 0;
      let t = 0;
      for (const k of await c.vfs.ls(n)) t += k.dir ? (k.v ? 0 : await sum(k)) : (k.size || 0);
      return t;
    };
    const root = st[st.length - 1];
    let total = 0;
    if (!f.s) {
      for (const k of D.sortNodes(await c.vfs.ls(root), 'name')) {
        if (!k.dir || k.v) { total += k.size || 0; continue; }
        const s = await sum(k); total += s;
        c.print([D.fmtSize(s).padStart(7) + '  ', 'dim'], nameSeg(c.sh, st, k, c.vfs.childPath(st, k)));
      }
    } else total = await sum(root);
    c.print([D.fmtSize(total).padStart(7) + '  ', 'ok'], c.path(st));
    if (budget < 0) c.warn('du: stopped early, tree too large');
  });

  const bar = (frac, w = 30) => { const n = Math.round(Math.min(1, frac) * w); return '█'.repeat(n) + '░'.repeat(w - n); };
  def('df', { cat: 'info', usage: 'df', desc: 'storage quota' }, async c => {
    const q = (await c.os.refreshAbout()).storageQuota;
    const lim = +q.limit || 0, use = +q.usage || 0;
    c.print(['Filesystem     Size    Used   Avail  Use%  ', 'dim']);
    c.print('gdrive'.padEnd(15), (lim ? D.fmtSize(lim) : '∞').padEnd(8), D.fmtSize(use).padEnd(7),
      (lim ? D.fmtSize(lim - use) : '∞').padEnd(7), (lim ? Math.round(use / lim * 100) + '%' : '-').padEnd(6));
    if (lim) c.print([bar(use / lim), use / lim > 0.9 ? 'err' : 'ok']);
    c.print(['  drive ' + D.fmtSize(+q.usageInDrive || 0) + ' · trash ' + D.fmtSize(+q.usageInDriveTrash || 0) + ' · gmail/photos ' + D.fmtSize(use - (+q.usageInDrive || 0)), 'dim']);
  });

  def('log', { cat: 'info', usage: 'log path', desc: 'revision history (git log for Drive)' }, async c => {
    const n = await c.node(c.args[0] ?? fail('missing operand'));
    const revs = await c.api.revisions(n.id);
    if (!revs.length) return c.ok('no revisions');
    for (const r of revs.slice().reverse()) {
      c.print(['rev ' + r.id, 'warn'], r.keepForever ? [' (pinned)', 'ok'] : '');
      c.print(['Author: ', 'dim'], (r.lastModifyingUser && r.lastModifyingUser.displayName) || '?');
      c.print(['Date:   ', 'dim'], D.fmtDate(r.modifiedTime) + '  (' + D.relTime(r.modifiedTime) + ')', r.size ? ['  ' + D.fmtSize(+r.size), 'dim'] : '');
      c.print('');
    }
  });

  def('perms', { cat: 'info', usage: 'perms path', desc: 'who has access' }, async c => {
    const n = await c.node(c.args[0] ?? '.');
    for (const p of await c.api.permissions(n.tid)) {
      const who = p.type === 'anyone' ? 'anyone with the link' : p.type === 'domain' ? `everyone @${p.domain}` : (p.emailAddress || p.displayName || p.type);
      c.print([p.role.padEnd(10), p.role === 'owner' ? 'warn' : p.role === 'writer' ? 'ok' : 'dim'], who, p.displayName && p.emailAddress ? [`  (${p.displayName})`, 'dim'] : '');
    }
  });

  def('realpath', { cat: 'info', usage: 'realpath path', desc: 'absolute path + id' }, async c => {
    const st = await c.resolve(c.args[0] ?? '.');
    c.print(c.path(st), ['  id:' + st[st.length - 1].tid, 'dim']);
  });

  def('link', { cat: 'info', usage: 'link [path]', desc: 'copy the share URL to the clipboard' }, async c => {
    const n = await c.node(c.args[0] ?? '.');
    const url = c.os.urlOf(n);
    if (!url) fail('no URL for this item');
    await D.copy(url);
    c.print([url, 'link'], ['  (copied)', 'dim']);
  });

  def('whoami', { cat: 'info', usage: 'whoami', desc: 'current account' }, async c => {
    const u = c.os.about.user;
    c.print(u.emailAddress, ['  ' + u.displayName, 'dim']);
  });
  def('uname', { cat: 'info', usage: 'uname [-a]', desc: 'system info' }, async c => {
    const { f } = c.opts('a');
    c.print(f.a ? `DriveOS ${D.VERSION} drive-api-v3 ${c.api.mode} ${navigator.platform || ''}`.trim() : 'DriveOS');
  });
  def('date', { cat: 'info', usage: 'date', desc: 'current date/time' }, async c => { c.print(new Date().toString()); });

  def('neofetch', { cat: 'info', usage: 'neofetch', desc: 'show off' }, async c => {
    const u = c.os.about.user, q = c.os.about.storageQuota;
    const up = Math.floor((Date.now() - c.os.bootTime) / 1000);
    const logo = [
      '    ██████████╗    ', '    ██╔═════██║    ', '    ██║ ◢◤  ██║    ', '    ██║◢◤   ██║    ',
      '    ██████████║    ', '    ╚═════════╝    ', '   D R I V E / / O S', '',
    ];
    const cached = [...c.vfs.cache.values()].reduce((s, h) => s + (h.items ? h.items.length : 0), 0);
    const info = [
      [u.emailAddress.split('@')[0] + '@drive', 'acc'], ['─'.repeat(20), 'dim'],
      ['OS', `DriveOS ${D.VERSION}`], ['Kernel', 'Google Drive API v3'], ['Shell', 'dsh 1.0'], ['Mode', c.api.mode],
      ['Uptime', `${Math.floor(up / 60)}m ${up % 60}s`], ['Theme', c.os.prefs.theme],
      ['Storage', `${D.fmtSize(+q.usage)} / ${q.limit ? D.fmtSize(+q.limit) : '∞'}`],
      ['Cached', `${cached} nodes`], ['Requests', String(D.net.total)],
    ];
    for (let i = 0; i < Math.max(logo.length, info.length); i++) {
      const r = info[i];
      const right = !r ? [] : r[1] === 'acc' || r[1] === 'dim' ? [[r[0], r[1]]] : [[r[0] + ': ', 'acc'], [r[1]]];
      c.print([(logo[i] || '').padEnd(22), 'acc'], ...right);
    }
    c.print(['                      ', ''], ...['k-dir', 'k-doc', 'k-sheet', 'k-slide', 'k-pdf', 'k-img', 'k-vid', 'k-code'].map(k => ['███', k]));
  });

  // ===== shell / system =====
  def('help', { cat: 'sys', usage: 'help [command]', desc: 'list commands, or explain one' }, async c => {
    const name = c.args[0];
    if (name) {
      const cmd = CMDS[name] || CMDS[(c.sh.aliases[name] || '').split(' ')[0]];
      if (!cmd) fail(`no help for '${name}'`);
      c.print(cmd.usage);
      c.print(['  ' + cmd.desc, 'dim']);
      if (c.sh.aliases[name]) c.print(['  (alias for: ' + c.sh.aliases[name] + ')', 'dim']);
      return;
    }
    const cats = { nav: 'navigate', read: 'read & filter', search: 'search', write: 'change things', info: 'inspect', sys: 'shell' };
    for (const [k, label] of Object.entries(cats)) {
      c.print('');
      c.print([label, 'dim']);
      for (const cmd of Object.values(CMDS).filter(x => x.cat === k)) {
        c.print(['  ' + cmd.name.padEnd(10), '', () => c.sh.os.term.run('help ' + cmd.name)], [cmd.desc, 'dim']);
      }
    }
  });
  def('man', { cat: 'sys', usage: 'man command', desc: 'same as help <command>' }, async c => { await CMDS.help.run(c); });

  def('clear', { cat: 'sys', usage: 'clear', desc: 'clear the terminal (^L)' }, async c => { c.os.term.clear(); });
  def('history', { cat: 'sys', usage: 'history [-c]', desc: 'command history. !N reruns entry N, !! the last one' }, async c => {
    const { f } = c.opts('c');
    if (f.c) { c.sh.history = []; D.store.set('history', []); return; }
    c.sh.history.forEach((h, i) => c.print([String(i + 1).padStart(5) + '  ', 'dim'], [h, '', () => c.os.term.setInput(h)]));
  });
  def('alias', { cat: 'sys', usage: "alias [name='command']", desc: 'list or define aliases (saved)' }, async c => {
    if (!c.args.length) {
      for (const [k, v] of Object.entries(c.sh.aliases)) c.print(['alias ', 'dim'], [k, 'acc'], `='${v}'`);
      return;
    }
    const s = c.args.join(' ');
    const eq = s.indexOf('=');
    if (eq < 1) { const v = c.sh.aliases[s]; if (!v) fail(`${s}: not found`); return c.print(`alias ${s}='${v}'`); }
    c.sh.aliases[s.slice(0, eq)] = s.slice(eq + 1);
    c.sh.saveAliases();
  });
  def('unalias', { cat: 'sys', usage: 'unalias name', desc: 'remove an alias' }, async c => {
    for (const a of c.args) delete c.sh.aliases[a];
    c.sh.saveAliases();
  });
  def('theme', { cat: 'sys', usage: 'theme [name]', desc: 'switch theme' }, async c => {
    const t = c.args[0];
    if (!t) { for (const k of c.os.themes) c.print([k === c.os.prefs.theme ? '● ' : '  ', 'acc'], [k, '', () => c.os.term.run('theme ' + k)]); return; }
    if (!c.os.themes.includes(t)) fail(`unknown theme '${t}'`);
    c.os.setTheme(t);
  });
  def('crt', { cat: 'sys', usage: 'crt [on|off]', desc: 'scanline overlay' }, async c => {
    const v = c.args[0] ? c.args[0] === 'on' : !c.os.prefs.crt;
    c.os.setPref('crt', v);
  });
  def('pin', { cat: 'sys', usage: 'pin [path]', desc: 'pin a folder to the sidebar' }, async c => {
    const st = await c.resolve(c.args[0] ?? '.');
    if (!st[st.length - 1].dir) fail('only folders can be pinned');
    c.os.pin(st);
  });
  def('unpin', { cat: 'sys', usage: 'unpin [path]', desc: 'remove a sidebar pin' }, async c => {
    const st = await c.resolve(c.args[0] ?? '.');
    c.os.unpin(st[st.length - 1].tid);
  });
  def('takeover', { cat: 'sys', usage: 'takeover [on|off]', desc: 'auto-launch DRIVE//OS whenever you open drive.google.com' }, async c => {
    const v = await c.os.takeover(c.args[0] ? c.args[0] === 'on' : undefined);
    c.ok(`takeover ${v ? 'ON: drive.google.com now boots into DRIVE//OS (add ?dos=0 to bypass)' : 'OFF'}`);
  });
  def('refresh', { cat: 'sys', usage: 'refresh', desc: 'drop all caches and reload (alias: sync)' }, async c => {
    c.vfs.invalidateAll(); await c.os.reload(); c.ok('caches dropped');
  });
  def('sleep', { cat: 'sys', usage: 'sleep seconds', desc: 'wait' }, async c => {
    const end = Date.now() + (+c.args[0] || 1) * 1000;
    while (Date.now() < end && !c.aborted) await D.sleep(50);
  });
  def('exit', { cat: 'sys', usage: 'exit', desc: 'hide the terminal' }, async c => { c.os.toggleTerm(false); });

  // ---------- the shell ----------
  const DEFAULT_ALIASES = {
    ll: 'ls -l', la: 'ls -la', l: 'ls', '..': 'cd ..', '...': 'cd ../..', vim: 'nano', vi: 'nano', edit: 'nano',
    ff: 'search', cls: 'clear', dir: 'ls -l', md: 'mkdir', del: 'rm', move: 'mv', ren: 'mv', type: 'cat',
    download: 'get', 'xdg-open': 'open', sync: 'refresh', trash: 'rm -r', '?': 'help',
  };

  class Shell {
    constructor(os) {
      this.os = os; this.vfs = os.vfs; this.api = os.api;
      this.history = D.store.get('history', []);
      this.aliases = { ...DEFAULT_ALIASES, ...D.store.get('aliases', {}) };
      this.prev = null; this.tok = null;
    }
    get cmds() { return CMDS; }
    saveAliases() {
      const custom = {};
      for (const [k, v] of Object.entries(this.aliases)) if (DEFAULT_ALIASES[k] !== v) custom[k] = v;
      D.store.set('aliases', custom);
    }
    async cd(stack) { this.prev = this.os.cwd(); await this.os.navigate(stack); }
    abort() { this.tok = null; }

    expandHistory(src) {
      if (!src.includes('!')) return src;
      return src.replace(/!!|!(\d+)/g, (m, n) => {
        const h = n ? this.history[+n - 1] : this.history[this.history.length - 1];
        if (h == null) throw new ShellError(`${m}: event not found`);
        return h;
      });
    }
    remember(src) {
      if (!src.trim() || src.startsWith(' ')) return;
      if (this.history[this.history.length - 1] !== src) this.history.push(src);
      if (this.history.length > 1000) this.history.splice(0, this.history.length - 1000);
      D.store.set('history', this.history);
    }

    async run(src, tty) {
      const tok = (this.tok = Symbol('run'));
      let status = 0;
      try {
        const chains = parse(tokenize(src));
        for (const ch of chains) {
          if (this.tok !== tok) break;
          status = await this.runPipe(ch, tty, tok);
          if (ch.sep === '&&' && status !== 0) break;
          if (ch.sep === '||' && status === 0) break;
        }
      } catch (e) {
        tty.write(T('dsh: ' + e.message, 'err'));
        status = 2;
      }
      if (this.tok === tok) this.tok = null;
      return status;
    }

    async runPipe({ pipe, redir }, tty, tok) {
      let input = null, status = 0;
      for (let i = 0; i < pipe.length; i++) {
        const last = i === pipe.length - 1;
        const buf = { lines: [], write(l) { this.lines.push(l); } };
        const out = last && !redir ? tty : buf;
        status = await this.runCmd(pipe[i], input, out, tty, tok);
        input = buf.lines;
      }
      if (redir && this.tok === tok) {
        try { await this.redirect(redir, toStrings(input).join('\n') + '\n'); }
        catch (e) { tty.write(T('dsh: ' + redir.path + ': ' + e.message, 'err')); status = 1; }
      }
      return status;
    }

    async redirect({ op, path }, text) {
      const cwd = this.os.cwd();
      let st = null;
      try { st = await this.vfs.resolve(path, cwd); } catch { /* create */ }
      if (st) {
        const n = st[st.length - 1];
        if (n.dir) throw new ShellError('Is a directory');
        if (D.isNative(n)) throw new ShellError(`can't write into a ${D.kind(n).tag}`);
        const prev = op === '>>' ? await this.api.readText(n) : '';
        await this.api.writeText(n.id, prev + text, n.mime && n.mime.startsWith('text/') ? n.mime : 'text/plain');
        this.vfs.invalidate(st[st.length - 2].tid);
      } else {
        const { stack, base } = await this.vfs.parentOf(path, cwd);
        const parent = stack[stack.length - 1];
        if (!this.vfs.writable(parent)) throw new ShellError('read-only mount');
        await this.api.createFile(base, parent.tid, 'text/plain', new Blob([text], { type: 'text/plain' }));
        this.vfs.invalidate(parent.tid);
      }
    }

    async glob(pattern) {
      const i = pattern.lastIndexOf('/');
      const dir = i < 0 ? '' : pattern.slice(0, i + 1);
      const base = i < 0 ? pattern : pattern.slice(i + 1);
      if (/[*?]/.test(dir)) return [];
      let st;
      try { st = await this.vfs.resolve(dir || '.', this.os.cwd()); } catch { return []; }
      const re = globRe(base);
      const kids = await this.vfs.ls(st[st.length - 1]);
      return D.sortNodes(kids.filter(k => D.globTest(re, k.name)), 'name').map(k => dir + k.name);
    }

    async runCmd(words, stdin, out, tty, tok) {
      let ws = words;
      const al = this.aliases[ws[0].v];
      if (al) ws = [...tokenize(al).filter(t => t.t === 'w').map(t => ({ ...t, glob: false })), ...ws.slice(1)];
      const name = ws[0].v;
      const cmd = CMDS[name];
      if (!cmd) {
        const near = Object.keys(CMDS).filter(k => (D.fuzzy(name, k) || D.fuzzy(k, name)) && Math.abs(k.length - name.length) < 3).slice(0, 3);
        tty.write(T(`dsh: ${name}: command not found${near.length ? `. Did you mean: ${near.join(', ')}?` : ''}`, 'err'));
        return 127;
      }
      const args = [];
      for (const w of ws.slice(1)) {
        if (w.glob && !NOGLOB.has(name)) {
          const m = await this.glob(w.v);
          if (m.length) { args.push(...m); continue; }
        }
        args.push(w.v);
      }
      const ctx = new Ctx(this, name, args, stdin, out, tty, tok);
      try {
        await cmd.run(ctx);
        return ctx.status;
      } catch (e) {
        if (this.tok === tok) tty.write(T(`${name}: ${e.message}`, 'err'));
        if (!(e instanceof ShellError) && !(e instanceof D.FsError) && !(e instanceof D.ApiError)) console.error(e);
        return 1;
      }
    }

    // Tab completion. Returns { replace: [start, end, text] } or { options: [...] }.
    async complete(input, caret) {
      const before = input.slice(0, caret);
      let start = 0, q = null;
      for (let i = 0; i < before.length; i++) {
        const ch = before[i];
        if (ch === '\\') { i++; continue; }
        if (q) { if (ch === q) q = null; continue; }
        if (ch === '"' || ch === "'") { q = ch; continue; }
        if (/[\s|;&>]/.test(ch)) start = i + 1;
      }
      const raw = before.slice(start);
      const word = raw.replace(/\\(.)/g, '$1').replace(/["']/g, '');
      const head = before.slice(0, start);
      const isCmd = /(^|[|;&])\s*$/.test(head);
      let cands;
      if (isCmd) {
        cands = [...new Set([...Object.keys(CMDS), ...Object.keys(this.aliases)])].filter(k => k.startsWith(word)).sort().map(k => ({ v: k, label: k, end: ' ' }));
      } else {
        const i = word.lastIndexOf('/');
        const dir = i < 0 ? '' : word.slice(0, i + 1);
        const base = i < 0 ? word : word.slice(i + 1);
        let st;
        try { st = await this.vfs.resolve(dir || '.', this.os.cwd()); } catch { return { options: [] }; }
        const node = st[st.length - 1];
        if (!node.dir) return { options: [] };
        const kids = await this.vfs.ls(node);
        cands = kids.filter(k => D.normName(k.name).startsWith(D.normName(base))).map(k => ({ v: dir + D.typeRaw(k.name, kids) + (k.dir ? '/' : ''), label: k.name + (k.dir ? '/' : ''), end: k.dir ? '' : ' ', node: k }));
      }
      if (!cands.length) return { options: [] };
      if (cands.length === 1) return { replace: [start, caret, (isCmd ? cands[0].v : D.escArg(cands[0].v)) + cands[0].end] };
      let pre = cands[0].v;
      for (const c of cands) { let j = 0; while (j < pre.length && j < c.v.length && pre[j].toLowerCase() === c.v[j].toLowerCase()) j++; pre = pre.slice(0, j); }
      if (pre.length > word.length) return { replace: [start, caret, isCmd ? pre : D.escArg(pre)], options: [] };
      return { options: cands };
    }
  }

  Shell.tokenize = tokenize;
  Shell.parse = parse;
  D.Shell = Shell;
  D.ShellError = ShellError;
  D.L = L; D.T = T;
})();
