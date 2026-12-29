import { defineStore } from 'pinia'
import { computed, ref, shallowRef, watch } from 'vue'
import { ApiError } from '../api'
import { uploadFile, type UploadTicket } from '../transfers/upload'
import { useSession } from './session'

export interface UploadDestination {
  parentId: string | null
  label: string
}

export type ConflictChoice = 'keepBoth' | 'replace' | 'skip'

export interface Transfer {
  id: string
  batchId: string
  name: string
  size: number
  destination: UploadDestination
  status:
    | 'queued'
    | 'declaring'
    | 'uploading'
    | 'finalizing'
    | 'conflict'
    | 'completed'
    | 'skipped'
    | 'error'
    | 'stopped'
    | 'unknown'
  loaded: number
  error: string | null
  canRetry: boolean
}

export function isActive(item: Transfer) {
  return (
    item.status !== 'completed' &&
    item.status !== 'error' &&
    item.status !== 'skipped' &&
    item.status !== 'stopped' &&
    item.status !== 'unknown'
  )
}

export function isStoppable(item: Transfer) {
  return (
    item.status === 'queued' ||
    item.status === 'declaring' ||
    item.status === 'uploading' ||
    item.status === 'finalizing'
  )
}

export const useTransfers = defineStore('transfers', () => {
  const session = useSession()
  const items = ref<Transfer[]>([])
  const publication = shallowRef<UploadDestination | null>(null)
  // Files stay in memory after an error, never in serialized state or browser storage.
  const work = new Map<
    string,
    {
      file: File
      controller: AbortController
      uploadId?: string
      uncertain?: boolean
      policy?: Exclude<ConflictChoice, 'skip'>
    }
  >()
  const policies = new Map<string, ConflictChoice>()
  const conflictQueue = shallowRef<string[]>([])
  const active = computed(() => items.value.some(isActive))
  const currentConflict = computed(() => {
    const id = conflictQueue.value[0]
    return id
      ? (items.value.find((item) => item.id === id && item.status === 'conflict') ?? null)
      : null
  })

  function clear() {
    for (const { controller } of work.values()) controller.abort()
    work.clear()
    policies.clear()
    conflictQueue.value = []
    items.value = []
    publication.value = null
  }

  watch(() => session.privacyEpoch, clear, { flush: 'sync' })

  async function startBatch(files: File[], destination: UploadDestination) {
    if (!files.length) return
    // The native picker can restore focus before it delivers the file.
    const epoch = session.privacyEpoch
    if (session.status === 'checking') await session.verify()
    if (session.status !== 'authenticated' || epoch !== session.privacyEpoch) return
    const batchId = crypto.randomUUID()
    const batch = files.map((file) => {
      const id = crypto.randomUUID()
      work.set(id, { file, controller: new AbortController() })
      items.value.push({
        id,
        batchId,
        name: file.name,
        size: file.size,
        destination: { ...destination },
        status: 'queued',
        loaded: 0,
        error: null,
        canRetry: false,
      })
      return items.value[items.value.length - 1]!
    })
    // One file at a time per batch; different batches remain independent.
    for (const item of batch) {
      if (item.status === 'queued') await run(item)
    }
  }

  async function applyChoice(item: Transfer, choice: ConflictChoice): Promise<void> {
    if (choice === 'skip') {
      item.status = 'skipped'
      item.error = null
      item.canRetry = false
      work.delete(item.id)
    } else await run(item, choice)
  }

  function resolveConflict(id: string, choice: ConflictChoice, following: boolean) {
    if (session.status !== 'authenticated') return
    const item = items.value.find(
      (candidate) => candidate.id === id && candidate.status === 'conflict',
    )
    if (!item) return
    if (following) policies.set(item.batchId, choice)
    const matching = items.value.filter(
      (candidate) =>
        candidate.status === 'conflict' &&
        (candidate.id === id || (following && candidate.batchId === item.batchId)),
    )
    const resolvedIds = new Set(matching.map((candidate) => candidate.id))
    conflictQueue.value = conflictQueue.value.filter((queuedId) => !resolvedIds.has(queuedId))
    if (choice !== 'skip') {
      for (const conflict of matching) conflict.status = 'queued'
    }
    void (async () => {
      for (const conflict of matching) {
        if (choice === 'skip' || conflict.status === 'queued') await applyChoice(conflict, choice)
      }
    })()
  }

  async function run(item: Transfer, policy?: Exclude<ConflictChoice, 'skip'>): Promise<void> {
    const pending = work.get(item.id)
    if (!pending) return
    if (policy) pending.policy = policy
    const effectivePolicy = pending.policy
    const {
      file,
      controller: { signal },
    } = pending
    item.status = pending.uploadId ? 'uploading' : 'declaring'
    item.canRetry = false
    item.error = null
    item.loaded = 0
    try {
      const resume = () => session.request<UploadTicket>(`/uploads/${pending.uploadId}`, { signal })
      const ticket = pending.uploadId
        ? await resume()
        : await session.request<UploadTicket>('/uploads', {
            method: 'POST',
            signal,
            body: JSON.stringify({
              name: file.name,
              size: file.size,
              contentType: file.type || 'application/octet-stream',
              parentId: item.destination.parentId,
              onConflict: effectivePolicy,
            }),
          })
      signal.throwIfAborted()
      pending.uploadId = ticket.id
      pending.uncertain = false
      item.status = 'uploading'
      await uploadFile(file, ticket, {
        signal,
        resume,
        onProgress: (loaded) => {
          if (!signal.aborted) item.loaded = loaded
        },
      })
      signal.throwIfAborted()
      item.loaded = file.size
      item.status = 'finalizing'
      const result = await session.request<{ name?: string }>(`/uploads/${ticket.id}/complete`, {
        method: 'POST',
        signal,
      })
      signal.throwIfAborted()
      if (result.name) item.name = result.name
      item.status = 'completed'
      work.delete(item.id)
      publication.value = { ...item.destination }
    } catch (error) {
      if (signal.aborted) return
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'name_conflict' &&
        !effectivePolicy
      ) {
        // A failed confirmation did not publish this file. The policy belongs to
        // a new declaration; never replay the already confirmed batch entries.
        pending.uploadId = undefined
        pending.uncertain = false
        item.status = 'conflict'
        item.canRetry = false
        const following = policies.get(item.batchId)
        if (following) await applyChoice(item, following)
        else if (!conflictQueue.value.includes(item.id))
          conflictQueue.value = [...conflictQueue.value, item.id]
        return
      }
      const finalizing = item.status === 'finalizing'
      const refused = error instanceof ApiError && (error.status === 403 || error.status === 404)
      const uncertain =
        pending.uncertain ||
        (finalizing && error instanceof ApiError && (error.status === 0 || error.status >= 500))
      pending.uncertain = uncertain
      item.status = uncertain ? 'unknown' : 'error'
      item.canRetry = !refused
      item.error = uncertain
        ? refused
          ? 'Publication non confirmée : la reprise n’est plus disponible ou autorisée côté serveur. Vérifiez la destination avant un nouvel envoi.'
          : 'Publication non confirmée : la réponse serveur manque. Réessayer vérifiera la reprise ; si elle n’est plus disponible, vérifiez la destination. Aucun nouvel envoi automatique.'
        : error instanceof ApiError
          ? error.code === 'name_conflict'
            ? 'Le serveur refuse ce conflit : un dossier de même nom ne peut pas être remplacé. Aucun remplacement n’a eu lieu.'
            : error.code === 'upload_not_found'
              ? 'Ce transfert n’est plus disponible côté serveur. Relancez l’envoi depuis la destination.'
              : error.status === 403 || error.status === 404
                ? 'La destination n’est plus accessible en écriture.'
                : finalizing
                  ? 'La confirmation a échoué ou sa réponse a été perdue. Publication non confirmée ; vérifiez la destination avant un nouvel envoi.'
                  : 'Impossible de préparer ou reprendre l’envoi. Vérifiez votre connexion puis réessayez.'
          : error instanceof Error
            ? error.message
            : 'L’envoi a échoué.'
      if (refused) work.delete(item.id)
    }
  }

  function stop(id: string) {
    const item = items.value.find((entry) => entry.id === id)
    const pending = work.get(id)
    if (!item || !pending || !isStoppable(item)) return
    const uncertain = item.status === 'finalizing' || pending.uncertain
    pending.uncertain = uncertain
    pending.controller.abort()
    item.status = uncertain ? 'unknown' : 'stopped'
    item.canRetry = true
    item.error = uncertain
      ? 'Finalisation interrompue côté navigateur. Le fichier peut déjà être publié ; aucune annulation serveur n’est confirmée.'
      : null
  }

  async function retry(id: string) {
    const item = items.value.find((entry) => entry.id === id)
    const pending = work.get(id)
    if (session.status !== 'authenticated' || !item?.canRetry || !pending) return
    pending.controller = new AbortController()
    await run(item)
  }

  return {
    items,
    active,
    currentConflict,
    publication,
    startBatch,
    resolveConflict,
    clear,
    stop,
    retry,
  }
})
