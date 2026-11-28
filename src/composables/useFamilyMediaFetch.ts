import { ref, shallowRef, watch, type Ref, type ShallowRef, type WatchSource } from 'vue'

export type FamilyMediaLoadError = 'not-found' | 'failed'

interface FamilyMediaFetch<T> {
  data: ShallowRef<T | null>
  loading: Ref<boolean>
  error: Ref<FamilyMediaLoadError | null>
  retry: () => void
}

export class FamilyMediaNotFoundError extends Error {}

export const fetchFamilyMediaJson = async (url: string, signal: AbortSignal): Promise<unknown> => {
  const response = await fetch(url, { signal })
  if (response.status === 404) throw new FamilyMediaNotFoundError(`Not found: ${url}`)
  if (!response.ok) throw new Error(`Request for ${url} failed (${response.status})`)
  return response.json()
}

// Reloads whenever `source` changes or `retry` is called; stale requests are aborted
export function useFamilyMediaFetch<T>(
  load: (signal: AbortSignal) => Promise<T>,
  source: WatchSource = () => null
): FamilyMediaFetch<T> {
  const data = shallowRef<T | null>(null)
  const loading = ref(true)
  const error = ref<FamilyMediaLoadError | null>(null)
  const attempt = ref(0)

  watch(
    [source, attempt],
    async (_value, _previous, onCleanup) => {
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      loading.value = true
      error.value = null
      data.value = null
      try {
        data.value = await load(controller.signal)
      } catch (cause) {
        if (controller.signal.aborted) return
        console.error('Family media failed to load:', cause)
        error.value = cause instanceof FamilyMediaNotFoundError ? 'not-found' : 'failed'
      } finally {
        if (!controller.signal.aborted) loading.value = false
      }
    },
    { immediate: true }
  )

  return { data, loading, error, retry: () => void attempt.value++ }
}
