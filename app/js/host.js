// host.js: the page around the app. Owns the address bar and browser history.
//
// Installed, the app is a frame inside drive.google.com and content/launcher.js
// does the history calls for us. Opened as a plain page (demo), it uses its own.
'use strict';
(() => {
  const D = DOS;
  const DRIVE = 'https://drive.google.com';
  const params = new URLSearchParams(location.search);
  const isExt = !!(window.chrome && chrome.runtime && chrome.runtime.id && chrome.identity);
  const embedded = isExt && params.has('embed') && window.parent !== window;
  const post = m => window.parent.postMessage(m, DRIVE);
  const NAMED = { 'my-drive': '~', home: '~', 'shared-with-me': '/shared', starred: '/starred', recent: '/recent', trash: '/trash', 'shared-drives': '/drives' };

  D.host = {
    isExt, embedded,
    initialUrl() {
      try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
    },
    setLoc({ url, title, key, push }) {
      if (embedded) return post({ type: 'loc', url, title, key, push });
      history[push ? 'pushState' : 'replaceState']({ dos: key }, '', '#' + encodeURIComponent(url));
      document.title = title;
    },
    setTitle(title) { if (embedded) post({ type: 'title', title }); else document.title = title; },
    go(delta) { if (embedded) post({ type: 'go', delta }); else history.go(delta); },
    onPop(fn) {
      if (embedded) {
        window.addEventListener('message', e => {
          if (e.source === window.parent && e.origin === DRIVE && e.data && e.data.type === 'pop') fn(e.data.key, e.data.url);
        });
      } else window.addEventListener('popstate', e => fn(e.state && e.state.dos, this.initialUrl()));
    },
    // Open a Drive address as the app in another browser tab.
    openTab(url) {
      if (isExt) return chrome.runtime.sendMessage({ type: 'open', url });
      window.open(location.pathname + location.search + '#' + encodeURIComponent(url), '_blank', 'noopener');
    },
  };

  // Drive address → something vfs.resolve understands.
  D.pathFromUrl = s => {
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.origin !== DRIVE) return null;
    if (u.hash === '#root') return '/';
    if (u.hash === '#hot') return '/hot';
    const id = D.parseDriveId(s);
    if (id) return 'id:' + id;
    const m = /^\/drive(?:\/u\/\d+)?\/([\w-]+)/.exec(u.pathname);
    return (m && NAMED[m[1]]) || '~';
  };

  if (embedded) post({ type: 'ready' });
})();
