// main.js: boot sequence. Every line printed here reflects a real step.
'use strict';
(() => {
  const D = DOS, $ = D.$;
  const params = new URLSearchParams(location.search);
  const { isExt, embedded } = D.host;

  // Old bookmarks to the chrome-extension:// page: send them to the Drive address.
  if (isExt && !embedded && !params.has('demo')) {
    const id = params.get('id');
    chrome.runtime.sendMessage({ type: 'open', replace: true, url: id ? 'https://drive.google.com/drive/folders/' + encodeURIComponent(id) : undefined });
    return;
  }

  const LABEL = { ok: '  OK  ', run: '  ..  ', fail: ' FAIL ', info: ' INFO ' };

  const log = $('#boot-log');
  const line = (st, text) => {
    const d = document.createElement('div');
    d.innerHTML = `<span class="bs ${st}">[${LABEL[st]}]</span> <span class="bt"></span>`;
    d.querySelector('.bt').textContent = text;
    log.appendChild(d);
    return {
      set(st2, t2) { d.querySelector('.bs').className = 'bs ' + st2; d.querySelector('.bs').textContent = `[${LABEL[st2]}]`; if (t2) d.querySelector('.bt').textContent = t2; },
    };
  };

  function initialPath() {
    return D.pathFromUrl(D.host.initialUrl());
  }

  async function boot(mode) {
    log.textContent = '';
    $('#boot-actions').hidden = true;
    line('info', `DRIVE//OS ${D.VERSION} · ${new Date().toISOString().replace('T', ' ').slice(0, 19)}Z`);
    if (!isExt && mode === 'demo') line('info', 'not running as an extension, falling back to demo mode');

    const api = mode === 'demo' ? new D.MockAPI() : new D.DriveAPI();
    let l = line('run', mode === 'demo' ? 'mounting in-memory demo drive' : 'chrome.identity: requesting OAuth token');
    try {
      await api.auth(true);
      l.set('ok', mode === 'demo' ? 'demo drive mounted (nothing here touches Google)' : 'token acquired · scope drive');
    } catch (e) {
      l.set('fail', 'auth: ' + e.message);
      if (/client.?id|oauth2/i.test(e.message)) line('info', 'check that oauth2.client_id in manifest.json belongs to this extension ID');
      return fail();
    }

    let about;
    l = line('run', 'GET /drive/v3/about');
    try {
      about = await api.about();
      const q = about.storageQuota || {};
      l.set('ok', `user ${about.user.emailAddress} · ${D.fmtSize(+q.usage)}${q.limit ? ' / ' + D.fmtSize(+q.limit) : ''} used`);
    } catch (e) { l.set('fail', 'about: ' + e.message); return fail(); }

    l = line('run', 'mounting ' + D.MOUNTS.map(m => '/' + m.name).join(' '));
    const os = new D.OS(api, about);
    window.os = os; // handy from devtools
    $('#os').hidden = false;
    try {
      await os.start(initialPath());
      l.set('ok');
    } catch (e) { l.set('fail', 'mount: ' + e.message); console.error(e); return fail(); }
    line('ok', `dsh ready · ${D.net.total} requests · ${Date.now() - performance.timing.navigationStart}ms`);

    await D.sleep(mode === 'demo' ? 350 : 200);
    $('#boot').classList.add('done');
    setTimeout(() => $('#boot').remove(), 450);

    // Omnibox text comes from the background page, never from the URL.
    const note = embedded ? await chrome.runtime.sendMessage({ type: 'take-note' }).catch(() => null) : null;
    if (note && note.q) os.palette.show(note.q);
    if (note && note.run) os.term.run(note.run);
  }

  function fail() {
    $('#boot-actions').hidden = false;
    $('#boot-retry').hidden = !isExt;
  }

  $('#boot-retry').addEventListener('click', () => boot('live'));
  $('#boot-demo').addEventListener('click', () => boot('demo'));

  D.store.init().then(() => boot(params.has('demo') || !isExt ? 'demo' : 'live'));
})();
