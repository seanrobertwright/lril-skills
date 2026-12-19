#!/usr/bin/env node
/**
 * feature-tracking check-plan: load a tracking plan and check it exactly as `analyse` does, without
 * reading any run files. Used after editing the plan, such as in instrument mode.
 *
 *     node check-plan.mjs <plan file>
 *
 * On a valid plan it prints "Plan OK" and one line per feature (its `added`, its tier or its
 * `retired` version, its former ids, and its events with their former names) and exits 0. On a
 * malformed plan it prints every problem to stderr and exits 2, as `analyse` would.
 * Exit codes: 0 valid, 1 failure, 2 bad arguments, a bad plan or a Node without type stripping.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { InputError } from './lib/args.mjs';
import { loadPlan, requireTypeStripping } from './lib/plan.mjs';

export const USAGE = 'usage: node check-plan.mjs <plan file>';

/** The plan file named in `argv`, resolved. It must be the only argument, exist and be a file. */
export function parseCheckArgs(argv) {
  let file;
  for (const arg of argv) {
    if (arg.startsWith('--')) throw new InputError(`unknown argument "${arg}"\n${USAGE}`);
    if (file !== undefined) throw new InputError(`unexpected argument "${arg}"\n${USAGE}`);
    file = arg;
  }
  if (file === undefined) throw new InputError(`plan file is required\n${USAGE}`);
  if (file.trim() === '') throw new InputError(`plan file must not be empty\n${USAGE}`);
  const resolved = path.resolve(file);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw new InputError(`plan file does not exist: ${resolved}`);
    throw err;
  }
  if (!stat.isFile()) throw new InputError(`plan file is not a file: ${resolved}`);
  return resolved;
}

function featureLine(feature, raw) {
  const facts = [`added ${feature.added}`];
  if (feature.retired !== null) facts.push(`retired ${feature.retired}`);
  else facts.push(feature.success.tier);
  if (feature.formerly.length > 0) facts.push(`formerly ${feature.formerly.join(', ')}`);
  const events = feature.events.map((event) => {
    const formerly = raw[feature.id].events[event].formerly ?? [];
    return formerly.length > 0 ? `${event} (formerly ${[...new Set(formerly)].join(', ')})` : event;
  });
  return `- ${feature.id} (${facts.join(', ')}): ${events.join(', ')}`;
}

/** Check the plan named in `argv`. Returns the summary text, or throws an InputError. */
export async function main(argv) {
  requireTypeStripping('check-plan');
  const file = parseCheckArgs(argv);
  const plan = await loadPlan(file);
  // loadPlan has just imported and checked this module, so the import is cached and the plan valid.
  const raw = (await import(pathToFileURL(file).href)).plan;
  const retired = plan.features.filter((f) => f.retired !== null).length;
  const total = plan.features.length;
  const lines = [
    `Plan OK: ${total} feature${total === 1 ? '' : 's'} (${total - retired} live, ${retired} retired)`,
    ...plan.features.map((f) => featureLine(f, raw)),
  ];
  return lines.join('\n');
}

const isCli = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isCli) {
  try {
    process.stdout.write(`${await main(process.argv.slice(2))}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof InputError ? err.message : `feature-tracking check-plan failed: ${err.message}`}\n`);
    process.exitCode = err instanceof InputError ? 2 : 1;
  }
}
