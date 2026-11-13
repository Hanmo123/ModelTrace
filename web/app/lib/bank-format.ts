import { DIMENSION, type BankModel, type RobustArtifact, type UnifiedBank } from './fingerprint.ts'

const SCHEMA = 'modeltrace-vector-bank-v1'
const ORDERED_DIMENSION = 74
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

type ModelMetadata = Omit<BankModel, 'counts'>
interface ArtifactLayout {
  rank: number
  environments: number
  weight?: number
}

export interface BankManifest {
  schema: typeof SCHEMA
  bankSchema: string
  built_at: string
  method: UnifiedBank['method']
  models: ModelMetadata[]
  calibration: UnifiedBank['calibration']
  hellinger: ArtifactLayout
  ordered_blocks?: ArtifactLayout
  byteLength: number
  vectors: string
}

function assert(condition: unknown): asserts condition {
  if (!condition) throw new Error('指纹库格式不正确，请刷新页面后重试。')
}

function artifacts(manifest: Pick<BankManifest, 'hellinger' | 'ordered_blocks'>) {
  return [
    { key: 'hellinger' as const, layout: manifest.hellinger, dimension: DIMENSION },
    ...(manifest.ordered_blocks ? [
      { key: 'ordered_blocks' as const, layout: manifest.ordered_blocks, dimension: ORDERED_DIMENSION },
    ] : []),
  ]
}

// v1 little-endian layout: mean, scale, basis, model centroids, environment
// centroids (environment-major), all Float64; then all model counts as Uint16.
function byteLength(manifest: Pick<BankManifest, 'models' | 'hellinger' | 'ordered_blocks'>) {
  const models = manifest.models.length
  return artifacts(manifest).reduce((size, { layout, dimension }) =>
    size + (2 + layout.rank + models * (1 + layout.environments)) * dimension * 8,
  models * DIMENSION * 2)
}

function artifactLayout(artifact: RobustArtifact): ArtifactLayout {
  return {
    rank: artifact.nuisance_basis.length,
    environments: artifact.environment_centroids?.length ?? 0,
    ...(artifact.weight === undefined ? {} : { weight: artifact.weight }),
  }
}

export function packBank(bank: UnifiedBank) {
  const manifest: Omit<BankManifest, 'vectors'> = {
    schema: SCHEMA,
    bankSchema: bank.schema,
    built_at: bank.built_at,
    method: bank.method,
    models: bank.models.map(({ id, display_name, family, family_name, response_count, unreleased }) => ({
      id, display_name, family, family_name, response_count, unreleased,
    })),
    calibration: bank.calibration,
    hellinger: artifactLayout(bank.robust.hellinger),
    ...(bank.robust.ordered_blocks ? { ordered_blocks: artifactLayout(bank.robust.ordered_blocks) } : {}),
    byteLength: 0,
  }
  manifest.byteLength = byteLength(manifest)
  const buffer = new ArrayBuffer(manifest.byteLength)
  const view = new DataView(buffer)
  let offset = 0

  function writeVector(vector: ArrayLike<number>, dimension: number) {
    assert(vector.length === dimension)
    for (let i = 0; i < dimension; i++) {
      const value = vector[i]!
      assert(Number.isFinite(value))
      view.setFloat64(offset, value, true)
      offset += 8
    }
  }

  for (const { key, dimension } of artifacts(manifest)) {
    const artifact = bank.robust[key]!
    assert(artifact.centroids.length === bank.models.length)
    writeVector(artifact.feature_mean, dimension)
    writeVector(artifact.feature_scale, dimension)
    for (const vector of [...artifact.nuisance_basis, ...artifact.centroids]) writeVector(vector, dimension)
    for (const environment of artifact.environment_centroids ?? []) {
      assert(environment.length === bank.models.length)
      for (const vector of environment) writeVector(vector, dimension)
    }
  }
  for (const model of bank.models) {
    assert(model.counts.length === DIMENSION)
    for (const count of model.counts) {
      assert(Number.isInteger(count) && count >= 0 && count <= 65535)
      view.setUint16(offset, count, true)
      offset += 2
    }
  }
  assert(offset === buffer.byteLength)
  return { manifest, buffer }
}

