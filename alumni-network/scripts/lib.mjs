/* Shared helpers for the data scripts and tests. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATASET_PATH = join(ROOT, 'public', 'data', 'schools.json');
export const BATCH_DIR = join(ROOT, 'data', 'batches');
export const SCHEMA_PATH = join(ROOT, 'schema', 'schools.schema.json');

const require = createRequire(import.meta.url);
/** The browser's scoring module (UMD), loaded unchanged. */
export const S = require(join(ROOT, 'public', 'scoring.js'));

export const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const writeJson = (path, obj) => writeFileSync(path, JSON.stringify(obj, null, 2) + '\n');

let validators = null;
function getValidators() {
  if (validators) return validators;
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const schema = readJson(SCHEMA_PATH);
  ajv.addSchema(schema);
  validators = {
    dataset: ajv.getSchema(schema.$id),
    batch: ajv.getSchema(`${schema.$id}#/$defs/batch`),
  };
  return validators;
}

function describeSchool(obj, instancePath) {
  const m = /^\/schools\/(\d+)/.exec(instancePath);
  if (!m) return instancePath || '(top level)';
  const school = obj.schools && obj.schools[+m[1]];
  const id = school && typeof school.id === 'string' ? school.id : `#${+m[1] + 1}`;
  return `school "${id}"${instancePath.slice(m[0].length) || ''}`;
}

/**
 * Checks a dataset (kind "dataset") or a raw batch file (kind "batch") against
 * the JSON Schema and against scoring.validate(), which the browser also runs
 * on import. Returns a list of readable error strings; empty means valid.
 */
/**
 * Which schema a JSON file is checked against. The published dataset is always
 * a dataset, so a missing `method` is reported as such instead of as a pile of
 * batch-schema errors. Other files are auto-detected.
 * @param {object} obj - Parsed JSON
 * @param {boolean} isPublished - True for the default published dataset path
 * @returns {'dataset'|'batch'} Schema kind
 */
export function detectKind(obj, isPublished) {
  if (isPublished) return 'dataset';
  return obj && obj.method ? 'dataset' : 'batch';
}

export function checkData(obj, kind = 'dataset') {
  const validate = getValidators()[kind];
  if (!validate) throw new Error(`Unknown kind: ${kind}`);
  const errors = [];
  if (!validate(obj)) {
    validate.errors.forEach((e) => {
      const extra = e.keyword === 'additionalProperties' ? ` (${e.params.additionalProperty})` : '';
      errors.push(`schema: ${describeSchool(obj, e.instancePath)} ${e.message}${extra}`);
    });
  }
  S.validate(obj).forEach((e) => errors.push(`scoring.validate: ${e}`));
  return errors;
}
