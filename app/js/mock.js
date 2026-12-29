// mock.js: in-memory Drive with the same surface as DriveAPI.
// Used for ?demo, and automatically when the page isn't running as an extension.
'use strict';
(() => {
  const D = DOS;
  const G = t => D.GAPPS + t;
  const MIME = { txt: 'text/plain', md: 'text/markdown', py: 'text/x-python', js: 'text/javascript', json: 'application/json', csv: 'text/csv', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', zip: 'application/zip', mp4: 'video/mp4', html: 'text/html' };
  const mimeFor = name => MIME[D.ext(name)] || 'application/octet-stream';

  class MockAPI {
    constructor() {
      this.mode = 'demo'; this.files = new Map(); this._n = 0; this.drv = [];
      this.user = { displayName: 'Demo User', emailAddress: 'demo@drive.os' };
      this.seed();
    }
    async _lag() {
      D.net.inflight++; D.net.total++; D.emit('net', D.net.inflight);
      await D.sleep(60 + Math.random() * 140);
      D.net.inflight--; D.emit('net', D.net.inflight);
    }
    _id() { return 'mk' + (++this._n).toString(36).padStart(4, '0') + Math.random().toString(36).slice(2, 12); }
    _add(name, mime, parent, o = {}) {
      const id = o.id || this._id();
      const ageDays = o.age ?? Math.random() * 120;
      const t = new Date(Date.now() - ageDays * 864e5).toISOString();
      const content = o.content ?? (D.isTextLike({ name, mime }) ? `# ${name}\n` : undefined);
      const f = {
        id, name, mimeType: mime, parents: parent ? [parent] : [], createdTime: t, modifiedTime: t,
        viewedByMeTime: o.viewed === false ? undefined : new Date(Date.now() - ageDays * 0.6 * 864e5).toISOString(),
        starred: !!o.starred, trashed: !!o.trashed, shared: !!o.owner,
        owners: [{ displayName: o.owner || this.user.displayName, emailAddress: o.owner ? 'someone@school.edu' : this.user.emailAddress, me: !o.owner }],
        webViewLink: `https://drive.google.com/${mime === D.FOLDER ? 'drive/folders' : 'file/d'}/${id}`,
        _content: content, _sharedWithMe: !!o.owner && !parent, driveId: o.driveId,
      };
      if (o.size != null) f.size = String(o.size);
      else if (content !== undefined) f.size = String(new Blob([content]).size);
      this.files.set(id, f);
      return id;
    }
    seed() {
      const R = 'root';
      this.files.set(R, { id: R, name: 'My Drive', mimeType: D.FOLDER, parents: [] });
      const dir = (n, p, o) => this._add(n, D.FOLDER, p, o);
      const file = (n, p, o = {}) => this._add(n, o.mime || mimeFor(n), p, o);
      const gdoc = (n, t, p, o) => this._add(n, G(t), p, o);

      const proj = dir('Projects', R, { starred: true, age: 1 });
      const apex = dir('apex', proj, { age: 0.2 });
      file('server.py', apex, { age: 0.3, content: 'from flask import Flask\n\napp = Flask(__name__)\n\n@app.route("/")\ndef index():\n    return "hello from apex"\n\nif __name__ == "__main__":\n    app.run(port=5000)\n' });
      file('script.js', apex, { age: 0.2, content: "// client entry\nconst $ = s => document.querySelector(s);\n\nwindow.addEventListener('load', () => {\n  $('#app').textContent = 'ready';\n});\n" });
      file('README.md', apex, { age: 4, content: '# APEX\n\nSocial platform for students.\n\n## Run\n\n    python server.py\n\n## Stack\n- Flask\n- Redis\n- Celery\n' });
      const design = dir('design', apex, { age: 9 });
      file('logo.png', design, { size: 48213, age: 9 });
      file('mockup-v3.png', design, { size: 913442, age: 12 });
      const dos = dir('drive-os', proj, { age: 0.1 });
      file('manifest.json', dos, { age: 0.1, content: '{\n  "manifest_version": 3,\n  "name": "DRIVE//OS",\n  "version": "2.0.0"\n}\n' });
      file('ideas.md', dos, { age: 0.5, content: '- terminal in drive\n- vim keys\n- command palette\n- pipes: ls | grep pdf | wc -l\n' });

      const school = dir('School', R, { age: 2 });
      const phys = dir('AP Physics C', school, { age: 2, starred: true });
      gdoc('Lab 3 - Projectile Motion', 'document', phys, { age: 2 });
      file('Problem Set 7.pdf', phys, { size: 1832211, age: 6 });
      file('trial-data.csv', phys, { age: 2, content: 'trial,angle_deg,range_m\n1,30,4.12\n2,45,4.71\n3,60,4.05\n4,45,4.69\n5,15,2.38\n' });
      const lang = dir('AP Lang', school, { age: 5 });
      gdoc('Rhetorical Analysis Draft', 'document', lang, { age: 5 });
      gdoc('Vocab Unit 4', 'spreadsheet', lang, { age: 20 });
      const calc = dir('Calc BC', school, { age: 14 });
      file('formula-sheet.pdf', calc, { size: 402113, age: 30 });
      gdoc('Series Convergence Notes', 'document', calc, { age: 14 });

      const photos = dir('Photos', R, { age: 30 });
      for (let i = 0; i < 9; i++) file(`IMG_04${12 + i}.jpg`, photos, { size: 2100000 + i * 91234, age: 30 + i });
      file('screen-recording.mp4', photos, { size: 48211902, age: 40 });

      const arch = dir('Archive', R, { age: 200 });
      file('old-backup-2024.zip', arch, { size: 731882011, age: 400 });
      file('notes-2024.txt', arch, { age: 380 });

      gdoc('Resume', 'document', R, { age: 21, starred: true });
      gdoc('Budget 2026', 'spreadsheet', R, { age: 3 });
      gdoc('Club Pitch Deck', 'presentation', R, { age: 8 });
      gdoc('Event Signup', 'form', R, { age: 60 });
      file('todo.txt', R, { age: 0.05, content: '[x] ship drive-os\n[ ] study for physics test\n[ ] finish lang draft\n[ ] reply to club email\n' });

      gdoc('Club Roster', 'spreadsheet', null, { owner: 'Ms. Park', age: 4 });
      const grp = dir('Chem Group Project', null, { owner: 'Jordan Lee', age: 7 });
      gdoc('Lab Report (shared)', 'document', grp, { owner: 'Jordan Lee', age: 7 });
      file('titration.csv', grp, { owner: 'Jordan Lee', age: 7, content: 'volume_ml,ph\n0,2.1\n5,2.4\n10,3.1\n12.5,7.0\n15,11.2\n' });

      file('scratch.txt', R, { trashed: true, age: 3 });

      const dId = 'drv_robotics';
      this.drv.push({ id: dId, name: 'Robotics Team' });
      this.files.set(dId, { id: dId, name: 'Robotics Team', mimeType: D.FOLDER, parents: [], driveId: dId });
      gdoc('Build Season Plan', 'document', dId, { owner: 'Robotics Team', driveId: dId, age: 3 });
      file('drivetrain.step', dId, { size: 5412311, owner: 'Robotics Team', driveId: dId, age: 10 });
    }

    _out(f) { const { _content, _sharedWithMe, ...rest } = f; return { ...rest }; }
    _all(pred) { return [...this.files.values()].filter(f => f.id !== 'root' && !this.drv.some(d => d.id === f.id) && pred(f)).map(f => this._out(f)); }
    _f(id) { const f = this.files.get(id === 'root' ? 'root' : id); if (!f) throw new D.ApiError(404, 'File not found: ' + id); return f; }

    async auth() { return true; }
    async about() {
      await this._lag();
      const used = [...this.files.values()].reduce((s, f) => s + (+f.size || 0), 0);
      return { user: this.user, storageQuota: { limit: String(15 * 1024 ** 3), usage: String(used + 2.1 * 1024 ** 3), usageInDrive: String(used), usageInDriveTrash: '0' } };
    }
    async children(id) { await this._lag(); return this._all(f => !f.trashed && f.parents.includes(id)); }
    async shared() { await this._lag(); return this._all(f => !f.trashed && f._sharedWithMe); }
    async starred() { await this._lag(); return this._all(f => !f.trashed && f.starred); }
    async recent() { await this._lag(); return this._all(f => !f.trashed && f.mimeType !== D.FOLDER).sort((a, b) => (b.viewedByMeTime || '').localeCompare(a.viewedByMeTime || '')).slice(0, 150); }
    async hot() { return this.recent(); }
    async trash() { await this._lag(); return this._all(f => f.trashed); }
    async search(text, { nameOnly = false, limit = 200 } = {}) {
      await this._lag();
      const t = text.toLowerCase();
      return this._all(f => !f.trashed && (f.name.toLowerCase().includes(t) || (!nameOnly && (f._content || '').toLowerCase().includes(t)))).slice(0, limit);
    }
    async drives() { await this._lag(); return this.drv.slice(); }
    async get(id) { await this._lag(); return this._out(this._f(id)); }
    async rootId() { return 'root'; }

    async mkdir(name, parent) { await this._lag(); return this.get(this._add(name, D.FOLDER, parent, { age: 0 })); }
    async createFile(name, parent, mime, blob) {
      await this._lag();
      const content = blob ? await blob.text() : (mime.startsWith(D.GAPPS) ? undefined : '');
      return this.get(this._add(name, mime, parent, { age: 0, content }));
    }
    async update(id, meta = {}, { add, remove } = {}) {
      await this._lag();
      const f = this._f(id);
      Object.assign(f, meta);
      if (remove) f.parents = f.parents.filter(p => !remove.split(',').includes(p));
      if (add) f.parents.push(add);
      if (!('modifiedTime' in meta)) f.modifiedTime = new Date().toISOString();
      return this._out(f);
    }
    rename(id, name) { return this.update(id, { name }); }
    move(id, add, remove, name) { return this.update(id, name ? { name } : {}, { add, remove }); }
    setTrashed(id, v) { return this.update(id, { trashed: v }); }
    setStarred(id, v) { return this.update(id, { starred: v }); }
    touch(id) { return this.update(id, { modifiedTime: new Date().toISOString() }); }
    async copy(id, name, parent) {
      await this._lag();
      const f = this._f(id);
      return this.get(this._add(name || 'Copy of ' + f.name, f.mimeType, parent, { age: 0, content: f._content, size: f._content === undefined ? +f.size || undefined : undefined }));
    }
    async purge(id) { await this._lag(); this.files.delete(id); return null; }
    async emptyTrash() { await this._lag(); for (const [id, f] of this.files) if (f.trashed) this.files.delete(id); return null; }
    async upload(file, parent, onProgress) {
      for (let p = 0; p <= 1; p += 0.25) { onProgress && onProgress(p); await D.sleep(80); }
      const content = file.size < 2e6 ? await file.text() : undefined;
      return this.get(this._add(file.name, file.type || mimeFor(file.name), parent, { age: 0, content, size: file.size }));
    }
    async writeText(id, text) {
      await this._lag();
      const f = this._f(id);
      f._content = text; f.size = String(new Blob([text]).size); f.modifiedTime = new Date().toISOString();
      return this._out(f);
    }
    async readText(n) {
      await this._lag();
      const f = this._f(n.id);
      if (f.mimeType === G('spreadsheet')) return 'col_a,col_b\n1,2\n3,4\n';
      if (f.mimeType === G('document')) return `${f.name}\n\n(demo mode: Google Doc text export goes here)\n`;
      if (D.isNative(n)) throw new Error(`can't render ${D.kind(n).tag} as text`);
      if (f._content === undefined) throw new Error(`${n.name}: binary file`);
      return f._content;
    }
    async download(n, fmt) {
      await this._lag();
      const f = this._f(n.id);
      const body = f._content ?? `demo placeholder for ${f.name}\n`;
      return { blob: new Blob([body]), filename: D.isNative(n) ? `${n.name}.${fmt || 'txt'}` : n.name };
    }
    async permissions(id) {
      await this._lag();
      const f = this._f(id);
      return [{ id: 'p0', type: 'user', role: 'owner', displayName: f.owners ? f.owners[0].displayName : 'you', emailAddress: f.owners ? f.owners[0].emailAddress : '' }, { id: 'p1', type: 'anyone', role: 'reader' }];
    }
    async share(id, email) {
      await this._lag();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new D.ApiError(400, 'The specified emailAddress is invalid or not applicable for the given permission type.');
      return { id: 'p' + Date.now() };
    }
    async labels() {
      await this._lag();
      return [{ id: 'contactGroups/ec', name: 'ECECECEC', count: 3 }, { id: 'contactGroups/club', name: 'Robotics Club', count: 2 }, { id: 'contactGroups/myContacts', name: 'My Contacts', count: 5 }];
    }
    async labelMembers(id) {
      await this._lag();
      const m = {
        'contactGroups/ec': [{ name: 'Alex Kim', email: 'alex@school.edu' }, { name: 'Sam Park', email: 'sam@school.edu' }, { name: 'Jordan Lee', email: 'jordan@gmail.com' }],
        'contactGroups/club': [{ name: 'Taylor Choi', email: 'taylor@school.edu' }, { name: 'Riley Han', email: 'riley@gmail.com' }],
      };
      return m[id] || [];
    }
    async revisions(id) {
      await this._lag();
      const f = this._f(id);
      const t = new Date(f.modifiedTime).getTime();
      return [3, 2, 1, 0].map(i => ({ id: String(i + 1), modifiedTime: new Date(t - i * 36e5 * 7).toISOString(), lastModifyingUser: { displayName: 'you' }, size: f.size }));
    }
  }

  D.MockAPI = MockAPI;
})();
