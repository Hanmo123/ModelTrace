import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rowsByFamily = Object.fromEntries(await Promise.all(['gpt', 'claude', 'deepseek', 'kimi', 'gemini', 'glm', 'qwen'].map(async (family) => {
  const referencePath = path.join(repository, 'data', `${family}_reference.jsonl`);
  const rows = (await readFile(referencePath, 'utf8'))
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return [family, rows];
})));

// These models were collected under the bounded-length reference policy. Raw
// provider output remains auditable; only parsed integers in [1, 355] enter the
// fingerprint, and gross count deviations must never reach a rebuilt bank.
const boundedModels = [
  { id: 'gpt-6-sol', family: 'gpt', provider: 'codex', reasoningEffort: 'low', cliVersion: '0.155.1' },
  { id: 'gpt-6-luna', family: 'gpt', provider: 'codex', reasoningEffort: 'low', cliVersion: '0.155.1' },
  { id: 'gpt-6.1-sol', family: 'gpt', provider: 'api', apiModel: 'gpt-6.1-sol', responseModel: 'gpt-6.1-sol', cleanRawNumbers: true, redactedSource: true },
  { id: 'gpt-6.1-terra', family: 'gpt', provider: 'api', apiModel: 'gpt-6.1-terra', responseModel: 'gpt-6.1-terra', cleanRawNumbers: true, redactedSource: true },
  { id: 'gpt-6.2-sol', family: 'gpt', provider: 'api', apiModel: 'gpt-6.1-sol', responseModel: 'gpt-6.1-sol', cleanRawNumbers: true, redactedSource: true, unreleased: false },
  { id: 'gpt-6.2-astra', family: 'gpt', provider: 'api', apiModel: 'gpt-6.2-astra', apiProtocol: 'responses', cleanRawNumbers: true, redactedSource: true, unreleased: false },
  { id: 'claude-opus-5-5', family: 'claude', provider: 'oaipro', responseModel: 'claude-opus-5-5', cleanRawNumbers: true },
  { id: 'claude-haiku-5-5', family: 'claude', provider: 'oaipro', responseModel: 'claude-haiku-5-5', cleanRawNumbers: true },
  { id: 'claude-fable-5', family: 'claude', provider: 'api', apiModel: 'claude-fable-5', responseModel: 'claude-fable-5', cleanRawNumbers: true, redactedSource: true },
  { id: 'claude-fable-5-1', family: 'claude', provider: 'api', apiModel: 'claude-fable-5-1', responseModel: 'claude-fable-5-1', cleanRawNumbers: true, redactedSource: true },
  { id: 'claude-fable-5-2', family: 'claude', provider: 'api', apiModel: 'claude-fable-5-2', responseModel: 'claude-fable-5-2', cleanRawNumbers: true, redactedSource: true },
  { id: 'deepseek-v4.1-flash', family: 'deepseek', provider: 'api', apiModel: 'deepseek-v4.1-flash::only=DeepSeek,nofallback', cleanRawNumbers: true, redactedSource: true },
  { id: 'deepseek-v4.1-flash-1017', family: 'deepseek', provider: 'api', apiModel: 'deepseek-flash', responseModel: 'deepseek-flash', cleanRawNumbers: true, redactedSource: true },
  { id: 'kimi-k3', family: 'kimi', provider: 'api', apiModel: 'kimi-k3::only=Moonshot AI,nofallback', cleanRawNumbers: true, redactedSource: true },
  { id: 'gemini-3.8-flash-high', family: 'gemini', provider: 'api', apiModel: 'gemini-3.8-flash-high', responseModel: 'gemini-3.8-flash-high', cleanRawNumbers: true, redactedSource: true },
  { id: 'gemini-4-hydrogen', family: 'gemini', provider: 'api', apiModel: 'gemini-4-hydrogen', responseModel: 'gemini-4-hydrogen', cleanRawNumbers: true, redactedSource: true },
  // xcm 原生响应有时省略 modelVersion，因此 argon/carbon 不强制 response_model。
  { id: 'gemini-4-argon', family: 'gemini', provider: 'api', apiModel: 'gemini-4-argon', cleanRawNumbers: true, redactedSource: true },
  { id: 'gemini-4-carbon', family: 'gemini', provider: 'api', apiModel: 'gemini-4-carbon', cleanRawNumbers: true, redactedSource: true },
  { id: 'gemini-4-neon', family: 'gemini', provider: 'api', apiModel: 'gemini-4-neon-high', responseModel: 'gemini-4-neon-high', apiProtocol: 'antigravity-cli', reasoningEffort: 'high', cliVersion: '1.5.12', agyHarness: true, cleanRawNumbers: true, redactedSource: true },
  { id: 'glm-5.3', family: 'glm', provider: 'api', apiModel: 'GLM-5.3::only=智谱,nofallback', responseModel: 'GLM-5.3::only=智谱,nofallback', cleanRawNumbers: true, redactedSource: true },
  { id: 'glm-5.3-flash', family: 'glm', provider: 'api', apiModel: 'GLM-5.3-Flash::only=智谱,nofallback', responseModel: 'GLM-5.3-Flash::only=智谱,nofallback', cleanRawNumbers: true, redactedSource: true },
  { id: 'kimi-k3.1-pro', family: 'kimi', provider: 'api', apiModel: 'Kimi-K3.1-Pro::only=Moonshot AI,nofallback', responseModel: 'Kimi-K3.1-Pro::only=Moonshot AI,nofallback', cleanRawNumbers: true, redactedSource: true },
  { id: 'deepseek-v4-pro-0813', family: 'deepseek', provider: 'api', apiModel: 'DeepSeek-V4-Pro-0813::only=DeepSeek,nofallback', responseModel: 'DeepSeek-V4-Pro-0813::only=DeepSeek,nofallback', cleanRawNumbers: true, redactedSource: true },
  { id: 'qwen4-max', family: 'qwen', provider: 'api', apiModel: 'qwen4-max', cleanRawNumbers: true, redactedSource: true },
  { id: 'qwen3.8-max-0902', family: 'qwen', provider: 'api', apiModel: 'qwen3.8-max-0902', cleanRawNumbers: true, redactedSource: true },
];

