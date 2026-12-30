<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import TrashActions from '../components/TrashActions.vue'
import { size, useSelection, useStorageList, type StorageElement } from '../storage'
import { useSession } from '../stores/session'

type Entry = {
  id: string
  deletionId: string
  element: StorageElement
  originalPath: string
  deletedAt: string
}
const session = useSession()
const actions = useTemplateRef('actions')
const deleted = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
const { content, serverTime, loading, error, load } = useStorageList<Entry[]>(
  shallowRef('/spaces/personal/trash'),
  () => 'Impossible de charger la corbeille. Vérifiez votre connexion puis réessayez.',
)
const entries = computed(() => content.value ?? [])
const { selected, selection, allSelected } = useSelection(entries)
const refused = shallowRef<string[]>([])
// Cleanup can lag behind the restore cutoff. Without a server Date, defer to the restore response.
function unavailable(entry: Entry) {
  return (
    refused.value.includes(entry.deletionId) ||
    serverTime.value - Date.parse(entry.deletedAt) >= 30 * 86_400_000
  )
}
const confirmation = shallowRef<{ all: boolean; entries: Entry[] } | null>(null)

function run(action: 'restore' | 'purge', batch: Entry[]) {
  confirmation.value = null
  void actions.value?.run(
    action,
    batch.map(({ id, deletionId, element }) => ({ id, deletionId, name: element.name })),
  )
}
watch(
  () => session.status,
  (status) => {
    confirmation.value = null
    if (status === 'authenticated') void load()
  },
)
</script>

<template>
  <main class="mx-auto w-full max-w-5xl px-5 py-8 sm:px-8 sm:py-12">
    <div class="mb-7 flex flex-wrap items-start justify-between gap-4">
      <div>
        <p class="mb-2 text-xs font-medium uppercase tracking-widest text-primary">Mon espace</p>
        <h1 class="text-2xl font-semibold tracking-tight sm:text-3xl">Corbeille</h1>
        <p class="mt-2 text-sm text-muted">
          Vous avez 30 jours après la suppression pour restaurer vos éléments.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <UButton
          color="neutral"
          variant="outline"
          icon="i-lucide-refresh-cw"
          :disabled="loading || actions?.busy"
          @click="session.verify()"
          >Actualiser</UButton
        >
        <UButton
          v-if="entries.length"
          color="error"
          variant="outline"
          icon="i-lucide-trash-2"
          :disabled="actions?.busy"
          @click="confirmation = { all: true, entries }"
          >Vider la corbeille</UButton
        >
      </div>
    </div>
    <TrashActions ref="actions" @changed="load" @unavailable="refused = [...refused, $event]" />
    <section
      aria-label="Éléments supprimés"
      :inert="actions?.busy"
      :aria-busy="loading"
      class="overflow-hidden rounded-xl border border-default bg-default text-sm"
    >
      <div
        v-if="!entries.length"
        class="flex min-h-64 flex-col items-center justify-center gap-4 p-8 text-center"
      >
        <p v-if="loading" role="status" class="text-muted">Chargement de la corbeille…</p>
        <template v-else-if="error">
          <p role="alert" class="text-error">{{ error }}</p>
          <UButton color="neutral" variant="outline" @click="load">Réessayer</UButton>
        </template>
        <template v-else>
          <UIcon name="i-lucide-trash-2" class="size-8 text-primary" />
          <h2 role="status" class="text-base font-medium">Votre corbeille est vide</h2>
          <UButton to="/" variant="link">Retour à l’espace personnel</UButton>
        </template>
      </div>
      <template v-else>
        <div
          class="flex flex-wrap items-center gap-2 border-b border-default bg-muted/40 px-4 py-2"
        >
          <label class="mr-auto flex min-h-11 cursor-pointer items-center gap-4 font-medium">
            <input
              type="checkbox"
              class="size-4 accent-primary"
              :checked="allSelected"
              :indeterminate="selected.length > 0 && !allSelected"
              aria-label="Sélectionner tous les éléments affichés"
              @change="selected = allSelected ? [] : entries.map((entry) => entry.element.id)"
            />
            {{ selected.length ? `Sélection : ${selected.length}` : 'Tout sélectionner' }}
          </label>
          <template v-if="selection.length">
            <UButton
              icon="i-lucide-undo-2"
              :disabled="selection.some(unavailable)"
              @click="run('restore', selection)"
              >Restaurer</UButton
            >
            <UButton
              color="error"
              variant="outline"
              @click="confirmation = { all: false, entries: selection }"
              >Supprimer définitivement</UButton
            >
          </template>
        </div>
        <ul class="divide-y divide-default">
          <li v-for="entry in entries" :key="entry.id">
            <label
              class="flex cursor-pointer items-center gap-4 p-4 hover:bg-muted/40"
              :class="{ 'bg-primary/5': selected.includes(entry.element.id) }"
            >
              <input
                v-model="selected"
                type="checkbox"
                class="size-4 shrink-0 accent-primary"
                :value="entry.element.id"
                :aria-label="`Sélectionner ${entry.element.name} dans ${entry.originalPath}`"
              />
              <UIcon
                :name="entry.element.kind === 'folder' ? 'i-lucide-folder' : 'i-lucide-file'"
                class="hidden size-5 shrink-0 text-primary sm:block"
              />
              <span class="min-w-0 flex-1 break-words text-muted">
                <span class="block font-medium text-highlighted">{{ entry.element.name }}</span>
                <span class="block text-xs"
                  >{{ entry.element.size === null ? 'Dossier' : size.format(entry.element.size) }} ·
                  Origine : {{ entry.originalPath }}</span
                >
                <span v-if="unavailable(entry)" class="block text-error"
                  >Restauration indisponible</span
                >
                <span class="mt-1 block text-xs sm:hidden"
                  >Supprimé le {{ deleted.format(new Date(entry.deletedAt)) }}</span
                >
              </span>
              <span class="hidden text-muted sm:block"
                >Supprimé le {{ deleted.format(new Date(entry.deletedAt)) }}</span
              >
            </label>
          </li>
        </ul>
      </template>
    </section>
    <UModal
      v-if="confirmation"
      open
      :title="confirmation.all ? 'Vider la corbeille ?' : 'Supprimer définitivement la sélection ?'"
      description="Cette action est irréversible. Les éléments suivants et le contenu des dossiers ne pourront plus être restaurés."
      @update:open="confirmation = null"
    >
      <template #body>
        <ul class="max-h-48 list-inside list-disc overflow-auto text-sm">
          <li v-for="entry in confirmation.entries" :key="entry.id" class="break-words">
            {{ entry.element.name }} · {{ entry.originalPath }}
          </li>
        </ul>
      </template>
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-3">
          <UButton color="neutral" variant="outline" @click="confirmation = null">Annuler</UButton>
          <UButton color="error" @click="confirmation && run('purge', confirmation.entries)">{{
            confirmation.all ? 'Vider définitivement' : 'Supprimer définitivement'
          }}</UButton>
        </div>
      </template>
    </UModal>
  </main>
</template>
