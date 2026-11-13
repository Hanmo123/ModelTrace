import { DIMENSION, type BankModel, type RobustArtifact, type UnifiedBank } from './fingerprint.ts'

const SCHEMA = 'modeltrace-vector-bank-v1'
const QUANTIZED_SCHEMA = 'modeltrace-vector-bank-v2'
const ORDERED_DIMENSION = 74
export const BANK_ENCODINGS = ['float64', 'float32', 'int16', 'int8-env', 'int8', 'int4'] as const
export type BankEncoding = typeof BANK_ENCODINGS[number]
type VectorEncoding = Exclude<BankEncoding, 'int8-env'>
const QUANT_MAX = { int16: 32767, int8: 127, int4: 7 } as const
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

type ModelMetadata = Omit<BankModel, 'counts'>
interface ArtifactLayout {
  rank: number
  environments: number
  weight?: number
}

export interface BankManifest {
  schema: typeof SCHEMA | typeof QUANTIZED_SCHEMA
  encoding?: Exclude<BankEncoding, 'float64'>
  countBytes?: 1 | 2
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

type BankLayout = Pick<BankManifest, 'models' | 'hellinger' | 'ordered_blocks' | 'encoding' | 'countBytes'>

function encodings(manifest: BankLayout): [VectorEncoding, VectorEncoding, VectorEncoding] {
  const encoding = manifest.encoding
  if (!encoding) return ['float64', 'float64', 'float64']
  // Mean/scale are sensitive to quantization and small compared with centroids.
  if (encoding === 'int8-env') return ['float32', 'int16', 'int8']
  return ['float32', encoding, encoding]
}

function vectorBytes(dimension: number, encoding: VectorEncoding) {
  if (encoding === 'float64') return dimension * 8
  if (encoding === 'float32') return dimension * 4
  const bytes = encoding === 'int16' ? dimension * 2 : encoding === 'int8' ? dimension : Math.ceil(dimension / 2)
  return 4 + bytes // little-endian Float32 scale preceding each integer vector
}

// Layout: mean, scale, basis, model centroids, environment centroids
// (environment-major); then all model counts. v1 uses Float64/Uint16.
function byteLength(manifest: BankLayout) {
  const models = manifest.models.length
  const [stats, main, environment] = encodings(manifest)
  return artifacts(manifest).reduce((size, { layout, dimension }) =>
    size + 2 * vectorBytes(dimension, stats) + (layout.rank + models) * vectorBytes(dimension, main)
      + models * layout.environments * vectorBytes(dimension, environment),
  models * DIMENSION * (manifest.countBytes ?? 2))
}

function artifactLayout(artifact: RobustArtifact): ArtifactLayout {
  return {
    rank: artifact.nuisance_basis.length,
    environments: artifact.environment_centroids?.length ?? 0,
    ...(artifact.weight === undefined ? {} : { weight: artifact.weight }),
  }
}

export function packBank(bank: UnifiedBank, encoding: BankEncoding = 'float64') {
  const useByteCounts = encoding !== 'float64'
    && bank.models.every(model => model.counts.every(count => count <= 255))
  const countBytes = useByteCounts ? 1 : 2
  const manifest: Omit<BankManifest, 'vectors'> = {
    schema: encoding === 'float64' ? SCHEMA : QUANTIZED_SCHEMA,
    ...(encoding === 'float64' ? {} : { encoding, countBytes }),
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

  function writeVector(vector: ArrayLike<number>, dimension: number, codec: VectorEncoding) {
    assert(vector.length === dimension)
    let peak = 0
    for (let i = 0; i < dimension; i++) {
      const value = vector[i]!
      assert(Number.isFinite(value))
      peak = Math.max(peak, Math.abs(value))
    }
    if (codec === 'float64' || codec === 'float32') {
      for (let i = 0; i < dimension; i++) {
        const value = vector[i]!
        if (codec === 'float64') {
          view.setFloat64(offset, value, true)
          offset += 8
        } else {
          assert(Number.isFinite(Math.fround(value)))
          view.setFloat32(offset, value, true)
          offset += 4
        }
      }
      return
    }
    const limit = QUANT_MAX[codec]
    const scale = Math.fround(peak / limit) || 1
    assert(Number.isFinite(scale))
    view.setFloat32(offset, scale, true)
    offset += 4
    const quantize = (i: number) => Math.max(-limit, Math.min(limit, Math.round(vector[i]! / scale)))
    for (let i = 0; i < dimension; i++) {
      const value = quantize(i)
      if (codec === 'int16') {
        view.setInt16(offset, value, true)
        offset += 2
      } else if (codec === 'int8') {
        view.setInt8(offset++, value)
      } else {
        const next = i + 1 < dimension ? quantize(++i) : 0
        view.setUint8(offset++, (value & 15) | ((next & 15) << 4))
      }
    }
  }

  const [stats, main, environmentCodec] = encodings(manifest)
  for (const { key, dimension } of artifacts(manifest)) {
    const artifact = bank.robust[key]!
    assert(artifact.centroids.length === bank.models.length)
    writeVector(artifact.feature_mean, dimension, stats)
    assert(artifact.feature_scale.every(value => (stats === 'float32' ? Math.fround(value) : value) > 0))
    writeVector(artifact.feature_scale, dimension, stats)
    for (const vector of [...artifact.nuisance_basis, ...artifact.centroids]) writeVector(vector, dimension, main)
    for (const environment of artifact.environment_centroids ?? []) {
      assert(environment.length === bank.models.length)
      for (const vector of environment) writeVector(vector, dimension, environmentCodec)
    }
  }
  for (const model of bank.models) {
    assert(model.counts.length === DIMENSION)
    for (const count of model.counts) {
      assert(Number.isInteger(count) && count >= 0 && count <= 65535)
      if (countBytes === 1) view.setUint8(offset, count)
      else view.setUint16(offset, count, true)
      offset += countBytes
    }
  }
  assert(offset === buffer.byteLength)
  return { manifest, buffer }
}

export function parseBankManifest(input: unknown): BankManifest {
  const manifest = input as BankManifest | null
  assert(manifest && manifest.bankSchema === 'robust-number-fingerprint-bank')
  if (manifest.schema === SCHEMA) {
    assert(manifest.encoding === undefined && manifest.countBytes === undefined)
  } else {
    assert(manifest.schema === QUANTIZED_SCHEMA && manifest.encoding && BANK_ENCODINGS.slice(1).includes(manifest.encoding))
    assert(manifest.countBytes === 1 || manifest.countBytes === 2)
  }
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

  function readVector(dimension: number, codec: VectorEncoding) {
    const start = offset
    offset += vectorBytes(dimension, codec)
    if (codec === 'float64' || codec === 'float32') {
      // Mixed integer layouts can leave the next Float32 stats unaligned.
      const vector = codec === 'float32'
        ? LITTLE_ENDIAN && start % 4 === 0
          ? new Float32Array(buffer, start, dimension)
          : Float32Array.from({ length: dimension }, (_, i) => view.getFloat32(start + i * 4, true))
        : LITTLE_ENDIAN
          ? new Float64Array(buffer, start, dimension)
          : Float64Array.from({ length: dimension }, (_, i) => view.getFloat64(start + i * 8, true))
      assert(vector.every(Number.isFinite))
      return vector
    }
    const scale = view.getFloat32(start, true)
    assert(Number.isFinite(scale) && scale > 0)
    const payload = start + 4
    return Float64Array.from({ length: dimension }, (_, i) => {
      let value: number
      if (codec === 'int16') value = view.getInt16(payload + i * 2, true)
      else if (codec === 'int8') value = view.getInt8(payload + i)
      else {
        const nibble = (view.getUint8(payload + (i >> 1)) >> ((i & 1) * 4)) & 15
        value = (nibble ^ 8) - 8
      }
      assert(value >= -QUANT_MAX[codec])
      return value * scale
    })
  }

  const [stats, main, environment] = encodings(manifest)
  function readArtifact(layout: ArtifactLayout, dimension: number): RobustArtifact {
    const feature_mean = readVector(dimension, stats)
    const feature_scale = readVector(dimension, stats)
    assert(feature_scale.every((value) => value > 0))
    const nuisance_basis = Array.from({ length: layout.rank }, () => readVector(dimension, main))
    const readCentroids = (codec: VectorEncoding) => manifest.models.map(() => readVector(dimension, codec))
    const centroids = readCentroids(main)
    return {
      feature_mean, feature_scale, nuisance_basis, centroids,
      ...(layout.environments ? { environment_centroids: Array.from({ length: layout.environments }, () => readCentroids(environment)) } : {}),
      ...(layout.weight === undefined ? {} : { weight: layout.weight }),
    }
  }

  const hellinger = readArtifact(manifest.hellinger, DIMENSION)
  const ordered_blocks = manifest.ordered_blocks && readArtifact(manifest.ordered_blocks, ORDERED_DIMENSION)
  const models = manifest.models.map((model) => {
    const countBytes = manifest.countBytes ?? 2
    const counts = countBytes === 1
      ? new Uint8Array(buffer, offset, DIMENSION)
      : LITTLE_ENDIAN && offset % 2 === 0
        ? new Uint16Array(buffer, offset, DIMENSION)
        : Uint16Array.from({ length: DIMENSION }, (_, i) => view.getUint16(offset + i * 2, true))
    offset += DIMENSION * countBytes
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
