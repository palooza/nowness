import { TEMPLATES, getTemplate, applyTemplate, say, thumb } from './templates.js';
import { Listening, liveWordsSupported } from './session.js';
import { takePhoto } from './camera.js';
import * as db from './db.js';
import { VERSION } from './version.js';
import { readPhoto, MODEL } from './claude.js';
import { asTemplate, unpackVibe, communityList, fetchCommunityVibe, freeURLs } from './vibes.js';
import { openMaker, closeMaker } from './maker.js';
import { initBackup, refreshBackupLine } from './backup/ui.js';

const $ = id => document.getElementById(id);
const body = document.body;

// ---------- settings (this browser only) ----------
const LANGS = [
  ['en-US', 'English'], ['zh-CN', '中文 普通话 (简体)'], ['zh-TW', '中文 國語 (繁體)'], ['zh-HK', '粵語'],
  ['en-GB', 'English (UK)'], ['ja-JP', '日本語'], ['ko-KR', '한국어'], ['es-ES', 'Español'], ['fr-FR', 'Français'],
];
const chipName = code => ({ en: 'English', zh: '中文', ja: '日本語', ko: '한국어', es: 'Español', fr: 'Français' }[code.split('-')[0]] || code);

const SKEY = 'nowness.settings';
const settings = Object.assign({ live: true, clock: false, lang: '', langs: null, key: '', template: 'sky' }, safeJSON(localStorage.getItem(SKEY)));
if (!Array.isArray(settings.langs)) settings.langs = [...new Set([settings.lang || 'en-US', 'en-US', 'zh-CN'])];
if (!settings.langs.includes(settings.lang)) settings.lang = settings.langs[0];
function safeJSON(s) { try { return JSON.parse(s) || {}; } catch { return {}; } }
function saveSettings() { try { localStorage.setItem(SKEY, JSON.stringify(settings)); } catch {} }
saveSettings();

// ---------- small helpers ----------
const fmtDay = d => d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const fmtTime = d => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const mmss = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// No space between two pieces of Chinese (or Japanese); a space otherwise.
const CJK = /[\u2e80-\u9fff\u3000-\u303f\uff00-\uffef]/;
const gap = (a, b) => (a && b && CJK.test(a.slice(-1)) && CJK.test(b[0])) ? '' : ' ';
const langAttr = w => (w.lang?.startsWith('zh') || CJK.test(w.text)) ? ` lang="${w.lang?.startsWith('zh-TW') || w.lang?.startsWith('zh-HK') ? 'zh-Hant' : 'zh-Hans'}"` : '';
const joinWords = list => list.reduce((s, w, i) => s + (i ? gap(s, w.text) : '') + w.text, '');

// Lay out phrases and photos in time order; a new paragraph where the speaker paused, a photo or a new recording began.
function paragraphs(items) {
  const ps = [];
  let last;
  for (const w of items) {
    if (!last || w.kind === 'p' || last.kind === 'p' || w.rec !== last.rec || w.t - last.t > 9000) ps.push([]);
    ps[ps.length - 1].push(w);
    last = w;
  }
  return ps;
}
// Phrases and photos of one card, ordered by recording, then time. A photo comes before words of the same instant.
function timeline(c, phrases) {
  const order = Object.fromEntries(c.recordings.map((r, i) => [r.id, i]));
  const items = phrases.map((w, i) => ({ kind: 'w', i, ...w }));
  for (const p of c.photos || []) if (p.rec && p.rec in order) items.push({ kind: 'p', ...p });
  return items.sort((a, b) => (order[a.rec] ?? 1e9) - (order[b.rec] ?? 1e9) || a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'p' ? -1 : 1));
}
const shot = (id, cls = 'shot') => `<button class="${cls}" data-photo-id="${esc(id)}" contenteditable="false" aria-label="Photo"><img data-photo="${esc(id)}" alt=""></button>`;
// Words read from a photo sit under it as a quiet caption: their own layer, not part of what was spoken.
const seen = p => p.seen?.text ? `<p class="seen" contenteditable="false" lang="${CJK.test(p.seen.text) ? 'zh-Hans' : 'en'}">${esc(p.seen.text).replace(/\n/g, '<br>')}</p>` : '';
const flowHTML = (items, span) => paragraphs(items).map(p => p[0].kind === 'p'
  ? shot(p[0].id) + seen(p[0])
  : '<p>' + p.map((w, k) => (k ? gap(p[k - 1].text, w.text) : '') + span(w)).join('') + '</p>').join('');

const photoURLs = new Map();
async function photoURL(id) {
  if (!photoURLs.has(id)) { const b = await db.getPhoto(id); photoURLs.set(id, b ? URL.createObjectURL(b) : ''); }
  return photoURLs.get(id);
}
async function fillPhotos(root) {
  for (const img of root.querySelectorAll('img[data-photo]:not([src])')) {
    const url = await photoURL(img.dataset.photo);
    if (url) img.src = url; else img.parentElement.classList.add('gone');   // restored without its photos: the file is in another backup
  }
}
async function imageSize(blob) {
  try { const b = await createImageBitmap(blob); const s = { width: b.width, height: b.height }; b.close?.(); return s; } catch { return {}; }
}

// The template in use: its colours, drawings and wording.
// Vibes made on this phone sit beside ours; they are read from storage as the app starts.
let customs = [];
const findTpl = id => customs.find(t => t.id === id) || getTemplate(id);
let T = getTemplate(settings.template);
async function loadVibes() {
  try { customs = (await db.allVibes()).map(asTemplate); } catch { customs = []; }
  if (settings.template !== T.id) { const t = findTpl(settings.template); if (t.id === settings.template) { T = t; tick(); render(); } }
  else if (T.custom) { T = findTpl(T.id); tick(); render(); }
}

// ---------- the card ----------
// There is always exactly one card in view. Blank, it is only the light. Speaking, photos and writing fill it.
// It stays the same card until it is saved (or another is opened from earlier).
let card = db.newCard();
let listening = null;      // the talk under way, if any
let stopping = false;   // while a stretch is being put away, the buttons wait: the card may look blank until it is kept
let sessionPhotos = [];    // photos taken during this talk: [{id, takenAt, t, ...}]
let writing = false, marginOpen = false, editing = false;