function parseNumbers(text) {
  const runs = [];
  let current = [];
  let previousEnd = 0;
  for (const match of String(text).matchAll(/\d+/gu)) {
    const separator = String(text).slice(previousEnd, match.index);
    if (current.length && /\p{L}/u.test(separator)) {
      runs.push(current);
      current = [];
    }
    const value = Number(match[0]);
    if (value >= 1 && value <= 355) current.push(value);
    previousEnd = match.index + match[0].length;
  }
  if (current.length) runs.push(current);
  return runs.reduce((longest, run) => run.length > longest.length ? run : longest, []);
}

const summary = {};
for (const spec of boundedModels) {
  const selected = rowsByFamily[spec.family].filter((row) => row.source === spec.id);
  assert.equal(selected.length, 36, `${spec.id} must have 36 reference rows`);
  assert.equal(new Set(selected.map((row) => row.row_id)).size, 36, `${spec.id} row IDs must be unique`);
  assert.equal(new Set(selected.map((row) => row.challenge_id)).size, 36, `${spec.id} challenges must be unique`);
  const conditions = new Map();
  const outputHashes = new Set();
  let minimumRatio = Infinity;
  let maximumRatio = -Infinity;
  for (const row of selected) {
    assert.equal(row.strict_valid, true, `${row.row_id} is not strict-valid`);
    assert.equal(row.pattern_valid, true, `${row.row_id} contains a rejected rule pattern`);
    assert.equal(row.provider, spec.provider, `${row.row_id} provider changed`);
    if (spec.reasoningEffort) assert.equal(row.reasoning_effort, spec.reasoningEffort, `${row.row_id} reasoning effort changed`);
    if (spec.cliVersion) assert.equal(row.cli_version, spec.cliVersion, `${row.row_id} CLI version changed`);
    if (spec.responseModel) assert.equal(row.response_model, spec.responseModel, `${row.row_id} response model changed`);
    if (spec.apiModel) assert.equal(row.api_model, spec.apiModel, `${row.row_id} request model changed`);
    if (spec.apiProtocol) assert.equal(row.api_protocol, spec.apiProtocol, `${row.row_id} API protocol changed`);
    if (spec.agyHarness) {
      assert.equal(row.tool_calls, 0, `${row.row_id} used tools`);
      assert.equal(row.finish_reason, 'stop', `${row.row_id} was not complete`);
      assert.equal(row.harness_system_prompt, true, `${row.row_id} has no harness disclosure`);
      assert.equal(row.native_system_message, false, `${row.row_id} incorrectly claims native system transport`);
      assert.equal(row.system_prompt_transport, row.system_prompt ? 'agy-workspace-rule' : null, `${row.row_id} system prefix transport changed`);
    }
    if (spec.redactedSource) {
      assert.equal(row.api_base_url, null, `${row.row_id} contains a private endpoint`);
      assert.equal(row.source_redacted, true, `${row.row_id} source is not marked as redacted`);
    }
    if (spec.unreleased !== undefined)
      assert.equal(row.unreleased, spec.unreleased ? true : undefined, `${row.row_id} release status changed`);
    const numbers = parseNumbers(row.text);
    assert.equal(numbers.length, row.parsed_count, `${row.row_id} parsed_count is stale`);
    if (spec.cleanRawNumbers) {
      const raw = [...row.text.matchAll(/\d+/gu)].map((match) => Number(match[0]));
      assert.equal(raw.length, numbers.length, `${row.row_id} contains extraneous numbers`);
      assert.ok(raw.every((value) => value >= 1 && value <= 355), `${row.row_id} contains an out-of-range number`);
    }
    const ratio = numbers.length / row.requested_count;
    assert.ok(ratio >= 0.8 && ratio <= 1.2, `${row.row_id} count ratio ${ratio} is outside [0.8, 1.2]`);
    minimumRatio = Math.min(minimumRatio, ratio);
    maximumRatio = Math.max(maximumRatio, ratio);
    conditions.set(row.condition_id, (conditions.get(row.condition_id) ?? 0) + 1);
    const digest = createHash('sha256').update(row.text).digest('hex');
    assert.ok(!outputHashes.has(digest), `${row.row_id} duplicates another ${spec.id} output`);
    outputHashes.add(digest);
  }
  assert.equal(conditions.size, 12, `${spec.id} must cover 12 environments`);
  assert.deepEqual([...conditions.values()].sort((a, b) => a - b), Array(12).fill(3), `${spec.id} must have three rows per environment`);
  summary[spec.id] = { rows: selected.length, minimumRatio, maximumRatio };
}

process.stdout.write(JSON.stringify({ valid: true, policy: 'parsed/requested in [0.8, 1.2]', models: summary }) + '\n');
