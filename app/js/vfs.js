// vfs.js: maps Drive onto a unix-shaped tree.
//
//   /             virtual root, lists the mounts below
//   /mydrive  (~) My Drive
//   /shared       Shared with me
//   /starred      Starred
//   /recent       Recently viewed files
//   /hot          Ranked by core/algorithm.js
//   /drives/<n>   Shared drives
//   /trash        Trash
//
// A location is a *stack* of nodes from / down, because a Drive file can have
// several parents and walking parents up is expensive. `..` just pops.
'use strict';
(() => {
  const D = DOS;
  class FsError extends Error {}
  D.FsError = FsError;

  const V = (v, name, label, extra = {}) => ({ id: 'v:' + v, tid: v === 'mydrive' ? 'root' : 'v:' + v, v, name, label, dir: true, ...extra });
  const ROOT = V('root', '', 'root');
  const MOUNTS = [
    V('mydrive', 'mydrive', 'My Drive', { glyph: '~', writable: true }),
    V('shared', 'shared', 'Shared with me', { glyph: '⇄' }),
    V('starred', 'starred', 'Starred', { glyph: '★' }),
    V('recent', 'recent', 'Recent', { glyph: '◷' }),
    V('hot', 'hot', 'Hot', { glyph: '▲' }),
    V('drives', 'drives', 'Shared drives', { glyph: '⛁' }),
    V('trash', 'trash', 'Trash', { glyph: '⌫' }),
  ];
  const MOUNT = Object.fromEntries(MOUNTS.map(m => [m.v, m]));
  D.ROOT = ROOT; D.MOUNTS = MOUNTS; D.MOUNT = MOUNT;

  D.norm = f => {
    const sc = f.shortcutDetails;
    const mime = sc ? sc.targetMimeType : f.mimeType;
    const sz = f.size != null ? +f.size : (f.quotaBytesUsed != null && +f.quotaBytesUsed > 0 ? +f.quotaBytesUsed : null);
    return {
      id: f.id, tid: sc ? sc.targetId : f.id, name: f.name, mime, dir: mime === D.FOLDER, link: !!sc,
      size: sz, mtime: f.modifiedTime, ctime: f.createdTime, atime: f.viewedByMeTime, mmtime: f.modifiedByMeTime,
      starred: !!f.starred, trashed: !!f.trashed, shared: !!f.shared,
      owner: (f.owners && f.owners[0] && (f.owners[0].me ? 'me' : f.owners[0].displayName)) || (f.driveId ? 'team' : ''),
      parents: f.parents || [], url: f.webViewLink, thumb: f.thumbnailLink, icon: f.iconLink, md5: f.md5Checksum,
      driveId: f.driveId, editor: f.lastModifyingUser && f.lastModifyingUser.displayName, desc: f.description, raw: f,
    };
  };

  const TTL = { default: 120e3, recent: 30e3, hot: 30e3 };

  class VFS {
    constructor(api) {
      this.api = api; this.cache = new Map();
      // Other open Drive tabs announce their writes here, so every tab stays current.
      this.peers = new BroadcastChannel('dos-fs');
      this.peers.onmessage = e => { if (Array.isArray(e.data)) this._drop(e.data); };
    }

    key(node) { return node.tid; }

    async ls(node, { fresh = false } = {}) {
      if (!node.dir) throw new FsError(`${node.name}: not a directory`);
      const k = this.key(node);
      const hit = this.cache.get(k);
      const ttl = TTL[node.v] || TTL.default;
      if (!fresh && hit && Date.now() - hit.t < ttl) return hit.items;
      if (!fresh && hit && hit.p) return hit.p;
      const p = this._fetch(node).then(items => { this.cache.set(k, { t: Date.now(), items }); return items; },
        e => { this.cache.delete(k); throw e; });
      this.cache.set(k, { t: 0, items: hit ? hit.items : null, p });
      return p;
    }
    async _fetch(node) {
      const a = this.api;
      switch (node.v) {
        case 'root': return MOUNTS.slice();
        case 'shared': return (await a.shared()).map(D.norm);
        case 'starred': return (await a.starred()).map(D.norm);
        case 'recent': return (await a.recent()).map(D.norm);
        case 'trash': return (await a.trash()).map(D.norm);
        case 'hot': {
          const items = await a.hot();
          const ranked = typeof sortDriveAssets === 'function' ? sortDriveAssets(items) : items;
          return ranked.slice(0, 60).map(D.norm);
        }
        case 'drives': return (await a.drives()).map(d => ({ id: d.id, tid: d.id, name: d.name, dir: true, mime: D.FOLDER, driveRoot: true, driveId: d.id, writable: true, owner: 'team' }));
        default: return (await a.children(node.tid)).map(D.norm);
      }
    }
    peek(node) { const h = this.cache.get(this.key(node)); return h && h.items; }

    invalidate(...tids) {
      const list = tids.flat().filter(Boolean);
      this._drop(list);
      this.peers.postMessage(list);
    }
    _drop(tids) {
      for (const t of tids) if (t) this.cache.delete(t);
      // Virtual views can contain anything, so any write stales them.
      for (const v of ['v:starred', 'v:recent', 'v:hot', 'v:trash', 'v:shared']) this.cache.delete(v);
      D.emit('fs-change', tids);
    }
    invalidateAll() { this.cache.clear(); D.emit('fs-change', ['*']); }

    // ---- paths ----
    pathOf(stack) {
      if (stack.length <= 1) return '/';
      const names = stack.slice(1).map(n => n.name);
      if (stack[1].v === 'mydrive') return '~' + (names.length > 1 ? '/' + names.slice(1).join('/') : '');
      return '/' + names.join('/');
    }
    child(stack, node) { return [...stack, node]; }
    childPath(stack, node) { const p = this.pathOf(stack); return (p.endsWith('/') ? p : p + '/') + node.name; }

    async resolve(path, cwd) {
      path = String(path ?? '');
      if (D.isIdRef(path)) {
        const id = D.parseDriveId(path);
        if (!id) throw new FsError(`${path}: unrecognized Drive link`);
        return this.stackForId(id);
      }
      let stack;
      if (path === '~' || path.startsWith('~/')) { stack = [ROOT, MOUNT.mydrive]; path = path.slice(1); }
      else if (path.startsWith('/')) stack = [ROOT];
      else stack = cwd.slice();
      for (const seg of path.split('/')) {
        if (seg === '' || seg === '.') continue;
        if (seg === '..') { if (stack.length > 1) stack.pop(); continue; }
        const cur = stack[stack.length - 1];
        if (!cur.dir) throw new FsError(`${this.pathOf(stack)}: not a directory`);
        const kids = await this.ls(cur);
        const hit = D.matchName(kids, seg);
        if (!hit) throw new FsError(`${seg}: no such file or directory`);
        stack.push(hit);
      }
      return stack;
    }

    // Build a stack for an arbitrary file id by walking parents to a mount.
    async stackForId(id) {
      const a = this.api;
      const n = D.norm(await a.get(id));
      const chain = [n];
      const rootId = await a.rootId();
      let cur = n;
      for (let i = 0; i < 40 && cur.parents.length; i++) {
        let p;
        try { p = D.norm(await a.get(cur.parents[0])); } catch { break; }
        chain.unshift(p); cur = p;
      }
      const top = chain[0];
      if (top.id === rootId || top.id === 'root') return [ROOT, MOUNT.mydrive, ...chain.slice(1)];
      if (top.driveId && top.id === top.driveId) return [ROOT, MOUNT.drives, { ...top, driveRoot: true, writable: true }, ...chain.slice(1)];
      return [ROOT, MOUNT.shared, ...chain];
    }

    writable(node) { return !!node && (node.writable || (!node.v && node.dir && !node.trashed)); }

    // Split "a/b/c" into a resolved parent stack and the basename "c".
    async parentOf(path, cwd) {
      const p = String(path).replace(/\/+$/, '');
      const i = p.lastIndexOf('/');
      const dir = i < 0 ? '' : (i === 0 ? '/' : p.slice(0, i));
      const base = i < 0 ? p : p.slice(i + 1);
      if (!base || base === '.' || base === '..') throw new FsError(`${path}: invalid name`);
      return { stack: await this.resolve(dir, cwd), base };
    }
  }

  D.VFS = VFS;
})();
