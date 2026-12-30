<script setup lang="ts">
import { onMounted, onUnmounted, shallowRef } from 'vue'
import { ApiError } from '../api'
import SecretLink from '../components/SecretLink.vue'
import { useSession, type Account } from '../stores/session'

const session = useSession()
const controller = new AbortController()
const accounts = shallowRef<Account[]>([])
const loading = shallowRef(true)
const listError = shallowRef('')
const selected = shallowRef<Account>()
const pending = shallowRef(false)
const link = shallowRef('')
const error = shallowRef('')

async function load() {
  loading.value = true
  listError.value = ''
  try {
    accounts.value = await session.request<Account[]>('/admin/accounts', {
      signal: controller.signal,
    })
  } catch (cause) {
    listError.value =
      cause instanceof ApiError && cause.status === 403
        ? 'L’administration est réservée aux administrateurs.'
        : 'Impossible de charger les comptes.'
  } finally {
    loading.value = false
  }
}

async function issue(account: Account) {
  if (pending.value) return
  selected.value = account
  pending.value = true
  link.value = error.value = ''
  try {
    const result = await session.request<{ link: string }>(
      `/admin/accounts/${account.id}/password-reset`,
      {
        method: 'POST',
        signal: controller.signal,
      },
    )
    link.value = result.link
  } catch (cause) {
    error.value =
      cause instanceof ApiError && [403, 404, 409].includes(cause.status)
        ? 'Création refusée pour ce compte.'
        : 'Création non confirmée. Un nouveau lien remplacera le précédent.'
  } finally {
    pending.value = false
  }
}

onMounted(load)
onUnmounted(() => controller.abort())
</script>

<template>
  <div>
    <main class="mx-auto max-w-5xl space-y-6 px-5 py-10 sm:px-8 sm:py-14">
      <div>
        <p class="mb-2 text-xs font-medium uppercase tracking-widest text-primary">
          Administration
        </p>
        <h1 class="text-2xl font-semibold tracking-tight sm:text-3xl">Comptes</h1>
        <p class="mt-2 text-sm leading-relaxed text-muted">
          Créez un lien de réinitialisation à usage unique, valable une heure. Il remplace le lien
          précédent du compte. Aucun email n’est envoyé.
        </p>
      </div>
      <p v-if="loading" role="status">Chargement des comptes…</p>
      <div v-else-if="listError" class="space-y-3">
        <p role="alert" class="text-error">{{ listError }}</p>
        <UButton @click="load">Réessayer</UButton>
      </div>
      <p v-else-if="!accounts.length" role="status">Aucun compte.</p>
      <ul v-else class="divide-y divide-default rounded-xl border border-default bg-default">
        <li v-for="account in accounts" :key="account.id" class="space-y-4 p-5">
          <div
            class="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div class="min-w-0 max-w-full space-y-1 wrap-anywhere">
              <p class="font-medium">
                {{ account.username }}
                <UBadge v-if="account.isAdmin" color="neutral" variant="subtle"
                  >Administrateur</UBadge
                >
              </p>
              <p class="text-sm text-muted">{{ account.email }}</p>
            </div>
            <UButton
              v-if="account.isActive && !(selected === account && link)"
              icon="i-lucide-key-round"
              variant="outline"
              :loading="pending && selected === account"
              :disabled="pending"
              @click="issue(account)"
              >Créer un lien<span class="sr-only"> pour {{ account.username }}</span></UButton
            >
            <UBadge v-else-if="!account.isActive" color="neutral">Compte désactivé</UBadge>
          </div>
          <template v-if="selected === account">
            <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
            <section
              v-if="link"
              aria-label="Lien de réinitialisation"
              class="space-y-4 rounded-lg border border-primary/30 bg-primary/5 p-4"
            >
              <p role="status" class="text-sm">
                Transmettez ce lien uniquement à la personne concernée. Après cet affichage, il ne
                sera plus récupérable.
              </p>
              <SecretLink
                :link="link"
                name="reset-link"
                success-message="Lien copié."
                failure-message="Copie impossible. Sélectionnez le lien et copiez-le manuellement."
                @hide="link = ''"
              />
            </section>
          </template>
        </li>
      </ul>
    </main>
  </div>
</template>