export function parseBankManifest(input: unknown): BankManifest {
  const manifest = input as BankManifest | null
  assert(manifest?.schema === SCHEMA && manifest.bankSchema === 'robust-number-fingerprint-bank')
  assert(typeof manifest.built_at === 'string')
  assert(typeof manifest.method === 'string' || typeof manifest.method?.name === 'string')
  assert(typeof manifest.vectors === 'string' && /^bank-[a-f0-9]{64}\.bin$/.test(manifest.vectors))
  assert(Array.isArray(manifest.models) && manifest.models.length > 0)
  for (const model of manifest.models) {
    assert(model && typeof model.id === 'string' && model.id && typeof model.display_name === 'string')
    assert(Number.isSafeInteger(model.response_count) && model.response_count > 0)
    assert(model.family === undefined || typeof model.family === 'string')
    assert(model.family_name === undefined || typeof model.family_name === 'string')
    assert(model.unreleased === undefined || typeof model.unreleased === 'boolean')
  }
  assert(new Set(manifest.models.map(({ id }) => id)).size === manifest.models.length)
  for (const { layout, key, dimension } of artifacts(manifest)) {
    assert(layout && Number.isSafeInteger(layout.rank) && layout.rank >= 0 && layout.rank <= dimension)
    assert(Number.isSafeInteger(layout.environments) && layout.environments >= 0)
    if (key === 'ordered_blocks') {
      assert(Number.isFinite(layout.weight) && layout.weight! >= 0 && layout.weight! <= 1)
      assert(layout.weight === 0 || layout.environments > 0)
    }
  }
  for (const key of ['1', '2', '3']) {
    const calibration = manifest.calibration?.[key]
    assert(calibration && Number.isFinite(calibration.beta) && calibration.beta > 0)
    assert(Number.isFinite(calibration.cv_accuracy) && calibration.cv_accuracy >= 0 && calibration.cv_accuracy <= 1)
  }
  assert(Number.isSafeInteger(manifest.byteLength) && manifest.byteLength === byteLength(manifest))
  return manifest
}

export function decodeBank(manifest: BankManifest, buffer: ArrayBuffer): UnifiedBank {
  assert(buffer.byteLength === manifest.byteLength)
  const view = new DataView(buffer)
  let offset = 0

  function readVector(dimension: number) {
    const vector = LITTLE_ENDIAN
      ? new Float64Array(buffer, offset, dimension)
      : Float64Array.from({ length: dimension }, (_, i) => view.getFloat64(offset + i * 8, true))
    assert(vector.every(Number.isFinite))
    offset += dimension * 8
    return vector
  }

  function readArtifact(layout: ArtifactLayout, dimension: number): RobustArtifact {
    const feature_mean = readVector(dimension)
    const feature_scale = readVector(dimension)
    assert(feature_scale.every((value) => value > 0))
    const nuisance_basis = Array.from({ length: layout.rank }, () => readVector(dimension))
    const readCentroids = () => manifest.models.map(() => readVector(dimension))
    const centroids = readCentroids()
    return {
      feature_mean, feature_scale, nuisance_basis, centroids,
      ...(layout.environments ? { environment_centroids: Array.from({ length: layout.environments }, readCentroids) } : {}),
      ...(layout.weight === undefined ? {} : { weight: layout.weight }),
    }
  }

  const hellinger = readArtifact(manifest.hellinger, DIMENSION)
  const ordered_blocks = manifest.ordered_blocks && readArtifact(manifest.ordered_blocks, ORDERED_DIMENSION)
  const models = manifest.models.map((model) => {
    const counts = LITTLE_ENDIAN
      ? new Uint16Array(buffer, offset, DIMENSION)
      : Uint16Array.from({ length: DIMENSION }, (_, i) => view.getUint16(offset + i * 2, true))
    offset += DIMENSION * 2
    return { ...model, counts }
  })
  assert(offset === buffer.byteLength)
  return {
    schema: manifest.bankSchema,
    built_at: manifest.built_at,
    method: manifest.method,
    models,
    robust: { hellinger, ...(ordered_blocks ? { ordered_blocks } : {}) },
    calibration: manifest.calibration,
  }
}
