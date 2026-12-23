/* Data + persistence. Questions live in IndexedDB (imported once from the
   private data file); progress, attempts and preferences live in localStorage. */
const TOPICS = {
  ETH: { name: 'Ethical and Professional Standards', short: 'Ethics', es: 'Ética' },
  QM:  { name: 'Quantitative Methods', short: 'Quant', es: 'Métodos cuantitativos' },
  EC:  { name: 'Economics', short: 'Economics', es: 'Economía' },
  FSA: { name: 'Financial Statement Analysis', short: 'FSA', es: 'Análisis de estados financieros' },
  CI:  { name: 'Corporate Issuers', short: 'Corporate Issuers', es: 'Emisores corporativos' },
  EQ:  { name: 'Equity Investments', short: 'Equity', es: 'Renta variable' },
  FI:  { name: 'Fixed Income', short: 'Fixed Income', es: 'Renta fija' },
  DER: { name: 'Derivatives', short: 'Derivatives', es: 'Derivados' },
  ALT: { name: 'Alternative Investments', short: 'Alternatives', es: 'Inversiones alternativas' },
  PM:  { name: 'Portfolio Management', short: 'Portfolio Mgmt', es: 'Gestión de carteras' },
};
const TOPIC_ORDER = ['ETH', 'QM', 'EC', 'FSA', 'CI', 'EQ', 'FI', 'DER', 'ALT', 'PM'];
const SESSION_TOPICS = { 1: ['ETH', 'QM', 'EC', 'FSA', 'CI'], 2: ['EQ', 'FI', 'DER', 'ALT', 'PM'] };
const SESSION_SECONDS = 2 * 3600 + 15 * 60;
const BREAK_SECONDS = 30 * 60;
const PASS_LINE = 70;
const N_MOCKS = 8;
const Q_PER_SESSION = 90;

/* ---------------- IndexedDB (question bank) ---------------- */
const DB = (() => {
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('cfa-mock-exams', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function get(key) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      t.onsuccess = () => res(t.result); t.onerror = () => rej(t.error);
    });
  }
  async function set(key, val) {
    const db = await open();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
  }
  return { get, set };
})();

let BANK = null;   // Mock Exams 2026: { mocks: { '1': { '1': [q...], '2': [q...] } } }
let BANK27 = null; // Mock Exams 2027: same format, year 2027, keys A, B, 1..6 (order in .order)
let MY = 2026;     // which mock year the UI is working on (set by the route)
function curBank() { return MY === 2027 ? BANK27 : BANK; }
/* mock state of the active year: 2026 lives at the top level (historic key), 2027 in data.m27 */
function MX() { return MY === 2027 ? Store.data.m27 : Store.data; }
function inYear(y, f) { const o = MY; MY = y; try { return f(); } finally { MY = o; } }
function mockKeys() {
  if (MY === 2027) return BANK27 ? (BANK27.order || Object.keys(BANK27.mocks)) : [];
  return Array.from({ length: N_MOCKS }, (_, k) => k + 1);
}
/* 2026 mocks are numbers (historic), 2027 mocks are strings ('A', '1'...) */
function mkey(v) { return MY === 2027 ? String(v) : +v; }

async function loadBank() {
  try { BANK = await DB.get('bank'); } catch (e) { BANK = null; }
  try { BANK27 = await DB.get('bank27'); } catch (e) { BANK27 = null; }
  if (!BANK) {
    // Optional: a data file placed next to the app (local use only)
    try {
      const r = await fetch('data/mocks-cfa-2026.json', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); if (validBank(j)) { BANK = j; await DB.set('bank', j); } }
    } catch (e) { /* not present: user imports it */ }
  }
  return BANK;
}
function validBank(j) {
  return j && j.format === 'cfa-mocks' && j.year !== 2027 && j.mocks && Object.keys(j.mocks).length >= 1 &&
    Array.isArray(j.mocks['1']?.['1']);
}
async function importBank(file) {
  const txt = await file.text();
  const j = JSON.parse(txt);
  if (!validBank(j)) throw new Error('El archivo no tiene el formato de preguntas esperado.');
  await DB.set('bank', j);
  BANK = j;
  return j;
}
function validBank27(j) { return j && j.format === 'cfa-mocks' && j.year === 2027 && j.mocks && Object.keys(j.mocks).length >= 1; }
function getQuestions(mock, session) { return curBank().mocks[String(mock)][String(session)]; }

