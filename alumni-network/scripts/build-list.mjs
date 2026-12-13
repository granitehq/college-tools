#!/usr/bin/env node
/*
 * Builds data/school-list.json from the two ranking lists.
 *
 * Inputs (you supply these; rankings are never invented here):
 *   data/rankings/usnews-2027.csv   U.S. News 2027 National Universities
 *   data/rankings/forbes-2027.csv   Forbes 2027 America's Top Colleges
 * Each is a CSV with a header row containing `rank` and `name` columns.
 * Ranks such as "T-12" or "=12" are read as 12.
 *
 *   data/rankings/aliases.json      optional {"name on a list": "school-id"}
 *     for names that differ between lists or from the dataset.
 *
 * Keeps every school ranked within --cutoff (default 50) on EITHER list (a
 * union) and records both ranks. Researched schools outside the cutoff (for
 * example the pilot schools) stay in as reference schools. Schools not yet
 * researched are assigned to batches of 10 (batch-NN) for the research step.
 *
 *   npm run build-list
 *   npm run build-list -- --cutoff 100
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BATCH_DIR, DATASET_PATH, ROOT, readJson, writeJson } from './lib.mjs';

const RANKINGS_DIR = join(ROOT, 'data', 'rankings');
const OUT_PATH = join(ROOT, 'data', 'school-list.json');
const BATCH_SIZE = 10;

export function slugify(name) {
  return name
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

/** Minimal CSV reader: header row, double-quoted fields, "" escapes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] || '').trim()])));
}

/** Rows of {rank, name} from a ranking CSV. */
export function readRanking(rows, label) {
  return rows.map((r, i) => {
    // One run of digits ("T-12", "=12", "12."). A range such as "12-15" or a
    // decimal such as "12.5" is ambiguous and must not be read as 1215 or 125.
    // A thousands separator ('1,200') is not a second number.
    const runs = String(r.rank || '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/\d+/g) || [];
    const rank = runs.length === 1 ? Number(runs[0]) : NaN;
    if (runs.length > 1) throw new Error(`${label} row ${i + 2}: rank "${r.rank}" has more than one number, so it is ambiguous (use a single number)`);
    if (!r.name || !Number.isInteger(rank) || rank < 1) throw new Error(`${label} row ${i + 2}: needs a name and a numeric rank`);
    return { rank, name: r.name };
  });
}

/**
 * Pure list builder used by the script and the tests.
 * @param {object} o
 * @param {{rank:number,name:string}[]} o.usnews
 * @param {{rank:number,name:string}[]} o.forbes
 * @param {object} o.dataset   current public/data/schools.json
 * @param {object} [o.aliases] name -> id overrides
 * @param {number} [o.cutoff]  0 keeps every listed school
 * @param {number} [o.firstBatch] number of the first new batch
 */
export function buildList({ usnews, forbes, dataset, aliases = {}, cutoff = 50, firstBatch = 1 }) {
  const byName = new Map(dataset.schools.map((s) => [s.name.toLowerCase(), s.id]));
  const researched = new Map(dataset.schools.map((s) => [s.id, s]));
  const idFor = (name) => aliases[name] || byName.get(name.toLowerCase()) || slugify(name);

  const schools = new Map();
  const entry = (id, name) => {
    if (!schools.has(id)) schools.set(id, { id, name, usnews_2027: null, forbes_2027: null });
    return schools.get(id);
  };
  const warnings = [];
  for (const [list, key] of [[usnews, 'usnews_2027'], [forbes, 'forbes_2027']]) {
    for (const r of list) {
      const e = entry(idFor(r.name), r.name);
      if (e[key] !== null) warnings.push(`${r.name}: appears twice on ${key}; kept rank ${Math.min(e[key], r.rank)}`);
      e[key] = e[key] === null ? r.rank : Math.min(e[key], r.rank);
    }
  }

  const within = (e) => !cutoff || (e.usnews_2027 !== null && e.usnews_2027 <= cutoff) || (e.forbes_2027 !== null && e.forbes_2027 <= cutoff);
  const out = [];
  for (const e of schools.values()) {
    const isResearched = researched.has(e.id);
    const inCutoff = within(e);
    if (!inCutoff && !isResearched) continue;
    const s = researched.get(e.id);
    if (s) {
      const rk = s.rankings || {};
      if (rk.usnews_2027 !== e.usnews_2027 || rk.forbes_2027 !== e.forbes_2027) {
        warnings.push(`${e.id}: dataset ranks (U.S. News ${rk.usnews_2027}, Forbes ${rk.forbes_2027}) differ from the lists (${e.usnews_2027}, ${e.forbes_2027})`);
      }
    }
    out.push({ ...e, in_cutoff: inCutoff, reference: !inCutoff, researched: isResearched, batch: null });
  }
  // Researched schools missing from both lists stay as reference schools.
  for (const s of dataset.schools) {
    if (schools.has(s.id)) continue;
    const rk = s.rankings || {};
    out.push({ id: s.id, name: s.name, usnews_2027: rk.usnews_2027 ?? null, forbes_2027: rk.forbes_2027 ?? null, in_cutoff: false, reference: true, researched: true, batch: null });
    warnings.push(`${s.id}: researched but not found on either list; check aliases.json`);
  }

  const best = (e) => Math.min(e.usnews_2027 ?? Infinity, e.forbes_2027 ?? Infinity);
  out.sort((a, b) => best(a) - best(b) || a.name.localeCompare(b.name));
  out.filter((e) => e.in_cutoff && !e.researched).forEach((e, i) => {
    e.batch = `batch-${String(firstBatch + Math.floor(i / BATCH_SIZE)).padStart(2, '0')}`;
  });
  return { schools: out, warnings };
}

function main() {
  const arg = (flag, dflt) => {
    const i = process.argv.indexOf(flag);
    return i > -1 ? process.argv[i + 1] : dflt;
  };
  const cutoff = Number(arg('--cutoff', '50'));
  if (!Number.isInteger(cutoff) || cutoff < 0) throw new Error('--cutoff must be a whole number (0 keeps all)');
  const usPath = arg('--usnews', join(RANKINGS_DIR, 'usnews-2027.csv'));
  const fbPath = arg('--forbes', join(RANKINGS_DIR, 'forbes-2027.csv'));
  for (const p of [usPath, fbPath]) {
    if (!existsSync(p)) {
      console.error(`✗ Missing ${p}. Add it as a CSV with "rank,name" columns; see data/rankings/README.md.`);
      process.exit(1);
    }
  }
  const usnews = readRanking(parseCsv(readFileSync(usPath, 'utf8')), 'usnews');
  const forbes = readRanking(parseCsv(readFileSync(fbPath, 'utf8')), 'forbes');
  const aliasPath = join(RANKINGS_DIR, 'aliases.json');
  const aliases = existsSync(aliasPath) ? readJson(aliasPath) : {};
  delete aliases._comment;
  const dataset = readJson(DATASET_PATH);
  const used = readdirSync(BATCH_DIR).map((f) => /^batch-(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => +m[1]);
  const firstBatch = used.length ? Math.max(...used) + 1 : 1;

  const { schools, warnings } = buildList({ usnews, forbes, dataset, aliases, cutoff, firstBatch });
  writeJson(OUT_PATH, {
    generated_at: new Date().toISOString().slice(0, 10),
    cutoff,
    sources: { usnews_2027: usPath.replace(ROOT + '/', ''), forbes_2027: fbPath.replace(ROOT + '/', '') },
    schools,
  });
  const todo = schools.filter((s) => s.batch);
  console.log(`Wrote data/school-list.json: ${schools.length} schools (${schools.filter((s) => s.in_cutoff).length} within top ${cutoff || 'all'}, ${schools.filter((s) => s.reference).length} reference), ${todo.length} to research in ${new Set(todo.map((s) => s.batch)).size} batches.`);
  warnings.forEach((w) => console.warn(`  ! ${w}`));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
