<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BatchUploadInput from '../components/BatchUploadInput.vue'
import ElementList from '../components/ElementList.vue'
import ElementNameDialog, { type NamingAction } from '../components/ElementNameDialog.vue'
import FileDetails from '../components/FileDetails.vue'
import MoveElementsDialog from '../components/MoveElementsDialog.vue'
import TrashActions from '../components/TrashActions.vue'
import { isUnavailable, useStorageList, type FolderContent, type ElementEntry } from '../storage'
import { useSession } from '../stores/session'
import { useTransfers, type UploadDestination } from '../stores/transfers'

const session = useSession()
const trash = useTemplateRef('trash')
const transfers = useTransfers()
const route = useRoute()
const router = useRouter()
const naming = shallowRef<NamingAction | null>(null)
const moving = shallowRef<{ entries: ElementEntry[]; targetId: string | null } | null>(null)
const folderId = computed(() =>
  typeof route.params.folderId === 'string' ? route.params.folderId : '',
)
const sorts = { name: 'Nom', addedAt: 'Date d’ajout', size: 'Taille' }
const sort = computed(() => {
  const value = route.query.tri
  return typeof value === 'string' && Object.hasOwn(sorts, value) ? value : 'name'
})
const order = computed(() => (route.query.ordre === 'desc' ? 'desc' : 'asc'))
const filter = computed({
  get: () => (typeof route.query.filtre === 'string' ? route.query.filtre : ''),
  set: (value) => {
    void router.replace({ query: { ...route.query, filtre: value || undefined } })
  },
})
const fileId = computed(() => (typeof route.query.fichier === 'string' ? route.query.fichier : ''))
const requestPath = computed(() => {
  const query = new URLSearchParams({ sort: sort.value, order: order.value })
  if (folderId.value) query.set('folderId', folderId.value)
  return `/spaces/personal/browse?${query}`
})
const { content, loading, error, load } = useStorageList<FolderContent>(requestPath, (cause) =>
  isUnavailable(cause)
    ? 'Ce dossier est introuvable ou vous n’y avez plus accès.'
    : 'Impossible de charger ce dossier. Vérifiez votre connexion puis réessayez.',
)
const title = computed(
  () => content.value?.context.element?.name ?? (folderId.value ? 'Dossier' : 'Espace personnel'),
)
const breadcrumbs = computed(() => [
  { label: 'Espace personnel', to: '/' },
  ...(content.value?.context.ancestors.map((ancestor) => ({
    label: ancestor.name,
    to: `/dossiers/${ancestor.id}`,
  })) ?? []),
  ...(content.value?.context.element ? [{ label: content.value.context.element.name }] : []),
])
const destination = computed(() => {
  const context = content.value?.context
  if (!context?.capabilities.canAdd || context.space.kind !== 'personal') return null
  return {
    parentId: context.element?.id ?? null,
    label: breadcrumbs.value.map((item) => item.label).join(' / '),
  }
})
// Focus can refresh the listing between opening the picker and receiving change.
const pickerDestination = shallowRef<UploadDestination | null>(null)
const uploadDestination = computed(() => destination.value ?? pickerDestination.value)

function selectFiles(files: File[]) {
  const target = pickerDestination.value ?? destination.value
  pickerDestination.value = null
  if (files.length && target) void transfers.startBatch(files, target)
}
function inspect(id: string) {
  void router.push({ query: { ...route.query, fichier: id }, state: { fromListing: true } })
}
function closeDetails() {
  if (router.options.history.state.fromListing) router.back()
  else void router.replace({ query: { ...route.query, fichier: undefined } })
}
function changeSort(value: string) {
  void router.push({ query: { ...route.query, tri: value } })
}
function openMove(entries: ElementEntry[], targetId?: string) {
  moving.value = { entries, targetId: targetId ?? (folderId.value || null) }
}

watch(folderId, () => {
  naming.value = null
  moving.value = null
  pickerDestination.value = null
})
watch(
  () => session.status,
  (status) => {
    if (status === 'authenticated') void load()
  },
)
watch(
  () => transfers.publication,
  (event) => {
    if (event && event.parentId === (folderId.value || null) && session.status === 'authenticated')
      void load()
  },
  { flush: 'sync' },
)
</script>

