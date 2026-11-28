// Ensure every shipped client consumes the same complete upstream fingerprint bank.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { analyzeGlobalOutputs } from "../app/lib/fingerprint.ts";
import { BANK_ENCODINGS, decodeBank, packBank, parseBankManifest } from "../app/lib/bank-format.ts";

const root = new URL("../../", import.meta.url);
const paths = [
  "data/unified_bank.json",
  "static/data/unified_bank.json",
  "codex-plugin/modeltrace-guard/assets/unified_bank.json",
];
const copies = await Promise.all(paths.map(path => readFile(new URL(path, root))));
const bank = JSON.parse(copies[0]);
const provenance = JSON.parse(await readFile(new URL("codex-plugin/modeltrace-guard/assets/provenance.json", root), "utf8"));
const enrolledModels = await Promise.all([
  { id: "gpt-6.1-sol", family: "gpt" },
  { id: "gpt-6.1-terra", family: "gpt" },
  { id: "gpt-6.2-sol", family: "gpt", unreleased: false },
  { id: "gpt-6.2-astra", family: "gpt", unreleased: false },
  { id: "claude-sonnet-5-5", family: "claude" },
  { id: "claude-haiku-5-5", family: "claude" },
  { id: "claude-fable-5", family: "claude" },
  { id: "claude-fable-5-1", family: "claude" },
  { id: "claude-fable-5-2", family: "claude" },
  { id: "deepseek-v4.1-flash", family: "deepseek" },
  { id: "deepseek-v4.1-flash-1017", family: "deepseek" },
  { id: "kimi-k3", family: "kimi" },
  { id: "gemini-3.8-flash-high", family: "gemini" },
  { id: "gemini-4-hydrogen", family: "gemini" },
  { id: "gemini-4-argon", family: "gemini" },
  { id: "gemini-4-carbon", family: "gemini" },
  { id: "gemini-4-neon", family: "gemini" },
  { id: "glm-5.3", family: "glm" },
  { id: "glm-5.3-flash", family: "glm" },
  { id: "kimi-k3.1-pro", family: "kimi" },
  { id: "deepseek-v4-pro-0813", family: "deepseek" },
  { id: "qwen4-max", family: "qwen" },
  { id: "qwen3.8-max-0902", family: "qwen" },
].map(async model => ({
  ...model,
  references: (await readFile(new URL(`data/${model.family}_reference.jsonl`, root), "utf8"))
    .trim().split("\n").map(line => JSON.parse(line)),
})));

const { manifest: metadata, buffer } = packBank(bank);
const manifest = { ...metadata, vectors: `bank-${createHash('sha256').update(Buffer.from(buffer)).digest('hex')}.bin` };

function assertVector(vector, length) {
  assert.equal(vector.length, length);
  assert(vector.every(Number.isFinite), "Fingerprint vectors must contain only finite values");
}

test("Legacy page and Guard ship byte-identical copies of the source used by Python, Nuxt and TUI", () => {
  for (let i = 1; i < copies.length; i++) {
    assert(copies[0].equals(copies[i]), `${paths[i]} is out of sync`);
  }
  assert.equal(createHash("sha256").update(copies[0]).digest("hex"), provenance.bankSha256);
  assert.equal(bank.models.length, provenance.modelCount);
  assert.equal(bank.built_at, provenance.bankBuiltAt);
});

test("enrolled model samples and model order are included", () => {
  for (const { id, family, references, unreleased } of enrolledModels) {
    const model = bank.models.find(model => model.id === id);
    assert(model, `Missing ${id} fingerprints`);
    const samples = references.filter(row => row.model_id === id);
    assert.equal(samples.length, 36);
    assert.equal(model.response_count, samples.length);
    assert.equal(model.family, family);
    if (unreleased !== undefined) {
      const expected = unreleased ? true : undefined;
      assert.equal(model.unreleased, expected, `${id} release status changed`);
      assert(samples.every(row => row.unreleased === expected));
    }
    assert(samples.every(row => row.strict_valid && row.text));
    assert.equal(Object.keys(model.conditions).length, 12);
    assert(Object.values(model.conditions).every(count => count === 3));
  }
  assert.equal(new Set(bank.models.map(model => model.id)).size, bank.models.length);
  assert.deepEqual(bank.robust.model_order, bank.models.map(model => model.id));
});