/* ---------------- Practice bank (CFA 2027 practice questions) ---------------- */
let PBANK = null; // { readings: [{ r, t, title, qs: [...] }] }
const PTOPICS = [
  { k: 'QM', name: 'Quantitative Methods' }, { k: 'EC', name: 'Economics' }, { k: 'CF', name: 'Corporate Finance' },
  { k: 'FSA', name: 'Financial Statement Analysis' }, { k: 'EQ', name: 'Equities' }, { k: 'FI', name: 'Fixed Income' },
  { k: 'DER', name: 'Derivatives' }, { k: 'ALT', name: 'Alternative Investments' }, { k: 'PM', name: 'Portfolio Construction' },
  { k: 'ETH', name: 'Ethical and Professional Standards' },
];
const PTOPIC_NAME = Object.fromEntries(PTOPICS.map(t => [t.k, t.name]));
function validPractice(j) { return j && j.format === 'cfa-practice' && Array.isArray(j.readings) && j.readings.length > 0; }
function validPracticeNew(j) { return validPractice(j) && !!j.ids; }
async function loadPractice() {
  try { PBANK = await DB.get('practice'); } catch (e) { PBANK = null; }
  if (!PBANK) {
    try {
      const r = await fetch('data/practice-cfa-2027.json', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); if (validPractice(j)) { PBANK = j; await DB.set('practice', j); } }
    } catch (e) { /* not present */ }
  }
  return PBANK;
}
/* Import either data file; returns 'mocks' or 'practice' */
async function importAnyBank(file) {
  const j = JSON.parse(await file.text());
  if (validBank27(j)) { await DB.set('bank27', j); BANK27 = j; return 'mocks27'; }
  if (validBank(j)) { await DB.set('bank', j); BANK = j; return 'mocks'; }
  if (validPractice(j) && !j.ids) throw new Error('Este es el archivo antiguo de Practice. Elige el nuevo practice-cfa-2027.json (el que incluye el Practice Pack).');
  if (validPracticeNew(j)) { await DB.set('practice', j); PBANK = j; PIX.clear(); if (migratePractice(Store.data.practice)) Store.save(); return 'practice'; }
  throw new Error('El archivo no es de preguntas de esta app (mocks-cfa-2026.json, mocks-cfa-2027.json o practice-cfa-2027.json).');
}
function reading(r) { return PBANK.readings.find(x => x.r === r); }
/* question ids are "<reading>-<id>", the id stays the same when the CFA adds or reorders questions */
const PIX = new Map();
function pq(qid) {
  const p = qid.indexOf('-'), R = reading(+qid.slice(0, p)); if (!R) return undefined;
  let ix = PIX.get(R); if (!ix) { ix = new Map(R.qs.map((q, i) => [q.id ?? String(i), q])); PIX.set(R, ix); }
  return ix.get(qid.slice(p + 1));
}
/* shared case (vignette) of a question, if any */
function pvig(qid) { const R = reading(+qid.split('-')[0]), q = pq(qid); return q && q.vi != null && R.vig ? R.vig[q.vi] : ''; }
/* the question file is the new one (stable ids) */
/* marked questions: shared by every quiz, kept until unmarked */
function isMarked(qid) { const m = Store.data.practice.marks && Store.data.practice.marks[qid]; return !!(m && m[1]); }
function setMark(qid, on) { (Store.data.practice.marks ||= {})[qid] = [Date.now(), on ? 1 : 0]; }
function practiceReady() { return !!(PBANK && PBANK.ids); }
/* old history used "<reading>-<position>": move it to the stable ids (idempotent) */
function migratePractice(P) {
  const mig = PBANK && PBANK.mig; if (!mig || !P) return false;
  const old = k => /^\d+-\d+$/.test(k);
  const m = k => (old(k) && mig[k]) || k;
  let ch = false;
  if (P.log) for (const k of Object.keys(P.log)) if (old(k) && mig[k]) {
    const nk = mig[k]; P.log[nk] = [...(P.log[nk] || []), ...P.log[k]].sort((a, b) => a[0] - b[0]); delete P.log[k]; ch = true;
  }
  for (const s of [...(P.sessions || []), P.current].filter(Boolean))
    if (s.qids && s.qids.some(old)) { s.qids = s.qids.map(m); ch = true; }
  return ch;
}
function vigBlock(v) { return v ? `<details class="vig" open><summary><span>Vignette</span><em>caso común a varias preguntas</em></summary><div class="vbody">${v}</div></details>` : ''; }

