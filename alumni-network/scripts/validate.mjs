#!/usr/bin/env node
/*
 * Validates public/data/schools.json (or the files given as arguments)
 * against schema/schools.schema.json and scoring.validate().
 *
 *   npm run validate                                 the published dataset
 *   npm run validate -- data/batches/batch-02.json   a raw batch (auto-detected)
 *
 * Exits 1 on any error so `npm run build` fails the deploy.
 */
import { relative, resolve } from 'node:path';
import { DATASET_PATH, ROOT, S, checkData, detectKind, readJson } from './lib.mjs';

const files = process.argv.slice(2).map((f) => resolve(f));
if (!files.length) files.push(DATASET_PATH);

let failed = false;
for (const file of files) {
  const name = relative(ROOT, file) || file;
  let obj;
  try {
    obj = readJson(file);
  } catch (e) {
    console.error(`✗ ${name}: ${e.message}`);
    failed = true;
    continue;
  }
  const kind = detectKind(obj, file === DATASET_PATH);
  const errors = checkData(obj, kind);
  if (errors.length) {
    failed = true;
    console.error(`✗ ${name} (${kind}): ${errors.length} problem${errors.length === 1 ? '' : 's'}`);
    errors.forEach((e) => console.error(`  - ${e}`));
    continue;
  }
  let summary = `${obj.schools.length} schools`;
  if (kind === 'dataset') {
    const rows = S.rankAll(obj);
    summary += `, ${rows.filter((r) => r.result.ranked).length} ranked`;
  }
  console.log(`✓ ${name} (${kind}): ${summary}`);
}
process.exit(failed ? 1 : 0);