test("all refitted centroids, environments and calibration match the model count", () => {
  for (const model of bank.models) {
    assertVector(model.counts, 355);
    assert(model.counts.every(count => Number.isInteger(count) && count >= 0));
  }
  for (const [name, dimensions] of [["hellinger", 355], ["ordered_blocks", 74]]) {
    const artifact = bank.robust[name];
    assertVector(artifact.feature_mean, dimensions);
    assertVector(artifact.feature_scale, dimensions);
    assert(artifact.feature_scale.every(scale => scale > 0));
    for (const vector of artifact.nuisance_basis) assertVector(vector, dimensions);
    for (const centroids of [artifact.centroids, ...(artifact.environment_centroids || [])]) {
      assert.equal(centroids.length, bank.models.length);
      for (const vector of centroids) assertVector(vector, dimensions);
    }
  }
  for (const count of [1, 2, 3]) {
    const calibration = bank.calibration[String(count)];
    assert(Number.isFinite(calibration.beta) && calibration.beta > 0);
    assert(calibration.cv_accuracy >= 0 && calibration.cv_accuracy <= 1);
  }
});

test("web vector bank preserves metadata, every vector and count without quantization", () => {
  const decoded = decodeBank(parseBankManifest(JSON.parse(JSON.stringify(manifest))), buffer);
  assert.equal(decoded.built_at, bank.built_at);
  assert.deepEqual(decoded.calibration, bank.calibration);
  for (const [i, model] of decoded.models.entries()) {
    assert.equal(model.id, bank.models[i].id);
    assert.equal(model.unreleased, bank.models[i].unreleased);
    assert(model.counts instanceof Uint16Array);
    assert.deepEqual(Array.from(model.counts), bank.models[i].counts);
  }
  for (const name of ['hellinger', 'ordered_blocks']) {
    const artifact = decoded.robust[name];
    assert(artifact.feature_mean instanceof Float64Array);
    assert.deepEqual(Array.from(artifact.feature_mean), bank.robust[name].feature_mean);
    assert.deepEqual(Array.from(artifact.feature_scale), bank.robust[name].feature_scale);
    assert.deepEqual(artifact.nuisance_basis.map(v => Array.from(v)), bank.robust[name].nuisance_basis);
    assert.deepEqual(artifact.centroids.map(v => Array.from(v)), bank.robust[name].centroids);
    assert.deepEqual(artifact.environment_centroids?.map(v => v.map(c => Array.from(c))), bank.robust[name].environment_centroids);
    assert.equal(artifact.weight, bank.robust[name].weight);
  }
  for (const { id, references } of enrolledModels) {
    const outputs = references.filter(row => row.model_id === id).slice(0, 3)
      .map(row => ({ text: row.text, expected_count: row.requested_count }));
    for (let n = 1; n <= 3; n++) {
      assert.deepEqual(analyzeGlobalOutputs(outputs.slice(0, n), decoded), analyzeGlobalOutputs(outputs.slice(0, n), bank), `${id} / ${n} answers`);
    }
  }
});

test("web vector bank rejects malformed manifests and truncated or non-finite vectors", () => {
  for (const overrides of [
    { schema: 'unsupported' }, { vectors: '../vectors.bin' }, { byteLength: 1 },
    { models: [] }, { hellinger: null }, { calibration: {} },
  ]) assert.throws(() => parseBankManifest({ ...manifest, ...overrides }), /指纹库格式/);
  assert.throws(() => decodeBank(manifest, buffer.slice(0, -1)), /指纹库格式/);
  const invalid = buffer.slice(0);
  new DataView(invalid).setFloat64(0, Infinity, true);
  assert.throws(() => decodeBank(manifest, invalid), /指纹库格式/);
});