const isEmpty = c => !c.recordings.length && !(c.photos || []).length && !(c.text || '').trim() && !(c.margin || '').trim();
const phrasesOf = c => c.transcript.edited || c.transcript.live;
// A card is kept only once something is in it; an emptied card is removed.
// `content: false` is for a save that only changes the annotation: it does not restart the card's quiet time.
async function keep(c = card, opts) {
  if (isEmpty(c) && !db.isSealed(c)) return db.deleteCard(c.id);
  await db.saveCard(c, opts);
}

// ---------- the cover ----------
// A new card always starts on the cover: the app opens there, and save and close both lead back to it.
// A card left open in the last half hour is one touch away from the cover, never reopened by itself.
const RECENT = 30 * 60e3;
let recent = null;
const stillRecent = () => recent && !db.isSealed(recent) && Date.now() - recent.updatedAt < RECENT && recent.id !== card.id;
async function findRecent() {
  let found = null;
  try {
    const cs = await db.allCards();
    found = cs.filter(c => !isEmpty({ photos: [], ...c }) && !c.sealedAt && c.id !== card.id).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
  } catch {}
  recent = found;
  renderResume();
}
function renderResume() {
  const show = isEmpty(card) && !card.parent && !writing && !listening && !stopping && !!stillRecent();
  $('resume').hidden = !show;
  if (!show) return;
  const m = Math.round((Date.now() - recent.updatedAt) / 60e3);
  $('resumeBtn').textContent = 'back to the card from ' + (m < 1 ? 'a moment ago' : m === 1 ? 'a minute ago' : `${m} minutes ago`);
}

// ---------- the cards a card continues ----------
// Above a card that continues another, the earlier ones are shown, oldest first, dimmed, to scroll back through.
// Touching one opens it. A parent that is not on this phone (deleted, or not restored) is shown as absent.
const BEFORE_MAX = 40;
async function renderBefore(c) {
  const el = $('before');
  if (!c.parent) { el.hidden = true; el.innerHTML = ''; return; }
  const chain = [], seen = new Set([c.id]);
  for (let id = c.parent; id && !seen.has(id) && chain.length < BEFORE_MAX; ) {
    seen.add(id);
    const p = await db.getCard(id);
    chain.push(p || { id, missing: true });
    id = p?.parent;
  }
  if (card !== c) return;   // another card was opened meanwhile
  const more = chain.length === BEFORE_MAX && chain[chain.length - 1].parent;
  el.innerHTML = (more ? '<p class="small">and more before these</p>' : '') + chain.reverse().map(p => {
    if (p.missing) return '<p class="prior gone small">an earlier moment, not on this phone</p>';
    const d = new Date(p.createdAt);
    const words = [joinWords(phrasesOf(p)), p.text].filter(s => s && s.trim()).join('\n\n');
    const pics = (p.photos || []).map(x => `<span class="pshot"><img data-photo="${esc(x.id)}" alt=""></span>`).join('');
    return `<div class="prior" role="button" tabindex="0" data-open="${esc(p.id)}"><span class="small">${esc(fmtDay(d))} · ${esc(fmtTime(d))}</span>`
      + (pics ? `<span class="pshots">${pics}</span>` : '')
      + (words ? `<span class="pwords">${esc(words).replace(/\n/g, '<br>')}</span>` : '') + '</div>';
  }).join('') + '<p class="small continuing">new card</p>';
  el.hidden = false;
  fillPhotos(el);
  alignBefore();
}
// Bring the card itself into view, with the end of the card before it just above.
function alignBefore() {
  const el = $('before'), flow = $('flow');
  if (el.hidden || !el.childElementCount) return;
  requestAnimationFrame(() => {
    if (listening) return;
    flow.scrollTop = Math.max(0, el.offsetTop - flow.offsetTop + el.offsetHeight - flow.clientHeight * .45);
  });
}
$('before').onclick = async e => {
  const id = e.target.closest('[data-open]')?.dataset.open;
  if (!id || listening || stopping) return;
  const c = await db.getCard(id);
  if (c) setCard(c);
};
$('before').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.click(); } };

// ---------- sealing ----------
// Nobody seals a card by hand. Left untouched for 24 hours it seals by itself: its recordings, photos and words
// then never change, and only its annotation stays open. It never seals mid-thought.
async function sealIfDue() {
  if (listening || stopping || editing || isEmpty(card)) return;
  if (document.activeElement === $('typed')) return;
  if (await db.seal(card)) { writing = false; render(); }
}

function showNote(text, ms) {
  const el = $('note');
  el.textContent = text;
  el.hidden = !text;
  clearTimeout(showNote.t);
  if (text && ms) showNote.t = setTimeout(() => showNote(''), ms);
}

let scrollTopNext = false;
function setCard(c) {
  flushSave();
  stopAudio();
  showNote('');
  $('noSound').hidden = true;
  scrollTopNext = true;
  c.photos ||= [];
  card = c;
  writing = marginOpen = editing = false;
  recIdx = 0;
  render();
  if (c.recordings.length) loadRec(0);
  $('flow').scrollTop = 0;
  renderBefore(c);
  sealIfDue();
  if (isEmpty(c)) findRecent();
}

