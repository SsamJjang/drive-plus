// launcher.js: runs on drive.google.com.
//
// Draws DRIVE//OS over the page while the address bar keeps the real Drive
// link, so bookmarks, reload, back and copy-paste of the URL all just work.
// A tab shows the app when it was opened as the app, or when takeover is on.
// ?dos=0 keeps classic Drive for one tab.
(() => {
  if (window.top !== window) return;
  // Only the folder browser (/, /drive/...) becomes the app or gets the button.
  // File viewers (/file/d/<id>/view) must stay plain Drive.
  if (location.pathname !== '/' && !/^\/drive(\/|$)/.test(location.pathname)) return;

  const MODE = 'dos-mode';         // sessionStorage, per tab: 'app' | 'classic'
  const TAKEOVER = 'dos-takeover'; // localStorage mirror of the setting, readable before Drive starts
  const get = (s, k) => { try { return window[s].getItem(k); } catch { return null; } };
  const set = (s, k, v) => { try { window[s].setItem(k, v); } catch { /* storage blocked */ } };

  const here = new URL(location.href);
  const flag = here.searchParams.get('dos');
  if (flag !== null) {
    set('sessionStorage', MODE, flag === '0' ? 'classic' : 'app');
    here.searchParams.delete('dos');
    history.replaceState(history.state, '', here);
  }
  const mode = get('sessionStorage', MODE);

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'sync' && ch.takeover) set('localStorage', TAKEOVER, ch.takeover.newValue ? '1' : '0');
  });

  if (mode === 'app' || (mode !== 'classic' && get('localStorage', TAKEOVER) === '1')) return mountApp();

  const becomeApp = () => { set('sessionStorage', MODE, 'app'); location.reload(); };
  if (mode !== 'classic') {
    chrome.runtime.sendMessage({ type: 'peek-note' }).then(yes => { if (yes) becomeApp(); }).catch(() => {});
    chrome.storage.sync.get({ takeover: false }).then(({ takeover }) => {
      set('localStorage', TAKEOVER, takeover ? '1' : '0');
      if (takeover) location.reload();
    });
  }
  if (document.body) mountButton(); else document.addEventListener('DOMContentLoaded', mountButton, { once: true });

  function mountButton() {
    if (document.getElementById('dos-launch')) return;
    const b = document.createElement('button');
    b.id = 'dos-launch';
    b.title = 'Open in DRIVE//OS (Alt+Shift+D)';
    b.innerHTML = '<span class="dos-l">◢</span>DRIVE<span class="dos-s">//</span>OS';
    b.addEventListener('click', e => {
      if (e.ctrlKey || e.metaKey) chrome.runtime.sendMessage({ type: 'open', url: location.href });
      else becomeApp();
    });
    document.body.appendChild(b);
  }

  function mountApp() {
    // Block classic Drive's scripts so it never starts. (Not window.stop(): this
    // early it leaves the tab unable to paint.)
    const root = document.documentElement;
    const guard = document.createElement('head'), csp = document.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy'; csp.content = "script-src 'none'";
    guard.append(csp);
    root.prepend(guard);

    const origin = new URL(chrome.runtime.getURL('')).origin;
    // Keep the /u/1 part when several Google accounts are signed in.
    const account = (/^\/drive(\/u\/\d+)(?=\/|$)/.exec(location.pathname) || [])[1] || '';

    const frame = document.createElement('iframe');
    let title = 'DRIVE//OS';
    const setTitle = t => { title = String(t); document.title = title; };
    frame.allow = 'clipboard-read; clipboard-write';
    frame.src = chrome.runtime.getURL('app/index.html') + '?embed=1#' + encodeURIComponent(location.href);
    // !important: Drive's own stylesheets are still on the page until it finishes loading.
    root.style.cssText = 'margin:0!important;overflow:hidden!important;background:#121314!important';
    frame.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;width:100%!important;height:100%!important;border:0!important;display:block!important;z-index:2147483647!important';

    const send = msg => frame.contentWindow && frame.contentWindow.postMessage(msg, origin);
    let ready = false;

    window.addEventListener('message', e => {
      if (e.source !== frame.contentWindow || e.origin !== origin || !e.data) return;
      const m = e.data;
      if (m.type === 'ready') { ready = true; frame.focus(); }
      else if (m.type === 'title') setTitle(m.title);
      else if (m.type === 'go') history.go(m.delta < 0 ? -1 : 1);
      else if (m.type === 'loc') {
        const u = new URL(m.url);
        if (u.origin !== location.origin || !u.pathname.startsWith('/drive/')) return;
        u.pathname = u.pathname.replace(/^\/drive/, '/drive' + account);
        history[m.push ? 'pushState' : 'replaceState']({ dos: m.key }, '', u);
        setTitle(m.title);
      }
    });
    window.addEventListener('popstate', e => send({ type: 'pop', key: e.state && e.state.dos, url: location.href }));
    window.addEventListener('focus', () => frame.focus());

    root.append(frame);
    // Drive's markup is dead weight now. The frame itself must not move, or it reloads.
    const clean = () => {
      for (const el of [...root.children]) if (el !== frame && el !== guard) el.remove();
      const icon = document.createElement('link');
      icon.rel = 'icon'; icon.type = 'image/svg+xml'; icon.href = chrome.runtime.getURL('app/icon.svg');
      guard.append(icon);
      setTitle(title);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', clean, { once: true }); else clean();

    // Never leave someone locked out of Drive: if the app can't load, show classic.
    setTimeout(() => { if (!ready) { set('sessionStorage', MODE, 'classic'); location.reload(); } }, 10000);
  }
})();
