<script setup lang="ts">
import { computed, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { isUnavailable, mutationFailure, type StorageElement } from '../storage'
import { useSession } from '../stores/session'

type Item = Pick<StorageElement, 'id' | 'name'> & { deletionId?: string }
type Action = 'trash' | 'restore' | 'purge'
type Result = { item: Item; message: string; failed: boolean; undoable: boolean }
const emit = defineEmits<{ changed: []; unavailable: [deletionId: string] }>()
const session = useSession()
const busy = shallowRef(false)
const results = shallowRef<Result[]>([])
const undoable = computed(() => results.value.filter((r) => r.undoable).map((r) => r.item))
const feedback = useTemplateRef('feedback')
const router = useRouter()
let active = true
onUnmounted(() => {
  active = false
})

watch(
  busy,
  (running, _, cleanup) => {
    if (!running) return
    const epoch = session.privacyEpoch
    // A different folder path also remounts the page, even on the same route record.
    const release = router.beforeEach((to, from) => {
      if (session.privacyEpoch !== epoch || session.status === 'anonymous' || to.path === from.path)
        return
      feedback.value?.focus()
      return false
    })
    const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', beforeUnload)
    cleanup(() => {
      release()
      window.removeEventListener('beforeunload', beforeUnload)
    })
  },
  { flush: 'sync' },
)

async function run(action: Action, items: Item[], undo = false) {
  if (busy.value || !items.length) return
  const epoch = session.privacyEpoch
  const stopped = () => !active || session.privacyEpoch !== epoch || session.status === 'anonymous'
  busy.value = true
  try {
    results.value = undo ? results.value.filter((r) => !r.undoable) : []
    for (const item of items) {
      if (stopped()) return
      let message: string
      let failed = false
      try {
        if (action === 'restore') {
          const restored = await session.request<StorageElement>(`/trash/${item.id}/restore`, {
            method: 'POST',
          })
          const name = restored.name === item.name ? '' : ` sous le nom « ${restored.name} »`
          message = `Restauré${name} ${restored.parentId ? 'dans le dossier d’origine' : 'à la racine de l’espace personnel'}.`
        } else if (action === 'trash') {
          await session.request<void>(`/elements/${item.id}`, { method: 'DELETE' })
          message = 'Mis à la corbeille.'
        } else if (item.deletionId) {
          await session.request<void>(
            `/trash/${item.id}?deletionId=${encodeURIComponent(item.deletionId)}`,
            { method: 'DELETE' },
          )
          message = 'Supprimé définitivement.'
        } else {
          failed = true
          message =
            'Suppression impossible : identifiant de suppression manquant. Actualisez la corbeille.'
        }
      } catch (cause) {
        failed = true
        message = mutationFailure(cause).message
        if (action === 'restore' && isUnavailable(cause)) {
          message = 'Restauration impossible : délai expiré, élément indisponible ou accès refusé.'
          if (item.deletionId) emit('unavailable', item.deletionId)
        }
      }
      if (stopped()) return
      results.value = [
        ...results.value,
        { item, message, failed, undoable: !failed && action === 'trash' },
      ]
    }
  } finally {
    busy.value = false
  }
  emit('changed')
  feedback.value?.focus()
}
defineExpose({ run, busy })
</script>

<template>
  <div
    v-if="busy || results.length"
    ref="feedback"
    tabindex="-1"
    class="mb-5 rounded-xl border border-default bg-default p-4 text-sm focus-visible:outline-primary"
  >
    <div class="flex flex-wrap items-center gap-3">
      <p role="status" class="mr-auto font-medium">
        {{
          busy
            ? 'Opération en cours… Attendez la fin du lot avant de quitter cette page.'
            : 'Résultat de l’opération'
        }}
      </p>
      <UButton
        v-if="!busy && undoable.length"
        icon="i-lucide-undo-2"
        size="sm"
        @click="run('restore', undoable, true)"
        >Annuler</UButton
      >
      <UButton v-if="!busy" color="neutral" variant="ghost" icon="i-lucide-x" @click="results = []"
        ><span class="sr-only">Fermer le bilan</span></UButton
      >
    </div>
    <ul class="max-h-48 overflow-auto">
      <li
        v-for="result in results"
        :key="result.item.id"
        :role="result.failed ? 'alert' : undefined"
        class="mt-2 break-words"
        :class="result.failed ? 'text-error' : 'text-muted'"
      >
        <strong>{{ result.item.name }}</strong> : {{ result.message }}
      </li>
    </ul>
  </div>
</template>