function render() {
  const c = card;
  const on = !!listening || stopping;   // still the talk until it has been put away
  const fresh = isEmpty(c) && !writing && !on;   // nothing in it yet
  const blank = fresh && !c.parent;              // a card that continues another shows that one above it, so it is never bare
  const shut = db.isSealed(c);   // sealed: only delete, close and the annotation remain
  body.classList.toggle('blank', blank);
  body.classList.toggle('listening', on);
  body.classList.toggle('sealed', shut && !blank);
  body.classList.toggle('opencard', !shut && !blank);

  const d = new Date(c.createdAt);
  $('title').textContent = say(T.title, d);
  const old = c.settledAt || Date.now() - c.createdAt > 3600e3;
  $('cardTime').textContent = !blank && old ? `${fmtDay(d)} · ${fmtTime(d)}` : '';

  $('flow').hidden = blank;
  $('player').hidden = !c.recordings.length || on;
  $('typed').hidden = !(writing || c.text);
  $('typed').readOnly = shut;
  if ($('typed').value !== (c.text || '')) $('typed').value = c.text || '';
  fitTyped();
  $('marginWrap').hidden = !(marginOpen || c.margin);
  if ($('margin').value !== (c.margin || '')) $('margin').value = c.margin || '';
  const loose = c.photos.filter(p => !p.rec);
  $('loose').hidden = !loose.length;
  $('loose').innerHTML = loose.map(p => shot(p.id, '')).join('');
  fillPhotos($('loose'));
  renderWords();
  if (!on) { $('live').innerHTML = ''; $('live').dataset.html = ''; }

  $('tools').hidden = on;
  $('editBtn').hidden = shut || (!c.text && !c.recordings.length && !editing);
  $('editBtn').textContent = editing ? 'done' : 'edit';
  $('marginLink').hidden = !$('marginWrap').hidden;
  const unread = c.photos.filter(p => !p.seen).length;
  $('readBtn').hidden = !unread || reading || shut;
  $('readBtn').textContent = unread > 1 ? `read the words in ${unread} photos` : 'read the words in the photo';

  // The three controls around the light.
  $('leftBtn').textContent = on ? T.w.rest : fresh ? T.w.photo : T.w.keepGoing;
  $('rightBtn').textContent = on || !fresh ? T.w.photo : T.w.write;
  for (const id of ['leftBtn', 'rightBtn', 'sun', 'hint']) $(id).hidden = shut;
  $('langChip').hidden = shut;   // nothing more is spoken into a sealed card
  $('settleBtn').textContent = shut ? 'close' : T.w.settle;
  $('forgetBtn').textContent = T.w.letGo;
  $('earlierBtn').textContent = T.w.earlier;
  $('ending').hidden = on || fresh;
  $('continueBtn').hidden = !shut;
  $('sun').setAttribute('aria-label', on ? 'Rest' : 'Speak');
  renderHint();
  renderResume();
  $('foot').hidden = on;
}

function renderHint() {
  const on = !!listening;
  $('hint').textContent = on
    ? T.w.listening + (settings.clock ? ' · ' + mmss(listening.now()) : '')
    : stopping ? T.w.resting
    : isEmpty(card) && !writing ? say(T.call) : T.w.resting;
}

function renderWords() {
  const c = card;
  const el = $('words');
  el.contentEditable = editing ? 'true' : 'false';
  const list = phrasesOf(c);
  const items = timeline(c, list);
  let html = flowHTML(items, w => `<span class="ph" data-i="${w.i}"${langAttr(w)}>${esc(w.text)}</span>`);
  if (!list.length && c.recordings.length && !listening) {
    html += editing ? '<p></p>' : `<p class="empty">no words were caught as you spoke. your voice is kept${db.isSealed(c) ? '.' : ': play it, or edit to write them.'}</p>`;
  }
  el.innerHTML = html;
  el.hidden = !html;
  fillPhotos(el);
}

// ---------- sky, title and language ----------
function tick() {
  applyTemplate(T, new Date());
  if (isEmpty(card) && !listening) { card.createdAt = Date.now(); $('title').textContent = say(T.title); }
  renderHint();
  renderResume();
  sealIfDue();
}
setInterval(tick, 30000);
setInterval(() => { if (listening && settings.clock) renderHint(); }, 1000);

function renderLang() {
  const chip = $('langChip');
  chip.hidden = db.isSealed(card);   // always there on an open card, so switching language is never hidden away
  chip.textContent = chipName(settings.lang);
  chip.setAttribute('aria-label', settings.langs.length > 1
    ? `Speaking ${chipName(settings.lang)}. Tap to switch.`
    : `Speaking ${chipName(settings.lang)}. Tap to pick more languages in settings.`);
}
$('langChip').onclick = () => {
  if (settings.langs.length < 2) return $('settingsBtn').click();   // only one picked: choose more in settings
  const i = settings.langs.indexOf(settings.lang);
  settings.lang = settings.langs[(i + 1) % settings.langs.length];
  saveSettings();
  renderLang();
  listening?.setLang(settings.lang);
};

// ---------- speaking ----------
// Touch the light to speak; touch it again to rest. Each stretch joins the bottom of the card.
let stickToEnd = true, touching = false;
{
  const el = $('flow');
  const near = () => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  el.addEventListener('touchstart', () => { touching = true; }, { passive: true });
  el.addEventListener('touchend', () => { touching = false; stickToEnd = near(); }, { passive: true });
  el.addEventListener('wheel', () => { setTimeout(() => { stickToEnd = near(); }, 200); }, { passive: true });
  el.addEventListener('scroll', () => { if (touching) stickToEnd = near(); }, { passive: true });
}
const toEnd = (smooth = true) => requestAnimationFrame(() => $('flow').scrollTo({ top: $('flow').scrollHeight, behavior: smooth ? 'smooth' : 'auto' }));

let starting = false;   // the microphone is being reached: a second touch in that moment must not start a second talk
async function begin() {
  if (listening || starting || db.isSealed(card)) return;
  starting = true;
  try { return await beginTalk(); } finally { starting = false; }
}
async function beginTalk() {
  if (editing) await doneFixing();
  stopAudio();
  showNote('');
  sessionPhotos = [];
  const l = new Listening({
    lang: settings.lang || navigator.language || 'en-US',
    liveWords: settings.live,
    onWords: () => renderLive(),
    onLevel: v => document.documentElement.style.setProperty('--level', v.toFixed(3)),
    onNote: t => showNote(t, 6000),
  });
  try {
    await l.start();
  } catch (e) {
    showNote(e?.name === 'NotAllowedError'
      ? 'The microphone needs your yes. Allow it for this site, then touch the light again.'
      : 'Could not reach the microphone on this device.', 8000);
    return false;
  }
  listening = l;
  stickToEnd = true;
  render();
  if (settings.live && !liveWordsSupported) showNote('this browser cannot show words as you speak. your voice is being kept.', 6000);
  toEnd(false);
  return true;
}

