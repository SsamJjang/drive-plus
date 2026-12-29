// migrate.js: runs once in an offscreen page. See background.js.
'use strict';
{
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k.startsWith('dos:')) continue;
    try { data[k] = JSON.parse(localStorage.getItem(k)); } catch { /* not ours */ }
  }
  chrome.runtime.sendMessage({ type: 'legacy-store', data });
}
