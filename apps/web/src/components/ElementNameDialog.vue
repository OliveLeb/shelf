<script setup lang="ts">
import { computed, onUnmounted, shallowRef } from 'vue'
import { mutationFailure, type StorageElement } from '../storage'
import { useSession } from '../stores/session'

export type NamingAction = { mode: 'create' } | { mode: 'rename'; element: StorageElement }

const { parentId, action } = defineProps<{ parentId: string | null; action: NamingAction }>()
const emit = defineEmits<{ close: []; changed: [] }>()
const session = useSession()
const config = computed(() =>
  action.mode === 'rename'
    ? {
        title: 'Renommer l’élément',
        description: `Nouveau nom pour « ${action.element.name} ».`,
        submitLabel: 'Enregistrer',
        path: `/elements/${action.element.id}/rename`,
        body: () => ({ name: name.value }),
      }
    : {
        title: 'Nouveau dossier',
        description: 'Créer un dossier dans l’emplacement courant.',
        submitLabel: 'Créer',
        path: '/folders',
        body: () => ({ name: name.value, parentId, space: 'personal' }),
      },
)
const name = shallowRef(action.mode === 'rename' ? action.element.name : '')
const busy = shallowRef(false)
const error = shallowRef('')
const unknown = shallowRef(false)
let active = true
onUnmounted(() => {
  active = false
})

async function submit() {
  if (busy.value || unknown.value) return
  const epoch = session.privacyEpoch
  const stopped = () => !active || session.privacyEpoch !== epoch || session.status === 'anonymous'
  busy.value = true
  error.value = ''
  try {
    await session.request<StorageElement>(config.value.path, {
      method: 'POST',
      body: JSON.stringify(config.value.body()),
    })
    if (stopped()) return
    emit('changed')
    emit('close')
  } catch (cause) {
    if (stopped()) return
    const failure = mutationFailure(cause)
    error.value = failure.message
    unknown.value = failure.unknown
    if (failure.unknown) emit('changed')
  } finally {
    if (active) busy.value = false
  }
}
</script>

<template>
  <!-- The modal is teleported outside the hidden page. Keep the draft here, not in the DOM. -->
  <UModal
    v-if="!session.account || session.status === 'authenticated'"
    :open="true"
    :title="config.title"
    :description="config.description"
    :dismissible="!busy"
    :close="!busy"
    @update:open="!$event && !busy && emit('close')"
  >
    <template #body>
      <form class="space-y-5" @submit.prevent="submit">
        <UFormField label="Nom" name="name">
          <UInput
            id="element-name"
            v-model="name"
            autofocus
            required
            :disabled="busy || unknown"
            class="w-full"
          />
        </UFormField>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <div class="flex flex-wrap justify-end gap-3">
          <UButton color="neutral" variant="outline" :disabled="busy" @click="emit('close')">{{
            unknown ? 'Fermer' : 'Annuler'
          }}</UButton>
          <UButton v-if="!unknown" type="submit" :loading="busy">{{ config.submitLabel }}</UButton>
        </div>
      </form>
    </template>
  </UModal>
</template>