function renderLive() {
  if (!listening) return;
  const el = $('live');
  const words = settings.live ? listening.words.map(w => ({ kind: 'w', rec: 'now', ...w })) : [];
  const items = [...words, ...sessionPhotos.map(p => ({ kind: 'p', rec: 'now', id: p.id, t: p.t }))]
    .sort((a, b) => a.t - b.t || (a.kind === b.kind ? 0 : a.kind === 'p' ? -1 : 1));
  const html = flowHTML(items, w => `<span class="${w.final ? '' : 'interim'}"${langAttr(w)}>${esc(w.text)}</span>`);
  if (html === el.dataset.html) return;
  el.dataset.html = html;
  el.innerHTML = html;
  for (const img of el.querySelectorAll('img[data-photo]')) {
    img.src = photoURLs.get(img.dataset.photo) || '';
    img.onload = () => { if (stickToEnd) toEnd(); };
  }
  if (stickToEnd) toEnd();
}

async function finish() {
  if (!listening || stopping) return;
  const l = listening;
  stopping = true;
  try {
    listening = null;
    const out = await l.stop();
    await shotsPending;
    document.documentElement.style.setProperty('--level', 0);
    const shots = sessionPhotos;
    sessionPhotos = [];
    if (out && (out.duration >= 400 || shots.length)) {
      const recId = db.uid();
      await db.putAudio(recId, out.blob);
      card.recordings.push({ id: recId, mime: out.mime, startedAt: out.startedAt, duration: out.duration, marks: out.marks, lang: l.lang });
      card.photos.push(...shots.map(p => ({ ...p, rec: recId })));
      const heard = out.words.map(w => ({ rec: recId, t: w.t, text: w.text, lang: w.lang, source: 'browser-speech' }));
      card.transcript.live.push(...heard);
      if (card.transcript.edited) card.transcript.edited.push(...heard);
      await keep();
    }
  } finally {
    stopping = false;
  }
  render();
  if (card.recordings.length) loadRec(card.recordings.length - 1);
  toEnd(false);
}

$('sun').onclick = () => stopping ? null : listening ? finish() : begin();

// ---------- photos ----------
async function storePhoto(blob, extra) {
  const id = db.uid();
  await db.putPhoto(id, blob);
  photoURLs.set(id, URL.createObjectURL(blob));
  return { id, mime: blob.type || 'image/jpeg', takenAt: blob.takenAt || Date.now(), rec: null, t: null, ...(await imageSize(blob)), ...extra };
}

// Photos being written to storage while a talk runs. Resting waits for them, so a photo taken
// just before "rest" lands on the card instead of being dropped with the stretch.
let shotsPending = Promise.resolve();
function keepShots(blobs, extra) {
  const into = sessionPhotos;
  const job = shotsPending.then(async () => { for (const b of blobs) into.push(await storePhoto(b, extra)); });
  shotsPending = job.catch(() => {});
  return job;
}

async function photo() {
  if (db.isSealed(card)) return;
  if (listening) {
    // Mid-talk: the recording keeps going, and what is said next lands below the photo.
    const t = Math.round(listening.now());
    listening.cut(t);
    const blobs = [await takePhoto({ listening: true })].flat().filter(Boolean);
    if (!blobs.length) return;
    if (!listening) return loosePhotos(blobs);
    await keepShots(blobs, { t });
    stickToEnd = true;
    renderLive();
    return;
  }
  // Not talking: the photo goes on the card and nothing else starts. Speaking begins only when the light is touched.
  const blobs = [await takePhoto()].flat().filter(Boolean);
  if (blobs.length) await loosePhotos(blobs);
}

async function loosePhotos(blobs) {
  for (const b of blobs) card.photos.push(await storePhoto(b));
  await keep();
  render();
}

let shown = null;
async function showPhoto(id) {
  shown = card.photos.find(p => p.id === id);
  if (!shown) return;
  const url = await photoURL(id);
  if (!url) return;   // the photo itself is not on this phone
  $('lbImg').src = url;
  $('lbSeen').textContent = shown.seen ? (shown.seen.text || 'no words were found in this photo') : '';
  $('lbSeen').hidden = !shown.seen;
  $('lbRead').textContent = shown.seen ? 'read again' : 'read the words';
  $('lbHear').hidden = !shown.rec || !!listening;
  $('lbRead').hidden = $('lbForget').hidden = db.isSealed(card);
  $('lightbox').showModal();
}
$('lbHear').onclick = () => { $('lightbox').close(); if (shown?.rec) playFrom(shown.rec, Math.max(0, shown.t - 1500)); };
$('lbForget').onclick = async () => {
  if (!shown || db.isSealed(card)) return;
  card.photos = card.photos.filter(p => p.id !== shown.id);
  await db.deletePhoto(shown.id);
  await keep();
  $('lightbox').close();
  render();
};
// Reading the words in photos, only when asked.
let reading = false;
async function readPhotos(list) {
  if (!settings.key) {
    showNote('add your Claude API key in settings to read photos.', 6000);
    $('settingsBtn').click();
    return;
  }
  if (reading || !list.length || db.isSealed(card)) return;
  reading = true;
  const c = card;
  let found = 0, done = 0;
  try {
    for (const p of list) {
      showNote(list.length > 1 ? `reading photo ${done + 1} of ${list.length}…` : 'reading the photo…');
      const text = await readPhoto(await db.getPhoto(p.id), settings.key);
      p.seen = { text, model: MODEL, at: Date.now() };
      if (text) found++;
      done++;
      await keep(c);
      if (c === card) render();
    }
    showNote(found ? '' : 'no words were found.', 4000);
  } catch (e) {
    showNote('reading did not work: ' + (e?.message || e), 9000);
  } finally {
    reading = false;
    if (c === card) render();
  }
}
$('readBtn').onclick = () => readPhotos(card.photos.filter(p => !p.seen));
$('lbRead').onclick = () => { const p = shown; $('lightbox').close(); if (p) readPhotos([p]); };