<template>
  <div>
    <main class="mx-auto max-w-5xl px-5 py-8 sm:px-8 sm:py-12">
      <nav v-if="content" aria-label="Fil d’Ariane" class="mb-6">
        <UBreadcrumb
          as="div"
          :items="breadcrumbs"
          :ui="{ list: 'flex-wrap', linkLabel: 'whitespace-normal break-words' }"
        />
      </nav>
      <div class="mb-7 flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-0">
          <p class="mb-2 text-xs font-medium uppercase tracking-widest text-primary">Mon espace</p>
          <h1 class="break-words text-2xl font-semibold tracking-tight sm:text-3xl">{{ title }}</h1>
          <p class="mt-2 text-sm text-muted">
            {{
              folderId
                ? 'Contenu de ce dossier uniquement.'
                : 'Vos fichiers et dossiers, à la racine de votre espace.'
            }}
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-refresh-cw"
            :disabled="loading"
            @click="session.status === 'authenticated' ? session.verify() : load()"
            >Actualiser</UButton
          >
        </div>
      </div>
      <BatchUploadInput
        v-if="uploadDestination"
        :destination-label="uploadDestination.label"
        :disabled="!destination"
        @pick="pickerDestination = destination"
        @cancel="pickerDestination = null"
        @files="selectFiles"
      />
      <div class="mb-5 flex flex-wrap items-end gap-3">
        <UButton
          v-if="content?.context.capabilities.canAdd"
          icon="i-lucide-folder-plus"
          @click="naming = { mode: 'create' }"
          >Nouveau dossier</UButton
        >
        <UFormField label="Filtrer ce dossier" class="min-w-0 flex-1 basis-64">
          <UInput
            id="folder-filter"
            v-model="filter"
            placeholder="Un nom dans ce dossier…"
            icon="i-lucide-search"
            class="w-full"
          />
        </UFormField>
        <label class="block text-sm font-medium text-default">
          Trier par
          <select
            id="folder-sort"
            :value="sort"
            class="mt-1 block w-36 rounded-md border-0 bg-default px-2.5 py-1.5 text-base/5 text-highlighted ring ring-inset ring-accented focus-visible:outline-2 focus-visible:outline-primary md:text-sm"
            @change="changeSort(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="(label, value) in sorts" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <UButton
          color="neutral"
          variant="outline"
          :icon="order === 'asc' ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'"
          @click="
            router.push({ query: { ...route.query, ordre: order === 'asc' ? 'desc' : 'asc' } })
          "
          >{{ order === 'asc' ? 'Croissant' : 'Décroissant'
          }}<span class="sr-only"> — inverser l’ordre</span></UButton
        >
      </div>
      <TrashActions ref="trash" @changed="load" />
      <section
        :inert="trash?.busy"
        aria-label="Contenu de l’espace personnel"
        :aria-busy="loading"
        class="overflow-hidden rounded-xl border border-default bg-default"
      >
        <div
          v-if="loading"
          role="status"
          class="flex min-h-64 items-center justify-center gap-3 p-8 text-sm text-muted"
        >
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />Chargement du dossier…
        </div>
        <div
          v-else-if="error"
          class="flex min-h-64 flex-col items-center justify-center gap-5 p-8 text-center"
        >
          <p role="alert" class="text-sm text-error">{{ error }}</p>
          <UButton color="neutral" variant="outline" @click="load">Réessayer</UButton>
          <RouterLink v-if="folderId" to="/" class="text-sm text-primary underline"
            >Retour à l’espace personnel</RouterLink
          >
        </div>
        <ElementList
          v-else-if="content"
          :key="folderId"
          :entries="content.entries"
          :filter="filter"
          :at-root="!folderId"
          @inspect="inspect"
          @rename="naming = { mode: 'rename', element: $event.element }"
          @move="openMove"
          @trash="trash?.run('trash', $event)"
          @clear-filter="filter = ''"
        />
      </section>
      <p class="mt-5 text-xs leading-relaxed text-muted">
        Déplacez une sélection avec « Déplacer vers… » ou glissez-la sur un dossier de la liste.
        Pour envoyer depuis votre ordinateur, utilisez la zone d’envoi ci-dessus ; le
        réordonnancement manuel n’est pas proposé.
      </p>
      <p v-if="!folderId" class="mt-3 text-xs leading-relaxed text-muted">
        Cet espace vous appartient. Le rôle d’administrateur ne donne pas accès à vos fichiers
        privés. Un administrateur peut toutefois réinitialiser votre mot de passe et se connecter à
        votre compte.
      </p>
    </main>
    <ElementNameDialog
      v-if="naming"
      :parent-id="folderId || null"
      :action="naming"
      @close="naming = null"
      @changed="load"
    />
    <MoveElementsDialog
      v-if="moving"
      :entries="moving.entries"
      :source-id="folderId || null"
      :target-id="moving.targetId"
      @close="moving = null"
      @changed="load"
    />
    <FileDetails
      v-if="fileId && !error && (!session.account || session.status === 'authenticated')"
      :key="fileId"
      :file-id="fileId"
      @close="closeDetails"
      @unavailable="load"
    />
  </div>
</template>
