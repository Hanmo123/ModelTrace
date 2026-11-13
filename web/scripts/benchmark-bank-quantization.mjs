// Offline benchmark: replay the full bank and test held-out challenge IDs.
// Run from any directory: node web/scripts/benchmark-bank-quantization.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BANK_ENCODINGS, decodeBank, packBank, parseBankManifest } from '../app/lib/bank-format.ts';
import { analyzeGlobalOutputs } from '../app/lib/fingerprint.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const data = new URL('../../data/', import.meta.url);
const bank = JSON.parse(readFileSync(new URL('unified_bank.json', data), 'utf8'));
const modelIds = new Set(bank.models.map(model => model.id));
const rows = readdirSync(data).filter(name => name.endsWith('_reference.jsonl'))
  .flatMap(name => readFileSync(new URL(name, data), 'utf8').split('\n').filter(line => line.trim()).map(JSON.parse))
  .filter(row => row.strict_valid && modelIds.has(row.source));
const cases = new Map();
for (const row of rows) {
  const key = JSON.stringify([row.source, row.condition_id]);
  const group = cases.get(key) ?? [];
  group.push(row);
  cases.set(key, group);
}
const byFold = new Map();
for (const group of cases.values()) {
  group.sort((a, b) => a.challenge_id.localeCompare(b.challenge_id));
  const add = (selection, start) => {
    if (selection.length) {
      const key = selection.map(row => row.challenge_id).join(',');
      const fold = byFold.get(key) ?? [];
      fold.push({
        truth: selection[0].source,
        outputs: selection.map(row => ({ text: row.text, expected_count: row.requested_count })),
      });
      byFold.set(key, fold);
    }
    if (selection.length === 3) return;
    for (let i = start; i < group.length; i++) add([...selection, group[i]], i + 1);
  };
  add([], 0);
}

// Same held-out challenge grouping as the calibration pipeline. Fit each fold once,
// then score it with the same JS path, beta, and test cases for each encoding.
const fit = `
import json, sys
from pathlib import Path
from bank_builder import fit_robust_artifacts, read_rows
bank = json.load(open('data/unified_bank.json', encoding='utf-8'))
ids = [model['id'] for model in bank['models']]
rows = [row for path in Path('data').glob('*_reference.jsonl') for row in read_rows(path) if row['source'] in ids]
for fold in json.load(sys.stdin):
    held = set(fold.split(','))
    train = [row for row in rows if row['challenge_id'] not in held]
    robust = fit_robust_artifacts(train, ids)
    print(json.dumps([fold, robust], separators=(',', ':'), allow_nan=False))
`;
const fitted = execFileSync(process.env.MODELTRACE_PYTHON || 'python3', ['-c', fit], {
  cwd: root, input: JSON.stringify([...byFold.keys()]), encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  env: { ...process.env, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
});

const variants = BANK_ENCODINGS.filter(codec => codec !== 'float64');
const placeholder = `bank-${'0'.repeat(64)}.bin`;
function evaluate(entries) {
  const summaries = Object.fromEntries(variants.map(codec => [codec, {
    top1Changes: 0, top3SetChanges: 0, top3OrderChanges: 0, stop99Flips: 0,
    stop99FlipsByAnswers: [0, 0, 0], firstOrSecondStop99Flips: 0,
    correctByAnswers: [0, 0, 0], changesByAnswers: [0, 0, 0], probabilityErrors: [], maxCandidateError: 0,
  }]));
  const totals = [0, 0, 0];
  const baselineCorrect = [0, 0, 0];
  for (const [source, cases] of entries) {
    const baseline = cases.map(({ outputs, truth }) => {
      const index = outputs.length - 1;
      totals[index]++;
      const result = analyzeGlobalOutputs(outputs, source);
      if (result.prediction === truth) baselineCorrect[index]++;
      return result;
    });
    for (const codec of variants) {
      const { manifest, buffer } = packBank(source, codec);
      const decoded = decodeBank(parseBankManifest({ ...manifest, vectors: placeholder }), buffer);
      const summary = summaries[codec];
      for (const [i, { truth, outputs }] of cases.entries()) {
        const old = baseline[i];
        const next = analyzeGlobalOutputs(outputs, decoded);
        const index = outputs.length - 1;
        if (next.prediction === truth) summary.correctByAnswers[index]++;
        if (old.prediction !== next.prediction) {
          summary.top1Changes++;
          summary.changesByAnswers[index]++;
        }
        const top = next.results.slice(0, 3).map(item => item.model);
        const oldTop = old.results.slice(0, 3).map(item => item.model);
        if (top.some((id, j) => id !== oldTop[j])) summary.top3OrderChanges++;
        if (top.some(id => !oldTop.includes(id))) summary.top3SetChanges++;
        if ((old.probability >= 0.99) !== (next.probability >= 0.99)) {
          summary.stop99Flips++;
          summary.stop99FlipsByAnswers[index]++;
          if (index < 2) summary.firstOrSecondStop99Flips++;
        }
        const nextProbabilities = new Map(next.results.map(item => [item.model, item.probability]));
        summary.probabilityErrors.push(Math.abs(nextProbabilities.get(old.prediction) - old.probability));
        for (const item of old.results) {
          summary.maxCandidateError = Math.max(summary.maxCandidateError, Math.abs(nextProbabilities.get(item.model) - item.probability));
        }
      }
    }
  }
  for (const summary of Object.values(summaries)) {
    const errors = summary.probabilityErrors.sort((a, b) => a - b);
    summary.p95BaselineWinnerError = errors[Math.ceil(errors.length * 0.95) - 1];
    summary.maxBaselineWinnerError = errors.at(-1);
    delete summary.probabilityErrors;
  }
  return { totals, baselineCorrect, variants: summaries };
}

const sizes = Object.fromEntries(BANK_ENCODINGS.map(codec => {
  const { manifest, buffer } = packBank(bank, codec);
  const metadataBytes = Buffer.byteLength(JSON.stringify({ ...manifest, vectors: placeholder }));
  return [codec, { vectorBytes: buffer.byteLength, metadataBytes, totalBytes: buffer.byteLength + metadataBytes }];
}));
const replay = evaluate([[bank, [...byFold.values()].flat()]]);
const heldOut = evaluate(function* () {
  for (const line of fitted.trim().split('\n')) {
    const [fold, robust] = JSON.parse(line);
    yield [{ ...bank, robust }, byFold.get(fold)];
  }
}());
console.log(JSON.stringify({ sizes, replay, heldOut }, null, 2));