$('loose').onclick = e => { const b = e.target.closest('[data-photo-id]'); if (b) showPhoto(b.dataset.photoId); };

// ---------- the controls around the light ----------
const isBlank = () => isEmpty(card) && !writing && !listening;
$('leftBtn').onclick = () => stopping ? null : listening ? finish() : isBlank() ? photo() : begin();
$('rightBtn').onclick = () => stopping ? null : isBlank() ? write() : photo();
$('settleBtn').onclick = settle;
// Continue: a new card that points back to this one. It holds only what is new; the earlier card stays as it was.
$('continueBtn').onclick = () => {
  const from = card;
  if (!db.isSealed(from)) return;
  const c = db.newCard();
  c.parent = from.id;
  setCard(c);
};
$('resumeBtn').onclick = async () => {
  const c = recent && await db.getCard(recent.id);
  if (c && !listening) setCard(c);
};

function write() {
  writing = true;
  render();
  $('typed').focus();
}
$('marginLink').onclick = () => { marginOpen = true; render(); $('margin').focus(); };

// Save: put the card away for now and bring up a blank one. Saving does not seal: the card can be opened again
// from earlier and added to, until its quiet time passes. On a sealed card this button only closes it.
async function settle() {
  if (db.isSealed(card)) return setCard(db.newCard());
  if (listening) await finish();
  if (editing) await doneFixing();
  stopAudio();
  const had = !isEmpty(card);
  if (had) { card.settledAt = Date.now(); await keep(card, { content: false }); }
  setCard(db.newCard());
  if (had) showNote(T.w.settled, 3500);
}

// ---------- editing ----------
// One action: type new text, or correct the words that were heard. Only while the card is open.
// Read the edited words back, keeping each phrase's place in the audio. Photos are not text and are skipped.
function readEdits() {
  const c = card;
  const before = phrasesOf(c);
  const fallback = before[0] || { rec: c.recordings[0]?.id, t: 0 };
  const out = [];
  let lastEl;
  const walk = document.createTreeWalker($('words'), NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.parentElement.closest('[data-photo-id], .seen')) continue;
    const ph = n.parentElement.closest('.ph');
    if (ph !== lastEl || !out.length) {
      const base = ph ? before[+ph.dataset.i] : (out[out.length - 1] || fallback);
      out.push({ rec: base.rec, t: base.t, lang: base.lang, text: '', source: ph ? base.source : 'typed' });
      lastEl = ph;
    }
    out[out.length - 1].text += n.textContent;
  }
  c.transcript.edited = out.map(w => ({ ...w, text: w.text.replace(/\s+/g, ' ').trim() })).filter(w => w.text);
}
async function doneFixing() {
  if (card.recordings.length) readEdits();
  editing = writing = false;
  flushSave();
  await keep();
  render();
}
$('editBtn').onclick = () => {
  if (editing) return doneFixing();
  if (db.isSealed(card)) return;
  stopAudio(true);
  editing = writing = true;
  render();
  (phrasesOf(card).length ? $('words') : $('typed')).focus();
};

$('words').addEventListener('click', e => {
  const pic = e.target.closest('[data-photo-id]');
  if (pic) { e.preventDefault(); return showPhoto(pic.dataset.photoId); }
  if (editing || listening) return;
  const ph = e.target.closest('.ph');
  if (!ph) return;
  const w = phrasesOf(card)[+ph.dataset.i];
  playFrom(w.rec, w.t);
});

// ---------- player ----------
const audio = new Audio();
let recIdx = 0, audioURL = null;

async function loadRec(i) {
  const r = card.recordings[i];
  if (!r) return;
  recIdx = i;
  const blob = await db.getAudio(r.id);
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL = blob ? URL.createObjectURL(blob) : '';
  audio.src = audioURL;
  $('noSound').hidden = !!blob;   // restored without its recordings: the file is in another backup
  const m = card.recordings[recIdx];
  $('markDots').innerHTML = (m?.marks || []).map(x => `<i style="left:${(x / m.duration * 100).toFixed(2)}%"></i>`).join('');
  updatePos();
}
function stopAudio(keepSrc) {
  audio.pause();
  $('playBtn').classList.remove('on');
  if (!keepSrc) audio.removeAttribute('src');
}
async function playFrom(recId, t) {
  const i = card.recordings.findIndex(r => r.id === recId);
  if (i < 0) return;
  if (i !== recIdx || !audio.src) await loadRec(i);
  const start = () => { try { audio.currentTime = Math.max(0, t / 1000); } catch {} audio.play().catch(() => {}); };
  audio.readyState >= 1 ? start() : audio.addEventListener('loadedmetadata', start, { once: true });
}
const curDur = () => card.recordings[recIdx]?.duration || 0;
function updatePos() {
  const ms = audio.currentTime * 1000;
  const d = curDur();
  $('scrub').value = d ? Math.round(ms / d * 1000) : 0;
  const n = card.recordings.length;
  $('pos').textContent = `${mmss(ms)} / ${mmss(d)}` + (n > 1 ? ` · ${recIdx + 1} of ${n}` : '');
  const rec = card.recordings[recIdx]?.id;
  let cur = -1;
  phrasesOf(card).forEach((w, i) => { if (w.rec === rec && w.t <= ms) cur = i; });
  document.querySelectorAll('.words .ph.now').forEach(e => e.classList.remove('now'));
  if (!audio.paused) document.querySelector(`#words .ph[data-i="${cur}"]`)?.classList.add('now');
}
$('playBtn').onclick = () => {
  if (!audio.src) return loadRec(recIdx).then(() => audio.play().catch(() => {}));
  audio.paused ? audio.play().catch(() => {}) : audio.pause();
};
audio.onplay = () => $('playBtn').classList.add('on');
audio.onpause = () => { $('playBtn').classList.remove('on'); updatePos(); };
audio.ontimeupdate = updatePos;
audio.onended = async () => {
  if (recIdx + 1 < card.recordings.length) { await loadRec(recIdx + 1); audio.play().catch(() => {}); }
};
$('scrub').oninput = e => {
  try { audio.currentTime = e.target.value / 1000 * curDur() / 1000; } catch {}
  updatePos();
};

