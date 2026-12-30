<script setup lang="ts">
import { computed, onUnmounted, shallowRef, useTemplateRef } from 'vue'
import { isUnavailable, mutationFailure, type StorageElement } from '../storage'
import { useSession } from '../stores/session'

type Item = Pick<StorageElement, 'id' | 'name'>
type Action = 'trash' | 'restore' | 'purge'
type Result = { item: Item; message: string; failed: boolean; undoable: boolean }
const emit = defineEmits<{ changed: []; unavailable: [id: string] }>()
const session = useSession()
const busy = shallowRef(false)
const results = shallowRef<Result[]>([])
const undoable = computed(() => results.value.filter((r) => r.undoable).map((r) => r.item))
const feedback = useTemplateRef('feedback')
let active = true
onUnmounted(() => {
  active = false
})

async function run(action: Action, items: Item[], undo = false) {
  if (busy.value || !items.length) return
  const epoch = session.privacyEpoch
  const stopped = () => !active || session.privacyEpoch !== epoch || session.status === 'anonymous'
  busy.value = true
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
      } else {
        const path = action === 'trash' ? `/elements/${item.id}` : `/trash/${item.id}`
        await session.request<void>(path, { method: 'DELETE' })
        message = action === 'trash' ? 'Mis à la corbeille.' : 'Supprimé définitivement.'
      }
    } catch (cause) {
      failed = true
      message = mutationFailure(cause).message
      if (action === 'restore' && isUnavailable(cause)) {
        message = 'Restauration impossible : délai expiré, élément indisponible ou accès refusé.'
        emit('unavailable', item.id)
      }
    }
    if (stopped()) return
    results.value = [
      ...results.value,
      { item, message, failed, undoable: !failed && action === 'trash' },
    ]
  }
  busy.value = false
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
        {{ busy ? 'Opération en cours…' : 'Résultat de l’opération' }}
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
