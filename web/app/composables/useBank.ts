import { decodeBank, parseBankManifest, type BankManifest } from '@/lib/bank-format'
import type { UnifiedBank } from '@/lib/fingerprint'

// ModelTrace is a client-only SPA. Share in-flight loads across both panels.
let manifestRequest: Promise<BankManifest | null> | undefined
let bankRequest: Promise<UnifiedBank | null> | undefined

export function useBank() {
  const base = useRuntimeConfig().app.baseURL.replace(/\/?$/, '/') + 'data/'
  const manifest = useState<BankManifest | null>('modeltrace:bank:manifest', () => null)
  const manifestError = useState<string | null>('modeltrace:bank:manifest-error', () => null)
  const bank = useState<UnifiedBank | null>('modeltrace:bank', () => null)
  const error = useState<string | null>('modeltrace:bank:error', () => null)

  const modelCount = computed(() => manifest.value?.models.length ?? 0)
  const fingerprintCount = computed(
    () => manifest.value?.models.reduce((sum, model) => sum + model.response_count, 0) ?? 0,
  )

  function loadManifest() {
    if (manifest.value) return Promise.resolve(manifest.value)
    if (manifestRequest) return manifestRequest
    manifestError.value = null
    return manifestRequest = $fetch<unknown>(`${base}bank-manifest.json`, { cache: 'no-cache' })
      .then((data) => (manifest.value = parseBankManifest(data)))
      .catch(() => {
        manifestError.value = '指纹库清单加载失败，请重试。'
        return null
      })
      .finally(() => { manifestRequest = undefined })
  }

  async function loadVectors() {
    error.value = null
    try {
      const metadata = await loadManifest()
      if (!metadata) throw new Error('指纹库清单加载失败，请重试。')
      const response = await fetch(base + metadata.vectors, { cache: 'no-cache' })
      if (!response.ok) throw new Error('指纹向量下载失败，请重试。')
      bank.value = markRaw(decodeBank(metadata, await response.arrayBuffer()))
      return bank.value
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '指纹库加载失败，请重试。'
      return null
    }
  }

  function load() {
    if (bank.value) return Promise.resolve(bank.value)
    return bankRequest ??= loadVectors().finally(() => { bankRequest = undefined })
  }

  return { bank, manifest, error, manifestError, modelCount, fingerprintCount, load, loadManifest }
}