// ---------- writing, annotation, later, deleting ----------
// Typing is saved a moment after it stops. The save belongs to the card that was typed in, even if another is opened meanwhile.
let typeTimer, pending = null;
function flushSave() {
  clearTimeout(typeTimer);
  const p = pending;
  pending = null;
  return p ? keep(p.card, { content: p.content }) : null;
}
const saveSoon = content => {
  if (pending && pending.card !== card) flushSave();
  pending = { card, content: content || !!pending?.content };
  clearTimeout(typeTimer);
  typeTimer = setTimeout(flushSave, 400);
};
// The typing field has no box and no scrollbar: it is as tall as its words.
function fitTyped() {
  const t = $('typed');
  if (t.hidden) return;
  t.style.height = 'auto';
  t.style.height = t.scrollHeight ? t.scrollHeight + 'px' : '';   // measured 0 while the card is out of view: measure again when it is shown
}
$('typed').oninput = e => { fitTyped(); if (db.isSealed(card)) return; card.text = e.target.value; saveSoon(true); };
$('margin').oninput = e => { card.margin = e.target.value; saveSoon(false); };
$('typed').onblur = () => { if (!card.text && !editing) { writing = false; render(); } };
$('margin').onblur = () => { if (!card.margin) { marginOpen = false; render(); } };

$('forgetBtn').onclick = () => {
  $('confirmText').textContent = 'Delete this card? Its recordings, photos and words will be removed from this phone.';
  $('confirm').returnValue = '';
  $('confirm').showModal();
};
$('confirm').addEventListener('close', async () => {
  if ($('confirm').returnValue !== 'yes') return;
  stopAudio();
  clearTimeout(typeTimer); pending = null;
  await db.deleteCard(card.id);
  setCard(db.newCard());
});