/* ---------------- localStorage state ---------------- */
const LS_KEY = 'cfaMockExams.v1';
const Store = {
  data: null,
  load() {
    try { this.data = JSON.parse(localStorage.getItem(LS_KEY)) || null; } catch (e) { this.data = null; }
    if (!this.data) this.data = {};
    this.data.attempts ||= [];
    this.data.current ||= null;
    this.data.topicOverrides ||= {};
    this.data.prefs ||= { theme: null };
    this.data.deleted ||= [];
    this.data.m27 ||= {};                  // Mock Exams 2027: own attempts, in-progress mock and history
    this.data.m27.attempts ||= [];
    this.data.m27.current ||= null;
    this.data.m27.topicOverrides ||= {};
    this.data.m27.deleted ||= [];
    this.data.practice ||= {};
    this.data.practice.log ||= {};        // qid -> [[timestamp, answerIdx, correct(0/1), seconds]]
    this.data.practice.sessions ||= [];   // finished quizzes
    this.data.practice.marks ||= {};      // qid -> [timestamp, on(0/1)]: questions marked to review later (any quiz)
    this.data.practice.current ||= null;  // quiz in progress
    return this.data;
  },
  save(fromSync) {
    if (!fromSync) {
      this.data.savedAt = Date.now();
      if (this.data.current) this.data.current.savedAt = this.data.savedAt;
      if (this.data.m27 && this.data.m27.current) this.data.m27.current.savedAt = this.data.savedAt;
      if (this.data.practice && this.data.practice.current) this.data.practice.current.savedAt = this.data.savedAt;
    }
    try { localStorage.setItem(LS_KEY, JSON.stringify(this.data)); }
    catch (e) { console.error('No se pudo guardar', e); }
    if (!fromSync && typeof Sync !== 'undefined') Sync.schedule();
  },
  exportJSON() {
    return JSON.stringify({ format: 'cfa-mocks-progress', exportedAt: new Date().toISOString(), data: this.data }, null, 1);
  },
  importJSON(txt) {
    const j = JSON.parse(txt);
    if (j.format !== 'cfa-mocks-progress' || !j.data) throw new Error('No es una copia de seguridad de esta app.');
    this.data = j.data; this.load(); this.save();
  },
};

/* ---------------- scoring helpers ---------------- */
function topicOf(mock, session, i) {
  return MX().topicOverrides[`${mock}-${session}-${i}`] || getQuestions(mock, session)[i].t;
}
function scoreSession(mock, session, ans) {
  const qs = getQuestions(mock, session);
  let c = 0;
  ans.forEach((a, i) => { if (a === qs[i].c) c++; });
  return c;
}
function attemptTopicStats(att) {
  const out = {};
  TOPIC_ORDER.forEach(t => (out[t] = [0, 0]));
  for (const s of [1, 2]) {
    const ss = att.s[s]; if (!ss) continue;
    const qs = getQuestions(att.mock, s);
    ss.ans.forEach((a, i) => {
      const t = topicOf(att.mock, s, i);
      out[t][1]++;
      if (a === qs[i].c) out[t][0]++;
    });
  }
  return out;
}
function attemptTotals(att) {
  let c = 0, n = 0, secs = 0;
  for (const s of [1, 2]) {
    const ss = att.s[s]; if (!ss) continue;
    c += scoreSession(att.mock, s, ss.ans); n += ss.ans.length; secs += ss.used;
  }
  return { c, n, pct: n ? (100 * c) / n : 0, secs };
}

/* ---------------- formatting ---------------- */
function hms(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
function mmss(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
function pct(x, d = 1) { return (Math.round(x * 10 ** d) / 10 ** d).toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' %'; }
function fmtDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) + ' · ' +
    d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
