<script setup lang="ts">
import { ShelfBrand } from '@shelf/ui'
import { shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { api, ApiError } from '../api'
import { useSession } from '../stores/session'

const route = useRoute()
const router = useRouter()
const session = useSession()
let token = ''
const password = shallowRef('')
const state = shallowRef<'rejected' | 'ready' | 'pending' | 'success' | 'unknown'>('rejected')
const error = shallowRef('')

onBeforeRouteUpdate((to) => (state.value === 'pending' && to.hash ? false : undefined))
onBeforeRouteLeave((to) => {
  if (state.value === 'pending') return false
  if (to.name === 'login') session.prepareLogin()
})
watch(
  () => route.hash,
  (hash) => {
    if (!hash) return
    token = /^#token=([a-fA-F0-9]{64})$/.exec(hash)?.[1] ?? ''
    password.value = ''
    error.value = ''
    state.value = token ? 'ready' : 'rejected'
    void router.replace({ path: route.path, hash: '' })
  },
  { immediate: true },
)

async function submit() {
  if (state.value !== 'ready') return
  state.value = 'pending'
  error.value = ''
  try {
    await api<void>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password: password.value }),
    })
    state.value = 'success'
  } catch (cause) {
    if (cause instanceof ApiError && cause.code === 'invalid_token') state.value = 'rejected'
    else if (
      cause instanceof ApiError &&
      (cause.code === 'invalid_password' || cause.status === 429)
    ) {
      state.value = 'ready'
      error.value =
        cause.status === 429
          ? 'Trop de tentatives. Patientez avant de réessayer.'
          : 'Le mot de passe doit contenir entre 12 et 1 024 caractères.'
      return
    } else state.value = 'unknown'
  }
  password.value = ''
  token = ''
  // A reset may have revoked this browser’s session, even if the response was lost.
  if (state.value !== 'rejected') session.prepareLogin()
}
</script>

<template>
  <main class="flex min-h-dvh flex-col items-center justify-center gap-10 bg-muted/30 px-5 py-12">
    <ShelfBrand tagline="Vos fichiers, chez vous." />
    <UCard class="w-full max-w-md">
      <h1 class="text-2xl font-semibold tracking-tight">Réinitialiser le mot de passe</h1>
      <form
        v-if="state === 'ready' || state === 'pending'"
        class="mt-5 space-y-5"
        :aria-busy="state === 'pending'"
        @submit.prevent="submit"
      >
        <p class="text-sm leading-relaxed text-muted">
          Toutes les sessions de ce compte seront fermées. Vous devrez vous reconnecter avec votre
          nouveau mot de passe.
        </p>
        <UFormField
          label="Nouveau mot de passe"
          name="password"
          description="Au moins 12 caractères."
          required
        >
          <UInput
            v-model="password"
            name="password"
            type="password"
            autocomplete="new-password"
            :minlength="12"
            :maxlength="1024"
            required
            size="lg"
            class="w-full"
            :disabled="state === 'pending'"
          />
        </UFormField>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <UButton
          type="submit"
          block
          size="lg"
          :loading="state === 'pending'"
          :disabled="state === 'pending'"
          >Enregistrer le mot de passe</UButton
        >
      </form>
      <div v-else class="mt-5 space-y-5">
        <p v-if="state === 'success'" role="status">
          Votre mot de passe a été modifié. Connectez-vous avec votre nouveau mot de passe.
        </p>
        <p v-else-if="state === 'rejected'" role="alert" class="text-sm text-error">
          Ce lien est invalide, expiré ou déjà utilisé. Demandez un nouveau lien à votre
          administrateur.
        </p>
        <p v-else role="alert" class="text-sm text-error">
          Impossible de confirmer la réinitialisation. Essayez de vous connecter avec le nouveau mot
          de passe. Si nécessaire, demandez un nouveau lien à votre administrateur.
        </p>
        <UButton to="/connexion" block size="lg">Se connecter</UButton>
      </div>
    </UCard>
  </main>
</template>