test("experimental formats preserve exact counts and bounded vector reconstruction error", () => {
  for (const codec of BANK_ENCODINGS.slice(1)) {
    const { manifest: metadata, buffer: encoded } = packBank(bank, codec);
    const layout = parseBankManifest({ ...metadata, vectors: manifest.vectors });
    const decoded = decodeBank(layout, encoded);
    assert(encoded.byteLength < buffer.byteLength);
    if (codec === 'float32') {
      const vector = decoded.robust.hellinger.feature_mean;
      assert(vector instanceof Float32Array);
      if (new Uint8Array(new Uint16Array([1]).buffer)[0] === 1)
        assert.equal(vector.buffer, encoded);
    }
    assert.deepEqual(decoded.calibration, bank.calibration);
    for (const [i, model] of decoded.models.entries()) {
      assert.equal(model.id, bank.models[i].id);
      assert.equal(model.unreleased, bank.models[i].unreleased);
      assert.deepEqual(Array.from(model.counts), bank.models[i].counts);
    }
    for (const key of ['hellinger', 'ordered_blocks']) {
      const actual = decoded.robust[key];
      const source = bank.robust[key];
      assert.deepEqual(Array.from(actual.feature_mean), source.feature_mean.map(Math.fround));
      assert.deepEqual(Array.from(actual.feature_scale), source.feature_scale.map(Math.fround));
      const check = (a, s, encoding) => {
        const limit = { int16: 32767, int8: 127, int4: 7 }[encoding];
        if (!limit) return assert.deepEqual(Array.from(a), s.map(Math.fround));
        const step = Math.fround(Math.max(...s.map(Math.abs)) / limit);
        assert.equal(a.length, s.length);
        assert(a.every((value, i) => Math.abs(value - s[i]) <= step / 2 + 1e-7));
      };
      actual.nuisance_basis.forEach((v, i) => check(v, source.nuisance_basis[i], codec === 'int8-env' ? 'int16' : codec));
      actual.centroids.forEach((v, i) => check(v, source.centroids[i], codec === 'int8-env' ? 'int16' : codec));
      actual.environment_centroids?.forEach((set, i) => set.forEach((v, j) =>
        check(v, source.environment_centroids[i][j], codec === 'int8-env' ? 'int8' : codec)));
    }
    if (codec !== 'float32') {
      const invalid = encoded.slice(0);
      // After Hellinger mean and scale comes the first quantized vector's scale.
      new DataView(invalid).setFloat32(2 * 355 * 4, 0, true);
      assert.throws(() => decodeBank(layout, invalid), /指纹库格式/);
    }
  }
});

test("quantized formats widen counts rather than clipping to uint8", () => {
  const wide = structuredClone(bank);
  wide.models[0].counts[0] = 256;
  const { manifest: metadata, buffer: encoded } = packBank(wide, 'int4');
  assert.equal(metadata.countBytes, 2);
  const decoded = decodeBank(parseBankManifest({ ...metadata, vectors: manifest.vectors }), encoded);
  assert.equal(decoded.models[0].counts[0], 256);
});

test("browser attribution recognizes the enrolled models", () => {
  for (const { id, family, references, unreleased } of enrolledModels) {
    const samples = references.filter(row => row.model_id === id).slice(0, 3);
    const result = analyzeGlobalOutputs(samples.map(row => ({text: row.text, expected_count: row.requested_count})), bank);
    assert.equal(result.prediction, id);
    assert.equal(result.family_prediction, family);
    assert.equal(result.used_outputs, 3);
    if (unreleased !== undefined)
      assert.equal(result.results.find(model => model.model === id).unreleased, unreleased ? true : undefined);
    assert.equal(result.results.length, bank.models.length);
    assert(result.results.every(model => Number.isFinite(model.probability)));
    assert(Math.abs(result.results.reduce((sum, model) => sum + model.probability, 0) - 1) < 1e-12);
  }
});
