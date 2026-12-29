// background.js: launches DRIVE//OS from the toolbar, a hotkey, the omnibox, or the Drive page.
//
// The app always lives at a real drive.google.com address. content/launcher.js
// draws it there. A tab that should open as the app gets a note in
// storage.session. Search text and commands travel in that note, never in the
// URL, so a link on some website can't make the app run a command.
const HOME = 'https://drive.google.com/drive/my-drive';
const noteKey = tabId => 'open:' + tabId;
const isDrive = url => /^https:\/\/drive\.google\.com\//.test(url || '');

async function openApp({ url, q, run, from, replace, active = true } = {}) {
  const u = new URL(isDrive(url) ? url : HOME);
  u.searchParams.set('dos', '1'); // launcher.js strips this straight away
  const tab = replace
    ? await chrome.tabs.update(replace, { url: u.href })
    : await chrome.tabs.create({ url: u.href, active, ...(from ? { index: from.index + 1, windowId: from.windowId, openerTabId: from.id } : {}) });
  await chrome.storage.session.set({ [noteKey(tab.id)]: { q, run } });
}

chrome.action.onClicked.addListener(tab => openApp({ from: tab }));

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === 'open-driveos') openApp({ from: tab });
});

// Omnibox: "dr <query>" searches, "dr :<command>" runs a shell command.
chrome.omnibox.setDefaultSuggestion({ description: 'DRIVE//OS: search Drive for "%s"  (start with : to run a shell command)' });
chrome.omnibox.onInputEntered.addListener(async (text, disposition) => {
  const t = text.trim();
  const what = t.startsWith(':') ? { run: t.slice(1) } : { q: t };
  if (disposition === 'currentTab') {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) return openApp({ ...what, replace: tab.id });
  }
  openApp({ ...what, active: disposition !== 'newBackgroundTab' });
});

chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove(noteKey(id)));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || sender.id !== chrome.runtime.id) return;
  if (msg.type === 'open') {
    openApp({ url: msg.url, active: msg.active !== false, ...(msg.replace && sender.tab ? { replace: sender.tab.id } : { from: sender.tab }) });
  } else if (msg.type === 'peek-note' && sender.tab) {
    // launcher.js: was this tab opened as the app? (Drive may redirect and lose ?dos=1.)
    const k = noteKey(sender.tab.id);
    chrome.storage.session.get(k).then(r => reply(!!r[k]));
    return true;
  } else if (msg.type === 'take-note' && sender.tab) {
    const k = noteKey(sender.tab.id);
    chrome.storage.session.get(k).then(async r => { await chrome.storage.session.remove(k); reply(r[k] || null); });
    return true;
  } else if (msg.type === 'legacy-store') {
    importLegacy(msg.data);
  }
});

// Pins, theme, aliases and history used to live in the localStorage of the
// chrome-extension:// page, which the app can't see from drive.google.com.
// Copy them into chrome.storage once, on update.
chrome.runtime.onInstalled.addListener(async () => {
  if ((await chrome.storage.local.get('migrated')).migrated) return;
  try {
    await chrome.offscreen.createDocument({ url: 'app/migrate.html', reasons: ['LOCAL_STORAGE'], justification: 'Carry saved settings over from the previous version' });
  } catch (e) { console.warn('settings migration skipped', e); }
});
async function importLegacy(data) {
  const have = await chrome.storage.local.get(null);
  const add = Object.fromEntries(Object.entries(data || {}).filter(([k]) => !(k in have)));
  await chrome.storage.local.set({ ...add, migrated: true });
  await chrome.offscreen.closeDocument().catch(() => {});
}
