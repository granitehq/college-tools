#!/usr/bin/env node
/*
 * Merges data/batches/*.json into public/data/schools.json by school id.
 * A school in a later batch replaces the same id from the dataset or an
 * earlier batch. The dataset's method is never changed by a batch.
 *
 *   npm run merge               write the merged dataset
 *   npm run merge -- --dry-run  report what would change, write nothing
 *
 * Every batch is validated first; any invalid batch stops the merge.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BATCH_DIR, DATASET_PATH, checkData, readJson, writeJson } from './lib.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Pure merge used by the script and the tests.
 * @param {object} base dataset (schema_version 1)
 * @param {{name: string, data: object}[]} batches in merge order
 * @param {string} today YYYY-MM-DD stamp for updated_at when anything changed
 * @returns {{data: object, added: string[], updated: string[], unchanged: string[]}}
 */
export function mergeBatches(base, batches, today) {
  const byId = new Map(base.schools.map((s) => [s.id, s]));
  const added = [];
  const updated = [];
  const unchanged = [];
  for (const batch of batches) {
    for (const school of batch.data.schools) {
      const current = byId.get(school.id);
      if (!current) added.push(school.id);
      else if (same(current, school)) unchanged.push(school.id);
      else updated.push(school.id);
      byId.set(school.id, school);
    }
  }
  const changed = added.length + updated.length > 0;
  const data = { ...base, updated_at: changed ? today : base.updated_at, schools: Array.from(byId.values()) };
  return { data, added, updated, unchanged };
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const base = readJson(DATASET_PATH);
  const baseErrors = checkData(base, 'dataset');
  if (baseErrors.length) {
    console.error('✗ public/data/schools.json is invalid; fix it before merging:');
    baseErrors.forEach((e) => console.error(`  - ${e}`));
    process.exit(1);
  }

  const names = readdirSync(BATCH_DIR).filter((f) => /\.json$/.test(f)).sort();
  const batches = [];
  let bad = false;
  for (const name of names) {
    let data;
    try {
      data = readJson(join(BATCH_DIR, name));
    } catch (e) {
      console.error(`✗ ${name}: ${e.message}`);
      bad = true;
      continue;
    }
    const errors = checkData(data, 'batch');
    if (errors.length) {
      console.error(`✗ ${name}:`);
      errors.forEach((e) => console.error(`  - ${e}`));
      bad = true;
      continue;
    }
    batches.push({ name, data });
  }
  if (bad) {
    console.error('Merge stopped: fix the batches above. Nothing was written.');
    process.exit(1);
  }

  const today = new Date().toISOString().slice(0, 10);
  const res = mergeBatches(base, batches, today);
  console.log(`${batches.length} batch file${batches.length === 1 ? '' : 's'}: ${res.added.length} added, ${res.updated.length} updated, ${res.unchanged.length} unchanged.`);
  if (res.added.length) console.log(`  added: ${res.added.join(', ')}`);
  if (res.updated.length) console.log(`  updated: ${res.updated.join(', ')}`);
  if (!res.added.length && !res.updated.length) {
    console.log('No changes; public/data/schools.json left as is.');
    return;
  }
  if (dryRun) {
    console.log('Dry run: nothing written.');
    return;
  }
  writeJson(DATASET_PATH, res.data);
  console.log('Wrote public/data/schools.json. Next: npm run validate, then review the diff.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
