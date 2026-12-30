// ==UserScript==
// @name         Crimson Thread Operations
// @namespace    torn-pda-company-addiction-alert
// @version      0.2.7
// @description  Tells a company employee to go to rehab when addiction costs them 10 or more effectiveness. Lets the company director know it is installed.
// @match        https://www.torn.com/*
// @run-at       document-end
// @downloadURL  https://raw.githubusercontent.com/cwkidder/Forsaken-Torn-Scripts/main/company-addiction-alert.user.js
// @updateURL    https://raw.githubusercontent.com/cwkidder/Forsaken-Torn-Scripts/main/company-addiction-alert.user.js
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api.torn.com
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==

(() => {
  'use strict';
  if (window.top !== window.self || window.__companyAddictionAlert) return;
  window.__companyAddictionAlert = true;

  // ---- Things you may want to change ----
  const LIMIT = -10; // the bar shows at this addiction or worse
  const TITLE = 'ACTION REQUIRED';
  const message = (addiction) => `You are at ${addiction} addiction. I need you to go to rehab.`;
  const PREVIEW = 0; // set to -24 to see the bar without being addicted, then back to 0
  const INSTALLED_DAYS = 3; // days without a check-in before a check mark turns into an X
  const SPEED = 25; // pixels per second, only used when the message is too long to fit
  // The director's private check-in list. Once a day this sends your Torn name, ID, this script's
  // version and the time, so the director can see who has it installed. Never your API key.
  const CHECKIN_URL = 'https://script.google.com/macros/s/AKfycbwkcvcXL-8yCOAef9soT4NfkTd3XZOq4ASU7S6z2VOyxVQ2Y7Y68fGocYdQjWPApNy6/exec';
  // ---------------------------------------

  /* core:start */
  const VERSION = '0.2.7';
  const DAY = 24 * 3600;
  const UPDATE_HOUR = 18; // companies update once a day at 18:00 TCT, which is UTC
  const GRACE = 15 * 60; // the update takes a few minutes, so the new numbers count from 18:15

  // The latest 18:00 TCT at or before this time
  function lastUpdate(now) {
    const today = Math.floor(now / DAY) * DAY + UPDATE_HOUR * 3600;
    return now >= today ? today : today - DAY;
  }

  // How much of the addiction a logged rehab removed, in percent, or null when the log doesn't say
  function rehabPercent(entry) {
    for (const [key, value] of Object.entries(entry.data || {})) {
      const n = parseFloat(value);
      if (/addiction|percent|reduc/i.test(key) && Number.isFinite(n)) return n;
    }
    const match = JSON.stringify([entry.data, entry.params, entry.details]).match(/(\d+(?:\.\d+)?)\s*%/);
    return match ? parseFloat(match[1]) : null;
  }

  // Rehabs still needed for a full recovery, from the numbers behind the rehab page's slider
  function rehabsLeft(percentages) {
    if (!percentages || typeof percentages !== 'object') return null;
    return Math.max(0, ...Object.keys(percentages).map(Number).filter(Number.isFinite));
  }

  // f: { addiction, since, log, count, base, page, brain }
  //   log    rehab log entries, or null when the key can't read logs
  //   count  lifetime rehabs now, base = lifetime rehabs at the last company update
  //   page   { at, left, count } last seen on the rehab page, or null
  //   brain  whether Torn still shows the addiction icon
  function needsRehab(f) {
    if (!(f.addiction <= LIMIT)) return false;
    if (f.log) {
      const rehabs = f.log.filter((e) => e.timestamp >= f.since);
      if (!rehabs.length) return true;
      const percents = rehabs.map(rehabPercent);
      if (percents.some((p) => p >= 99.99)) return false;
      return percents.every((p) => p !== null) ? true : f.brain;
    }
    if (!(f.count > f.base)) return true;
    if (f.page && f.page.at >= f.since) return f.page.left - (f.count - f.page.count) > 0;
    return f.brain;
  }
  // Whether someone's script checked in recently enough to count as installed
  const isInstalled = (seenAt, now) => Boolean(seenAt) && now - seenAt < INSTALLED_DAYS * DAY;
  /* core:end */

  // Torn PDA fills in the key here. On desktop you enter one once and it stays in your browser.
  const PDA_KEY = '###PDA-APIKEY###';
  const inPda = typeof PDA_httpGet === 'function';
  const KEY_PAGE = 'https://www.torn.com/preferences.php#tab=api?step=addNewKey&title=Crimson%20Thread%20Operations&user=basic,personalstats,icons,log&company=employees';
  let apiKey = inPda ? PDA_KEY : localStorage.getItem('caa-key') || '';
  const REHAB_LOG = 6005;
  const BRAIN_ICONS = [57, 58, 59, 60, 61];
  const CHECK_EVERY = 5 * 60;
  const COMPANY_EVERY = 3600;
  const CHECKIN_EVERY = 20 * 3600;
  const CHECKIN_RETRY = 3600;
  const nowSec = () => Math.floor(Date.now() / 1000);
  const onRehabPage = () => /page=rehab/.test(location.search);
  const checkEvery = () => (onRehabPage() ? 60 : CHECK_EVERY);
  const onCompanyPage = location.pathname === '/companies.php';
  // The director opens this address once per device to enter the code. Nobody else is ever asked for it.
  const askingForCode = onCompanyPage && new URLSearchParams(location.search).has('director');

  const store = typeof PDA_storage !== 'undefined' && PDA_storage
    ? { get: (key) => PDA_storage.get(key, null), set: (key, v) => PDA_storage.set(key, v) }
    : {
        get: async (key) => JSON.parse(localStorage.getItem(`caa-${key}`) || 'null'),
        set: async (key, v) => localStorage.setItem(`caa-${key}`, JSON.stringify(v)),
      };

  let state = {
    company: null, // { update, at, addiction, rows, staff }, addiction null when you are not an employee
    checkedIn: 0,
    checkinTried: 0,
    reported: '', // last addiction list the director's copy sent
    reportTried: 0,
    seen: null, // { at, count } last lifetime rehab count
    bases: {}, // { companyUpdate: lifetime rehabs at that time }
    page: null, // { at, left, count } from the rehab page
    noLogUntil: 0,
    checked: 0,
    show: null, // { update, addiction } while the bar should be up
    problem: '',
    badKey: false,
  };
  let checking = null;
  let pageLeft = null; // newest rehab page reading, waiting for a rehab count

  let list = null; // { at, seen: { tornId: lastSeen } } from the director's sheet
  let code = ''; // the director's code, only on the director's own devices
  let codeProblem = '';
  let readingList = false;
  let sheetStatus = 'not checked yet'; // shown to the director on the status page
  let statusRun = false; // the status page checks everything once, without waiting

  async function getText(url) {
    if (inPda) return (await PDA_httpGet(url)).responseText;
    if (typeof GM_xmlhttpRequest !== 'function') return (await fetch(url)).text();
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 30000,
        onload: (response) => resolve(response.responseText),
        onerror: () => reject(new Error('could not connect')),
        ontimeout: () => reject(new Error('the connection timed out')),
      });
    });
  }

  async function sheet(params) {
    return JSON.parse(await getText(`${CHECKIN_URL}?${new URLSearchParams(params)}`));
  }

  // About once a day. The director has no addiction number, so only employees check in.
  async function checkIn(profile) {
    const now = nowSec();
    if (!CHECKIN_URL || state.company.addiction === null) return;
    if (now - state.checkedIn < CHECKIN_EVERY || now - state.checkinTried < CHECKIN_RETRY) return;
    state.checkinTried = now;
    try {
      const answer = await sheet({ id: profile.id, name: profile.name, version: VERSION });
      if (answer.ok) state.checkedIn = now;
    } catch (e) { /* try again in an hour */ }
  }

  // Director only: everyone's addiction, once per company update or when a number changes
  async function reportAddiction() {
    const { update, staff } = state.company;
    if (!CHECKIN_URL || !code || !staff) return;
    if (!staff.length) {
      sheetStatus = 'nothing sent, because Torn gave no employee numbers';
      return;
    }
    const report = JSON.stringify(staff);
    const now = nowSec();
    if (!statusRun && (state.reported === `${update} ${report}` || now - state.reportTried < 600)) return;
    state.reportTried = now;
    try {
      const answer = await sheet({ code, update, report });
      if (answer.ok) {
        state.reported = `${update} ${report}`;
        sheetStatus = `Addiction tab saved with ${staff.length} employees`;
      } else if (answer.seen) sheetStatus = 'Google is still running the old code. In Manage deployments, edit the deployment and choose "New version"';
      else sheetStatus = `Google refused it: ${answer.error}`;
    } catch (e) { // try again in ten minutes
      sheetStatus = `Google did not send a usable answer (${e.message || e})`;
    }
  }

  async function readList() {
    if (readingList || !code || (list && nowSec() - list.at < CHECK_EVERY)) return;
    readingList = true;
    try {
      const answer = await sheet({ code });
      if (answer.seen) {
        list = { at: nowSec(), seen: answer.seen };
        codeProblem = '';
        if (state.company && !state.company.staff) check(true);
      } else if (answer.error === 'wrong code') {
        code = '';
        store.set('code', '');
        codeProblem = 'That code did not match. ';
      } else throw new Error('unexpected answer');
    } catch (e) {
      list = { at: nowSec(), seen: list ? list.seen : null }; // wait before the next try
    }
    readingList = false;
    render();
  }

  async function api(path) {
    const url = `https://api.torn.com/v2/${path}${path.includes('?') ? '&' : '?'}key=${apiKey}`;
    let body;
    try {
      body = JSON.parse(await getText(url));
    } catch (e) {
      throw new Error('Torn sent an unexpected reply');
    }
    if (body.error) throw Object.assign(new Error(body.error.error || 'Torn API error'), { code: body.error.code });
    return body;
  }

  async function readCompany(id, update) {
    const known = state.company;
    if (known && !statusRun && (!code || known.staff) && known.update === update && nowSec() - known.at < COMPANY_EVERY) return;
    let rows;
    try {
      rows = (await api('company/employees')).employees || [];
    } catch (e) {
      if (e.code !== 7) throw e; // 7: not in a company
      rows = [];
    }
    const me = rows.find((row) => row.id === id);
    if (me && !me.effectiveness) throw new Error('your API key must be Limited Access or higher');
    state.company = { update, at: nowSec(), addiction: me ? me.effectiveness.addiction : null, rows: rows.length };
    // Only the director's copy keeps everyone's numbers, for the director's sheet
    if (code) state.company.staff = rows.filter((row) => row.id !== id && row.effectiveness).map((row) => [row.id, row.name, Number(row.effectiveness.addiction) || 0]);
  }

  async function readLog(since) {
    if (nowSec() < state.noLogUntil) return null;
    try {
      const body = await api(`user/log?log=${REHAB_LOG}&from=${since}&limit=100`);
      return Array.isArray(body.log) ? body.log : Object.values(body.log || {});
    } catch (e) {
      if (e.code === 16) state.noLogUntil = nowSec() + DAY; // this key can't read logs
      return null;
    }
  }

  async function runCheck() {
    const left = pageLeft;
    const user = await api('user?selections=basic,personalstats,icons&cat=drugs');
    const now = nowSec();
    const count = user.personalstats.drugs.rehabilitations.amount;

    // Remember the rehab count each company update started with
    const newest = lastUpdate(now);
    if (state.bases[newest] === undefined) {
      const recent = state.seen && state.seen.at > newest - DAY;
      state.bases[newest] = recent ? state.seen.count : count;
    }
    const update = lastUpdate(now - GRACE);
    if (state.bases[update] === undefined) state.bases[update] = count;
    state.bases = { [update]: state.bases[update], [newest]: state.bases[newest] };
    state.seen = { at: now, count };
    if (left) {
      state.page = { ...left, count };
      if (pageLeft === left) pageLeft = null;
    }

    await readCompany(user.profile.id, update);
    const addiction = state.company.addiction;
    const bad = addiction !== null && addiction <= LIMIT;
    const show = bad && needsRehab({
      addiction,
      since: update,
      log: await readLog(update),
      count,
      base: state.bases[update],
      page: state.page,
      brain: (user.icons || []).some((icon) => BRAIN_ICONS.includes(icon.id)),
    });
    state.show = show ? { update, addiction } : null;
    state.problem = '';
    state.badKey = false;
    await checkIn(user.profile);
    await reportAddiction();
  }

  // Other open Torn tabs may have checked since this one last did
  async function reload() {
    try {
      const saved = await store.get('state');
      if (saved) state = { ...state, ...saved };
    } catch (e) { /* keep what we have */ }
  }

  function check(force) {
    if (checking) return force ? checking.then(() => check(true)) : checking;
    if (!apiKey || (!force && nowSec() - state.checked < checkEvery())) return Promise.resolve();
    checking = (async () => {
      await reload();
      if (!force && nowSec() - state.checked < checkEvery()) return;
      state.checked = nowSec();
      try {
        await runCheck();
      } catch (e) {
        state.problem = e.message || String(e);
        state.badKey = e.code === 2; // Torn doesn't know this key
      }
      try {
        await store.set('state', state);
      } catch (e) {
        state.problem = 'could not save data on this device';
      }
    })().finally(() => {
      checking = null;
      render();
    });
    return checking;
  }

  // Torn's own color variables, so the bar follows its light and dark mode
  const CSS = `
    #caa-bar{box-sizing:border-box;margin:6px 0;overflow:hidden;border:1px solid var(--default-panel-divider-outer-side-color,#222);border-radius:5px;background:var(--default-bg-panel-color,#333);font-family:Arial,sans-serif;text-align:left}
    #caa-bar .caa-title{padding:0 8px;background:linear-gradient(#555,#333);color:#fff;font-size:12px;font-weight:700;line-height:22px}
    #caa-bar .caa-line{margin:0 8px;overflow:hidden;white-space:nowrap}
    #caa-bar .caa-roll{display:inline-block}
    #caa-bar .caa-text{display:inline-block;color:#d00;font-size:13px;font-weight:700;line-height:24px}
    body.dark-mode #caa-bar .caa-text{color:#ff4d4d}
    #caa-bar .caa-roll.caa-long{animation:caa-roll linear infinite}
    #caa-bar .caa-long .caa-text{padding-right:60px}
    #caa-bar .caa-note{padding:4px 8px;color:var(--default-color,#ddd);font-size:12px;line-height:16px}
    #caa-bar .caa-note a{color:var(--default-blue-color,#74c0fc)}
    #caa-bar .caa-note form{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 2px}
    #caa-bar .caa-note input{flex:0 1 180px;min-width:0;padding:4px 6px;border:1px solid #888;border-radius:4px;background:#fff;color:#222;font-size:12px}
    #caa-bar .caa-note button{padding:4px 10px;border:1px solid #888;border-radius:4px;background:#555;color:#fff;font-size:12px;cursor:pointer}
    #caa-bar .caa-note table{width:100%;margin:6px 0 2px;border-collapse:collapse}
    #caa-bar .caa-note th,#caa-bar .caa-note td{padding:3px 6px;border:1px solid #777;color:inherit;font-size:11px;line-height:14px;text-align:left;vertical-align:top}
    #caa-bar .caa-note th{width:120px;font-weight:700}
    .caa-mark{position:absolute!important;z-index:5;width:14px!important;height:16px;margin:0!important;padding:0!important;float:none!important;border:0!important;background:none!important;color:#e33;font:700 14px/16px Arial,sans-serif;text-align:center;cursor:default}
    .caa-mark.caa-ok{color:#37a000}
    body.dark-mode .caa-mark{color:#ff5c5c}
    body.dark-mode .caa-mark.caa-ok{color:#7fd13b}
    @keyframes caa-roll{to{transform:translateX(-50%)}}`;

  function addStyle() {
    if (document.getElementById('caa-style')) return;
    const style = document.createElement('style');
    style.id = 'caa-style';
    style.textContent = CSS;
    document.head.append(style);
  }

  // Rolls the message only when it is wider than the box. A second copy makes the loop seamless.
  function fit(bar) {
    const line = bar.querySelector('.caa-line');
    if (!line || !line.clientWidth) return;
    const roll = line.firstChild;
    const text = roll.firstChild;
    const isLong = roll.classList.contains('caa-long');
    const width = text.getBoundingClientRect().width - (isLong ? 60 : 0);
    const long = width > line.clientWidth + 0.5;
    if (long === isLong) return;
    roll.classList.toggle('caa-long', long);
    if (long) {
      const copy = text.cloneNode(true);
      copy.setAttribute('aria-hidden', 'true');
      roll.append(copy);
      roll.style.animationDuration = `${(width + 60) / SPEED}s`;
    } else {
      roll.lastChild.remove();
      roll.style.animationDuration = '';
    }
  }

  // Torn's API rules ask for this table wherever a script asks for a key
  const TERMS = [
    ['Data storage', 'Addiction data: only in this browser. Check-in: persistent, until the director deletes it. The director\'s own copy also saves the company\'s addiction numbers to the director\'s private sheet'],
    ['Data sharing', 'Your company director: your name, ID, script version and last check-in time'],
    ['Purpose of use', 'Other: rehab reminder, and showing the director who has the script installed'],
    ['Key storage & sharing', 'Stored in this browser / Used only for automation. Never shared'],
    ['Key access level', 'Custom: user (basic, personalstats, icons, log), company (employees)'],
  ];

  function termsTable() {
    const table = document.createElement('table');
    for (const [name, value] of TERMS) {
      const row = table.insertRow();
      const head = document.createElement('th');
      head.textContent = name;
      row.append(head);
      row.insertCell().textContent = value;
    }
    return table;
  }

  // Desktop only: asks for an API key once. "Not now" hides it everywhere but the company page.
  function keyBox() {
    const box = document.createElement('div');
    box.className = 'caa-note';
    const link = document.createElement('a');
    link.href = KEY_PAGE;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Create a key on Torn';
    const form = document.createElement('form');
    const input = document.createElement('input');
    input.placeholder = 'Paste your API key';
    input.setAttribute('aria-label', 'Torn API key');
    input.autocomplete = 'off';
    const save = document.createElement('button');
    save.textContent = 'Save';
    const later = document.createElement('button');
    later.type = 'button';
    later.textContent = 'Not now';
    const hint = document.createElement('div');
    form.append(input, save, later);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const key = input.value.trim();
      if (!/^[A-Za-z0-9]{16}$/.test(key)) {
        hint.textContent = 'A Torn API key is 16 letters and numbers.';
        return;
      }
      localStorage.setItem('caa-key', key);
      apiKey = key;
      state.badKey = false;
      state.noLogUntil = 0;
      store.set('state', state).then(() => check(true));
      render();
    });
    later.addEventListener('click', () => {
      localStorage.setItem('caa-later', '1');
      render();
    });
    box.append(
      state.badKey ? 'Torn did not accept your API key. ' : 'Crimson Thread Operations needs your Torn API key. ',
      link,
      ', then paste it here. It is saved in this browser and only sent to Torn. Your company director can see that you have this script installed.',
      form,
      hint,
      termsTable(),
    );
    return box;
  }

  // One line that shows whether Torn's data is coming through, for fixing problems
  function dataStatus() {
    if (state.problem) return `Torn data: ${state.problem}.`;
    if (!state.company) return 'Torn data: not checked yet.';
    return `Torn data: ${state.company.rows === undefined ? '?' : state.company.rows} employees read.`;
  }

  // Director only, at companies.php?director: asks once for the code from the Google Sheet
  function codeBox() {
    const box = document.createElement('div');
    box.className = 'caa-note';
    const form = document.createElement('form');
    const input = document.createElement('input');
    input.placeholder = 'Paste your director code';
    input.setAttribute('aria-label', 'Director code');
    input.autocomplete = 'off';
    const save = document.createElement('button');
    save.textContent = 'Save';
    form.append(input, save);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!input.value.trim()) return;
      code = input.value.trim();
      codeProblem = '';
      list = null;
      store.set('code', code);
      readList();
      render();
    });
    box.append(`${codeProblem}To see who has the script installed, paste the code from the "Director code" tab of your Google Sheet. Only you see this box.`, form);
    const status = document.createElement('div');
    status.className = 'caa-status';
    box.append(status);
    return box;
  }

  // Marks sit on top of the row, so Torn's own layout never moves
  function drawMarks() {
    const rows = list && list.seen ? document.querySelectorAll('.employee-list > li[data-user]') : [];
    for (const row of rows) {
      const cell = row.querySelector('.employee');
      const value = row.querySelector('.effectiveness-value');
      if (!cell || !value) continue;
      const seenAt = list.seen[row.dataset.user];
      const ok = isInstalled(seenAt, nowSec());
      let mark = row.querySelector('.caa-mark');
      if (!mark) {
        if (getComputedStyle(row).position === 'static') row.style.position = 'relative';
        mark = document.createElement('span');
        mark.className = 'caa-mark';
        row.append(mark);
      }
      mark.textContent = ok ? '\u2713' : '\u2717';
      mark.classList.toggle('caa-ok', ok);
      mark.title = seenAt ? `Script last seen ${new Date(seenAt * 1000).toLocaleString()}` : 'Script never seen';
      const box = row.getBoundingClientRect();
      const number = document.createRange();
      number.selectNodeContents(value);
      const right = number.getBoundingClientRect().right;
      const line = value.getBoundingClientRect();
      // Phone: between the bolts and the number. Desktop: just after the name banner.
      let left = right - 47;
      if (box.width >= 500) {
        const ends = [...cell.querySelectorAll('img, [class*="honor"], a')].map((el) => el.getBoundingClientRect()).filter((b) => b.width).map((b) => b.right);
        left = Math.min(ends.length ? Math.max(...ends) + 1 : Infinity, cell.getBoundingClientRect().right - 14);
      }
      mark.style.left = `${left - box.left - row.clientLeft}px`;
      mark.style.top = `${line.top + line.height / 2 - box.top - row.clientTop - 8}px`;
    }
  }

  function render() {
    // A saved verdict only counts until the next company update
    const current = state.show && state.show.update === lastUpdate(nowSec() - GRACE) ? state.show.addiction : null;
    const addiction = PREVIEW || current;
    // Problems are only mentioned on the company page
    const askKey = !inPda && addiction === null && (!apiKey || state.badKey)
      && (onCompanyPage || !localStorage.getItem('caa-later'));
    if (CHECKIN_URL && onCompanyPage && code) {
      addStyle();
      readList();
      drawMarks();
    }
    const askCode = CHECKIN_URL && askingForCode && !code && addiction === null && !askKey;
    const status = CHECKIN_URL && askingForCode && code ? `Version ${VERSION}. ${dataStatus()} Google Sheet: ${sheetStatus}.` : '';
    const note = status || (addiction === null && state.problem && onCompanyPage ? `Addiction check failed: ${state.problem}.` : '');
    const text = addiction !== null ? message(addiction) : askKey ? `Set up API key ${state.badKey}` : askCode ? `Set up code ${codeProblem}` : note;
    let bar = document.getElementById('caa-bar');
    if (!text) {
      if (bar) bar.remove();
      return;
    }
    const home = document.querySelector('.content-wrapper') || document.getElementById('mainContainer') || document.body;
    if (!home) return;
    addStyle();
    if (bar && bar.dataset.text === text) {
      const hint = bar.querySelector('.caa-status');
      if (hint) hint.textContent = dataStatus();
      fit(bar);
      return;
    }
    if (bar) bar.remove();
    bar = document.createElement('div');
    bar.id = 'caa-bar';
    bar.dataset.text = text;
    const title = document.createElement('div');
    title.className = 'caa-title';
    title.textContent = status ? 'CRIMSON THREAD OPERATIONS STATUS' : askKey || askCode ? 'CRIMSON THREAD OPERATIONS SETUP' : TITLE;
    const line = askKey ? keyBox() : askCode ? codeBox() : document.createElement('div');
    if (!askKey && !askCode) line.className = note ? 'caa-note' : 'caa-line';
    if (askKey || askCode) { /* the box is ready */ } else if (note) line.textContent = note;
    else {
      const roll = document.createElement('span');
      roll.className = 'caa-roll';
      const words = document.createElement('span');
      words.className = 'caa-text';
      words.textContent = text;
      roll.append(words);
      line.append(roll);
    }
    bar.append(title, line);
    home.prepend(bar);
    const hint = bar.querySelector('.caa-status');
    if (hint) hint.textContent = dataStatus();
    fit(bar);
  }

  function notePage(percentages) {
    const left = rehabsLeft(percentages);
    if (left !== null) pageLeft = { at: nowSec(), left };
  }

  // Torn's rehab page asks the server how much addiction is left. Listen to those answers, never send any.
  function watchRehab() {
    // Firefox keeps scripts away from the page's own functions. There the one minute check has to do.
    if (navigator.userAgent.includes('Firefox')) return;
    const page = (typeof unsafeWindow !== 'undefined' && unsafeWindow) || window;
    const proto = page.XMLHttpRequest.prototype;
    const { open, send } = proto;
    proto.open = function (method, url, ...rest) {
      this.__caaUrl = String(url);
      return open.call(this, method, url, ...rest);
    };
    proto.send = function (body) {
      const call = `${this.__caaUrl} ${typeof body === 'string' ? body : ''}`;
      if (/travelagency/.test(call) && /step=(tryRehab|checkAddiction)/.test(call)) {
        this.addEventListener('load', () => {
          if (/step=checkAddiction/.test(call)) {
            try {
              notePage(JSON.parse(this.responseText).percentages);
            } catch (e) { /* not the answer we know */ }
          }
          // Torn's API can be about half a minute behind
          setTimeout(() => check(true), 3000);
          setTimeout(() => check(true), 40000);
        });
      }
      return send.call(this, body);
    };
  }

  function readRehabPage() {
    const slider = document.querySelector('#rehub-progress [data-percentages]');
    if (!slider) return false;
    try {
      notePage(JSON.parse(slider.dataset.percentages));
    } catch (e) { /* not the slider we know */ }
    return true;
  }

  async function start() {
    await reload();
    try {
      code = (await store.get('code')) || '';
    } catch (e) { /* the box will ask for it */ }
    render();
    let pageRead = onRehabPage() && readRehabPage();
    statusRun = askingForCode && Boolean(code);
    check(pageRead || statusRun).then(() => {
      statusRun = false;
    });
    setInterval(() => {
      render(); // Torn redraws parts of its pages, which can remove the bar
      if (!pageRead && onRehabPage() && readRehabPage()) {
        pageRead = true;
        check(true);
      }
      if (!document.hidden) check(false);
    }, 3000);
  }

  watchRehab();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
