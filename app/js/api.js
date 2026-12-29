// api.js: Drive API v3 client. Every method here has a twin in mock.js.
'use strict';
(() => {
  const D = DOS;
  const BASE = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const PEOPLE = 'https://people.googleapis.com/v1';
  const FIELDS = 'id,name,mimeType,size,quotaBytesUsed,modifiedTime,modifiedByMeTime,viewedByMeTime,createdTime,starred,trashed,parents,owners(displayName,emailAddress,me),lastModifyingUser(displayName),iconLink,webViewLink,thumbnailLink,shortcutDetails,driveId,md5Checksum,shared,description';

  // Export targets for `get` / `cat` on Google-native files.
  const FORMATS = {
    pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html', json: 'application/vnd.google-apps.script+json',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    odt: 'application/vnd.oasis.opendocument.text', ods: 'application/x-vnd.oasis.opendocument.spreadsheet',
    png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', epub: 'application/epub+zip',
  };
  const DEFAULT_EXPORT = { document: 'docx', spreadsheet: 'xlsx', presentation: 'pptx', drawing: 'png', script: 'json', form: 'pdf' };
  const TEXT_EXPORT = { document: 'text/plain', spreadsheet: 'text/csv', presentation: 'text/plain', script: 'application/vnd.google-apps.script+json' };

  class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  D.ApiError = ApiError;
  D.FORMATS = FORMATS;

  D.net = { inflight: 0, total: 0 };
  const track = d => { D.net.inflight += d; if (d > 0) D.net.total++; D.emit('net', D.net.inflight); };
  const qs = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  class DriveAPI {
    constructor() { this.mode = 'live'; this._token = null; this._rootId = null; }

    _getToken(interactive) {
      return new Promise((resolve, reject) => chrome.identity.getAuthToken({ interactive }, t => {
        const err = chrome.runtime.lastError;
        if (err || !t) return reject(new Error(err ? err.message : 'no token'));
        resolve(typeof t === 'string' ? t : t.token);
      }));
    }
    async auth(interactive = true) { this._token = await this._getToken(interactive); return true; }
    async _drop() {
      if (!this._token) return;
      const t = this._token; this._token = null;
      await new Promise(r => chrome.identity.removeCachedAuthToken({ token: t }, r));
    }

    async fetch(url, opts = {}, retry = true) {
      if (!this._token) await this.auth(true);
      track(1);
      let res;
      try { res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + this._token } }); }
      finally { track(-1); }
      if (res.status === 401 && retry) { await this._drop(); await this.auth(true); return this.fetch(url, opts, false); }
      if (!res.ok) {
        let msg = res.statusText || ('HTTP ' + res.status);
        try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch { /* non-json body */ }
        throw new ApiError(res.status, msg);
      }
      return res;
    }
    url(path, q = {}, base = BASE) {
      const u = new URL(base + path);
      for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
      return u.toString();
    }
    async json(path, q, opts) {
      const r = await this.fetch(this.url(path, q), opts);
      return r.status === 204 ? null : r.json();
    }
    _send(method, path, q, body) {
      return this.json(path, { fields: FIELDS, supportsAllDrives: true, ...q }, {
        method, headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: body ? JSON.stringify(body) : undefined,
      });
    }

    async list(q, { orderBy = 'folder,name_natural', limit = 5000, driveId } = {}) {
      const out = []; let pageToken;
      do {
        const p = { q, fields: `nextPageToken,files(${FIELDS})`, pageSize: Math.min(1000, limit - out.length), orderBy, pageToken, supportsAllDrives: true, includeItemsFromAllDrives: true };
        if (driveId) { p.corpora = 'drive'; p.driveId = driveId; }
        const j = await this.json('/files', p);
        out.push(...j.files);
        pageToken = j.nextPageToken;
      } while (pageToken && out.length < limit);
      return out;
    }

    // ----- listings -----
    about() { return this.json('/about', { fields: 'user(displayName,emailAddress,photoLink),storageQuota' }); }
    children(id) { return this.list(`'${qs(id)}' in parents and trashed=false`); }
    shared() { return this.list('sharedWithMe=true and trashed=false', { orderBy: 'sharedWithMeTime desc' }); }
    starred() { return this.list('starred=true and trashed=false'); }
    recent() { return this.list(`mimeType!='${D.FOLDER}' and trashed=false`, { orderBy: 'viewedByMeTime desc', limit: 150 }); }
    trash() { return this.list('trashed=true', { orderBy: 'modifiedTime desc', limit: 1000 }); }
    hot() {
      const since = new Date(Date.now() - 45 * 864e5).toISOString();
      return this.list(`trashed=false and (viewedByMeTime > '${since}' or modifiedTime > '${since}')`, { orderBy: 'modifiedTime desc', limit: 300 });
    }
    search(text, { limit = 200, nameOnly = false } = {}) {
      const t = qs(text);
      const q = nameOnly ? `name contains '${t}' and trashed=false` : `(name contains '${t}' or fullText contains '${t}') and trashed=false`;
      return this.list(q, { orderBy: nameOnly ? 'viewedByMeTime desc' : undefined, limit });
    }
    async drives() {
      try { return (await this.json('/drives', { pageSize: 100, fields: 'drives(id,name)' })).drives || []; }
      catch (e) { if (e.status === 403) return []; throw e; }
    }
    get(id) { return this.json('/files/' + encodeURIComponent(id), { fields: FIELDS, supportsAllDrives: true }); }
    async rootId() { if (!this._rootId) this._rootId = (await this.json('/files/root', { fields: 'id' })).id; return this._rootId; }

    // ----- mutations -----
    mkdir(name, parent) { return this._send('POST', '/files', {}, { name, mimeType: D.FOLDER, parents: [parent] }); }
    async createFile(name, parent, mimeType, blob) {
      if (!blob) return this._send('POST', '/files', {}, { name, mimeType, parents: [parent] });
      const f = new File([blob], name, { type: mimeType });
      return this.upload(f, parent);
    }
    update(id, meta = {}, { add, remove } = {}) { return this._send('PATCH', '/files/' + encodeURIComponent(id), { addParents: add, removeParents: remove }, meta); }
    rename(id, name) { return this.update(id, { name }); }
    move(id, add, remove, name) { return this.update(id, name ? { name } : {}, { add, remove }); }
    setTrashed(id, v) { return this.update(id, { trashed: v }); }
    setStarred(id, v) { return this.update(id, { starred: v }); }
    touch(id) { return this.update(id, { modifiedTime: new Date().toISOString() }); }
    copy(id, name, parent) { return this._send('POST', `/files/${encodeURIComponent(id)}/copy`, {}, { name, parents: [parent] }); }
    purge(id) { return this.json('/files/' + encodeURIComponent(id), { supportsAllDrives: true }, { method: 'DELETE' }); }
    emptyTrash() { return this.json('/files/trash', {}, { method: 'DELETE' }); }

    async upload(file, parent, onProgress) {
      const type = file.type || 'application/octet-stream';
      const init = await this.fetch(this.url('/files', { uploadType: 'resumable', supportsAllDrives: true, fields: FIELDS }, UPLOAD), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type },
        body: JSON.stringify({ name: file.name, parents: [parent] }),
      });
      const loc = init.headers.get('Location');
      if (!loc) throw new Error('upload session was not created');
      return new Promise((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open('PUT', loc);
        x.setRequestHeader('Content-Type', type);
        x.upload.onprogress = e => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
        x.onload = () => x.status < 300 ? resolve(JSON.parse(x.responseText)) : reject(new ApiError(x.status, 'upload failed: HTTP ' + x.status));
        x.onerror = () => reject(new Error('network error during upload'));
        x.onloadend = () => track(-1);
        track(1);
        x.send(file);
      });
    }
    async writeText(id, text, mime = 'text/plain') {
      const r = await this.fetch(this.url('/files/' + encodeURIComponent(id), { uploadType: 'media', supportsAllDrives: true, fields: FIELDS }, UPLOAD), {
        method: 'PATCH', headers: { 'Content-Type': mime + '; charset=UTF-8' }, body: text,
      });
      return r.json();
    }

    // ----- content -----
    _gtype(n) { return n.mime.slice(D.GAPPS.length); }
    async readText(n) {
      let res;
      if (D.isNative(n)) {
        const t = TEXT_EXPORT[this._gtype(n)];
        if (!t) throw new Error(`can't render ${D.kind(n).tag} as text, try: get ${D.quote(n.name)}`);
        res = await this.fetch(this.url(`/files/${n.id}/export`, { mimeType: t }));
      } else {
        if (n.size > 8 * 1024 * 1024) throw new Error('file too large to print (>8MB), use get');
        res = await this.fetch(this.url('/files/' + n.id, { alt: 'media', supportsAllDrives: true }));
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.subarray(0, 8000).includes(0)) throw new Error(`${n.name}: binary file`);
      return new TextDecoder().decode(buf);
    }
    async download(n, fmt) {
      if (D.isNative(n)) {
        const f = fmt || DEFAULT_EXPORT[this._gtype(n)];
        if (!f || !FORMATS[f]) throw new Error(`no export format for ${D.kind(n).tag}${fmt ? ` as ${fmt}` : ''}`);
        const r = await this.fetch(this.url(`/files/${n.id}/export`, { mimeType: FORMATS[f] }));
        return { blob: await r.blob(), filename: `${n.name}.${f === 'json' ? 'json' : f}` };
      }
      const r = await this.fetch(this.url('/files/' + n.id, { alt: 'media', supportsAllDrives: true }));
      return { blob: await r.blob(), filename: n.name };
    }

    // ----- sharing / history -----
    async permissions(id) {
      return (await this.json(`/files/${id}/permissions`, { supportsAllDrives: true, fields: 'permissions(id,type,role,emailAddress,displayName,domain)' })).permissions || [];
    }
    share(id, email, role, notify) {
      return this.json(`/files/${id}/permissions`, { supportsAllDrives: true, sendNotificationEmail: notify }, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'user', role, emailAddress: email }),
      });
    }
    async revisions(id) {
      return (await this.json(`/files/${id}/revisions`, { fields: 'revisions(id,modifiedTime,lastModifyingUser(displayName),size,keepForever)' })).revisions || [];
    }

    // ----- contacts (People API) -----
    async _people(path, params = []) {
      const u = new URL(PEOPLE + path);
      for (const [k, v] of params) u.searchParams.append(k, v);
      try { return await (await this.fetch(u.toString())).json(); }
      catch (e) {
        if (e.status === 403 && /People API|has not been used|disabled|insufficient/i.test(e.message)) {
          throw new ApiError(403, 'contacts unavailable: enable the People API in your Google Cloud project, then reload DRIVE//OS to re-grant access');
        }
        throw e;
      }
    }
    // Contact labels: [{ id, name, count }]
    async labels() {
      const j = await this._people('/contactGroups', [['pageSize', '1000'], ['groupFields', 'name,memberCount,groupType']]);
      return (j.contactGroups || [])
        .filter(g => g.groupType === 'USER_CONTACT_GROUP' || g.resourceName === 'contactGroups/myContacts' || g.resourceName === 'contactGroups/starred')
        .map(g => ({ id: g.resourceName, name: g.formattedName || g.name, count: g.memberCount || 0 }));
    }
    // Members of a label: [{ name, email }] (contacts without an email are skipped)
    async labelMembers(id) {
      const g = await this._people('/' + id, [['maxMembers', '1000']]);
      const names = g.memberResourceNames || [];
      const out = [];
      for (let i = 0; i < names.length; i += 200) {
        const j = await this._people('/people:batchGet', [['personFields', 'names,emailAddresses'], ...names.slice(i, i + 200).map(r => ['resourceNames', r])]);
        for (const r of j.responses || []) {
          const p = r.person || {};
          const email = p.emailAddresses && p.emailAddresses[0] && p.emailAddresses[0].value;
          if (email) out.push({ name: (p.names && p.names[0] && p.names[0].displayName) || email, email });
        }
      }
      return out;
    }
  }

  D.DriveAPI = DriveAPI;
})();