// ---------- earlier ----------
// Everything a card says, for searching: spoken words, typed words, words read from photos, the annotation.
const cardText = c => [joinWords(phrasesOf(c)), c.text, c.margin, ...(c.photos || []).map(p => p.seen?.text)].filter(Boolean).join('\n');
const tagsOf = c => [...new Set(((c.margin || '').match(/#[^\s#,，。]+/g) || []).map(t => t.toLowerCase()))];
const FILTERS = { photos: ['with photos', c => (c.photos || []).length], open: ['open', c => !c.sealedAt] };
let earlier = [], pick = new Set();

async function showEarlier() {
  await flushSave();
  await sealIfDue();
  const all = await db.allCards();
  for (const c of all) if (c.id !== card.id && !isEmpty(c)) await db.seal(c);
  earlier = all.filter(c => !isEmpty(c));
  for (const c of all) if (!earlier.includes(c) && c.id !== card.id) db.deleteCard(c.id);  // clear empty cards kept by older versions
  $('finder').hidden = !earlier.length;
  renderEarlier();
}

const continuesWhat = c => {
  const p = earlier.find(x => x.id === c.parent);
  return p ? new Date(p.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'an earlier card';
};
function renderEarlier() {
  const q = $('find').value.trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  // chips: quick filters that match something, then the most used #tags from annotations
  const counts = {};
  for (const c of earlier) for (const t of tagsOf(c)) counts[t] = (counts[t] || 0) + 1;
  const tags = Object.keys(counts).sort((x, y) => counts[y] - counts[x]).slice(0, 12);
  for (const k of pick) if (!(k in FILTERS) && !tags.includes(k)) pick.delete(k);
  const chips = [...Object.keys(FILTERS).filter(k => earlier.some(FILTERS[k][1])), ...tags];
  $('chips').innerHTML = chips.map(k => `<button class="chip${pick.has(k) ? ' on' : ''}" data-k="${esc(k)}">${esc(FILTERS[k]?.[0] || k)}</button>`).join('');

  const cards = earlier.filter(c => {
    for (const k of pick) if (k in FILTERS ? !FILTERS[k][1](c) : !tagsOf(c).includes(k)) return false;
    if (!terms.length) return true;
    const hay = (cardText(c) + '\n' + fmtDay(new Date(c.createdAt))).toLowerCase();
    return terms.every(t => hay.includes(t));
  });

  let day = '';
  $('list').innerHTML = cards.length ? cards.map(c => {
    const d = new Date(c.createdAt);
    const dd = fmtDay(d);
    const head = dd !== day ? `<li><h3>${esc(dd)}</h3></li>` : '';
    day = dd;
    const full = cardText(c).replace(/\s+/g, ' ');
    // show the part of the card where the first search word appears
    let at = terms.length ? full.toLowerCase().indexOf(terms[0]) : -1;
    const from = at > 60 ? at - 40 : 0;
    let words = esc((from ? '… ' : '') + full.slice(from, from + 220)) || 'a moment without words';
    for (const t of terms) words = words.replace(new RegExp(esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), m => `<mark>${m}</mark>`);
    const dur = c.recordings.reduce((s, r) => s + r.duration, 0);
    const n = c.photos?.length || 0;
    const bits = [fmtTime(d), c.parent ? 'from ' + continuesWhat(c) : '', dur ? mmss(dur) : '', n ? `${n} photo${n > 1 ? 's' : ''}` : '', c.id === card.id ? 'the one you are in' : c.sealedAt ? '' : 'open'].filter(Boolean).join(' · ');
    return `${head}<li class="item"><button data-id="${esc(c.id)}"><span class="small">${c.sealedAt ? '' : '<i class="opendot" aria-hidden="true"></i>'}${bits}</span><span class="first">${words}</span></button><button class="letgo" data-go="${esc(c.id)}" aria-label="Delete this card">delete</button></li>`;
  }).join('') : `<li class="small">${earlier.length ? 'nothing here matches. try fewer words.' : 'nothing yet. the first moment is the one you are in.'}</li>`;
}
$('find').oninput = renderEarlier;
$('chips').onclick = e => {
  const k = e.target.closest('[data-k]')?.dataset.k;
  if (!k) return;
  pick.has(k) ? pick.delete(k) : pick.add(k);
  renderEarlier();
};
// Two taps to delete a card: the first asks "sure?", the second removes it.
$('list').onclick = async e => {
  const x = e.target.closest('button[data-go]');
  if (x) {
    if (!x.classList.contains('sure')) {
      x.classList.add('sure');
      x.textContent = 'sure? tap again';
      setTimeout(() => { if (x.isConnected) { x.classList.remove('sure'); x.textContent = 'delete'; } }, 3000);
      return;
    }
    x.closest('li').classList.add('going');
    await db.deleteCard(x.dataset.go);
    if (x.dataset.go === card.id) setCard(db.newCard());
    setTimeout(showEarlier, 250);
    return;
  }
  const b = e.target.closest('button[data-id]');
  if (!b) return;
  if (b.dataset.id !== card.id) {
    const c = await db.getCard(b.dataset.id);
    if (c) setCard(c);
  }
  go('now');
};
$('earlierBtn').onclick = () => go('earlier');
$('earlierBack').onclick = () => go('now');

// ---------- settings ----------
$('settingsBtn').onclick = () => {
  $('optLive').checked = settings.live;
  $('optClock').checked = settings.clock;
  const known = LANGS.map(l => l[0]);
  $('optLangs').innerHTML = LANGS.map(([code, name]) =>
    `<label class="row"><input type="checkbox" value="${code}" ${settings.langs.includes(code) ? 'checked' : ''}> ${esc(name)}</label>`).join('');
  $('optLangOther').value = settings.langs.filter(l => !known.includes(l)).join(', ');
  $('optKey').value = settings.key;
  settingsSummaries();
  refreshBackupLine();
  $('settings').showModal();
};
// What each folded group shows on its one line.
const pickedLangs = () => [...new Set([...[...$('optLangs').querySelectorAll('input:checked')].map(i => i.value), ...$('optLangOther').value.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)])];
function settingsSummaries() {
  $('sumSpeak').textContent = [$('optLive').checked ? 'live words' : 'no live words', $('optClock').checked ? 'timer' : ''].filter(Boolean).join(' · ');
  const names = pickedLangs().map(code => LANGS.find(l => l[0] === code)?.[1].split(' (')[0] || code);
  $('sumLangs').textContent = names.join(', ') || 'none picked';
  $('sumAI').textContent = $('optKey').value.trim() ? 'Claude key added' : 'no key';
}
$('settings').addEventListener('input', settingsSummaries);
$('settings').addEventListener('close', () => {
  settings.live = $('optLive').checked;
  settings.clock = $('optClock').checked;
  settings.langs = pickedLangs();
  if (!settings.langs.length) settings.langs = [navigator.language || 'en-US'];
  if (!settings.langs.includes(settings.lang)) settings.lang = settings.langs[0];
  settings.key = $('optKey').value.trim();
  saveSettings();
  renderLang();
});
// Back up and restore live in js/backup/. After a restore (or its undo) the cover is shown, and everything is read afresh.
initBackup({
  busy: () => !!listening,
  restored: async () => {
    for (const u of photoURLs.values()) if (u) URL.revokeObjectURL(u);
    photoURLs.clear();
    pending = null;
    setCard(db.newCard());
    await loadVibes();
    if (location.hash === '#earlier') showEarlier();
  },
});

// ---------- vibes ----------
const tplButton = t => `<button type="button" class="tpl" data-tpl="${esc(t.id)}" aria-pressed="${t.id === T.id}">${thumb(t)}<b>${esc(t.name)}</b><span class="small">${esc(t.blurb)}</span></button>`;
function renderTemplates() {
  $('tplList').innerHTML = TEMPLATES.map(tplButton).join('')
    + (customs.length ? `<h3 class="tplhead">yours</h3>` + customs.map(t => `<div class="tplmine">${tplButton(t)}<button type="button" class="link small" data-edit="${esc(t.id)}">change</button></div>`).join('') : '');
}
$('tplBtn').onclick = () => { renderTemplates(); $('templates').showModal(); };
function wear(id) {
  T = findTpl(id);
  settings.template = T.id;
  saveSettings();
  tick();
  render();
}
$('tplList').onclick = async e => {
  const ed = e.target.closest('[data-edit]')?.dataset.edit;
  if (ed) { $('templates').close(); const vibe = await db.getVibe(ed); if (vibe) { openMaker(vibe, makerHooks); go('make'); } return; }
  const id = e.target.closest('[data-tpl]')?.dataset.tpl;
  if (!id) return;
  wear(id);
  renderTemplates();
};
$('tplMake').onclick = () => { $('templates').close(); openMaker(null, makerHooks); go('make'); };
$('tplImport').onclick = () => $('vibeFile').click();
$('vibeFile').onchange = async () => {
  const f = $('vibeFile').files?.[0];
  $('vibeFile').value = '';
  if (!f) return;
  try {
    const vibe = await unpackVibe(await f.text(), 'file');
    await db.putVibe(vibe);
    await loadVibes();
    wear(vibe.id);
    renderTemplates();
    $('tplNote').textContent = `“${vibe.name}” is here, and you are wearing it.`;
  } catch (err) { $('tplNote').textContent = err.message || 'that file could not be read'; }
  $('tplNote').hidden = false;
};
// More vibes, made by others and approved, from the community list published with the app.
$('tplFind').onclick = async () => {
  $('templates').close();
  $('community').showModal();
  const list = $('comList');
  list.innerHTML = '<p class="small">looking…</p>';
  try {
    const vibes = await communityList();
    const have = new Set((await db.allVibes()).map(x => x.from?.id).filter(Boolean));
    list.innerHTML = vibes.length ? vibes.map(x => `<div class="tpl com"><span class="thumb" style="background:center/cover url('${esc(x.thumb || '')}')"></span><b>${esc(x.name)}</b>
      <span class="small">${esc(x.blurb || '')}${x.by ? ' · by ' + esc(x.by) : ''}</span>
      <button type="button" class="pill" data-get="${esc(x.id)}" ${have.has(x.id) ? 'disabled' : ''}>${have.has(x.id) ? 'you have it' : 'add'}</button></div>`).join('')
      : '<p class="small">nothing here yet. vibes people share appear here once they are approved.</p>';
    list.onclick = async e => {
      const b = e.target.closest('[data-get]');
      if (!b) return;
      b.disabled = true; b.textContent = 'bringing it…';
      try {
        const vibe = await fetchCommunityVibe(vibes.find(x => x.id === b.dataset.get));
        vibe.from.id = b.dataset.get;
        await db.putVibe(vibe);
        await loadVibes();
        wear(vibe.id);
        b.textContent = 'wearing it';
      } catch (err) { b.textContent = 'could not bring it'; b.disabled = false; }
    };
  } catch { list.innerHTML = '<p class="small">the list could not be reached. are you online?</p>'; }
};

const makerHooks = {
  back: () => go('now'),
  saved: async vibe => { freeURLs(vibe.id); await loadVibes(); if (T.id === vibe.id) { T = findTpl(vibe.id); applyTemplate(T); render(); } },
  wear: id => { wear(id); go('now'); },
  deleted: async id => {
    freeURLs(id);
    if (T.id === id) wear('sky');
    await loadVibes();
    closeMaker();
    go('now');
  },
};

// ---------- views ----------
function go(view) {
  const h = '#' + view;
  if (location.hash === h) route(); else location.hash = h;
}
async function route() {
  let h = location.hash.slice(1) || 'now';
  if (h.startsWith('card-')) {   // links from older versions
    const c = await db.getCard(h.slice(5));
    if (c && c.id !== card.id && !listening) setCard(c);
    history.replaceState(null, '', '#now');
    h = 'now';
  }
  if (h === 'earlier' && listening) await finish();
  if (h === 'make' && listening) await finish();
  if (h !== 'now' && h !== 'listen') stopAudio(true);
  if (h !== 'make' && $('maker').childElementCount) { await closeMaker(); $('maker').innerHTML = ''; }
  if (h === 'make' && !$('maker').childElementCount) openMaker(null, makerHooks);
  $('card').hidden = h === 'earlier' || h === 'make';
  if (!$('card').hidden) fitTyped();
  $('earlier').hidden = h !== 'earlier';
  $('maker').hidden = h !== 'make';
  body.classList.toggle('making', h === 'make');
  body.classList.toggle('past', h === 'earlier');
  if (h !== 'earlier' && scrollTopNext) { scrollTopNext = false; $('flow').scrollTop = 0; alignBefore(); }
  if (h === 'earlier' || h === 'make') window.scrollTo(0, 0);
  if (h === 'earlier') showEarlier();
  if (h === 'listen') {
    // From a home-screen or lock-screen shortcut: start right away if the browser lets us.
    history.replaceState(null, '', '#now');
    begin();
  }
}
addEventListener('hashchange', route);

// Start: the sky, then the cover. A card left open a little while ago is offered there, not reopened.
tick();
renderLang();
render();
loadVibes();
db.allCards().then(async cs => {
  for (const c of cs) if (!isEmpty({ photos: [], ...c })) await db.seal(c);
  await findRecent();
}).catch(() => {}).finally(route);

// Leaving mid-thought: keep what we have.
addEventListener('pagehide', () => { if (listening) finish(); });

// ---------- home screen and sharing ----------
// Ask the phone to keep our data even when space runs low (Android grants it to installed apps; iPhone keeps
// home-screen apps' data, while a Safari tab can be cleared after weeks away).
if (!/Firefox\//.test(navigator.userAgent)) try { navigator.storage?.persist?.(); } catch {}  // Firefox would ask with a popup
const onHomeScreen = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const getUrl = new URL('get/', location.href).href;
$('sumHome').textContent = onHomeScreen ? 'added' : 'not yet';
$('homeLine').textContent = onHomeScreen
  ? 'Share the link and others get the same steps for their phone.'
  : 'On the home screen, Nowness opens like an app and your phone keeps its cards safer than in a browser tab.';
$('homeBtn').hidden = onHomeScreen;
$('shareBtn').onclick = async () => {
  try {
    if (navigator.share) return await navigator.share({ title: 'Nowness', text: 'Think out loud. Keep the moment as it was.', url: getUrl });
    await navigator.clipboard.writeText(getUrl);
    $('shareBtn').textContent = 'link copied';
  } catch {}
};

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- version and refresh ----------
// The app's version is its release date (2026.12.16, then 2026.12.16.2 …), kept in js/version.js and version.json.
const newer = (a, b) => {   // is a newer than b?
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
async function latestVersion() {
  try { return (await (await fetch('version.json?' + Date.now(), { cache: 'no-store' })).json()).version; } catch { return null; }
}
function versionLine(text, fresh) {
  $('versionText').textContent = text;
  $('versionLine').classList.toggle('fresh', !!fresh);
  $('settingsBtn').classList.toggle('fresh', !!fresh);
}
async function checkVersion() {
  const v = await latestVersion();
  if (v && newer(v, VERSION)) versionLine(`version ${VERSION}`, true);  // a newer one is out: the line just brightens
  return v;
}
async function hardRefresh() {
  if (listening) return;
  try {
    const regs = await navigator.serviceWorker?.getRegistrations() || [];
    await Promise.all(regs.map(r => r.update().catch(() => {})));
    for (const k of await caches.keys()) await caches.delete(k);
  } catch {}
  location.reload();
}
$('refreshBtn').onclick = hardRefresh;
try { sessionStorage.removeItem('nowness.was'); sessionStorage.removeItem('nowness.saw'); } catch {}
versionLine(`version ${VERSION}`);
checkVersion();
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });

