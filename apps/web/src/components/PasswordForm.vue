<script setup lang="ts">
import { shallowRef } from 'vue'
import { ApiError } from '../api'
import { useSession } from '../stores/session'

const props = defineProps<{ disabled: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const session = useSession()
const currentPassword = shallowRef('')
const password = shallowRef('')
const pending = defineModel<boolean>('pending', { required: true })
const error = shallowRef('')
const changed = shallowRef(false)

function resetFeedback() {
  changed.value = false
  error.value = ''
}

async function submit() {
  if (pending.value || props.disabled) return
  pending.value = true
  resetFeedback()
  let offline = false
  try {
    await session.credentials.changePassword(currentPassword.value, password.value)
    changed.value = true
    emit('changed')
  } catch (cause) {
    offline = cause instanceof ApiError && cause.status === 0
    const code = cause instanceof ApiError ? cause.code : undefined
    error.value =
      code === 'incorrect_password'
        ? 'Le mot de passe actuel est incorrect.'
        : code === 'invalid_password'
          ? 'Le nouveau mot de passe doit contenir entre 12 et 1 024 caractères.'
          : 'Changement non confirmé. Vérifiez votre connexion avant de réessayer.'
  } finally {
    if (!offline) currentPassword.value = password.value = ''
    pending.value = false
  }
}
</script>

<template>
  <UCard class="min-w-0">
    <h2 class="font-semibold">Mot de passe</h2>
    <p class="mt-2 mb-5 text-sm text-muted">
      Changer votre mot de passe déconnectera tous vos autres appareils.
    </p>
    <form class="space-y-5" :aria-busy="pending" @submit.prevent="submit" @input="resetFeedback">
      <UFormField label="Mot de passe actuel" name="currentPassword" required>
        <UInput
          v-model="currentPassword"
          type="password"
          autocomplete="current-password"
          required
          :maxlength="1024"
          :disabled="pending"
          class="w-full"
          size="lg"
        />
      </UFormField>
      <UFormField
        label="Nouveau mot de passe"
        name="password"
        help="Entre 12 et 1 024 caractères."
        required
      >
        <UInput
          v-model="password"
          type="password"
          autocomplete="new-password"
          required
          :maxlength="1024"
          :disabled="pending"
          class="w-full"
          size="lg"
        />
      </UFormField>
      <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
      <p v-if="changed" role="status" class="text-sm text-success">
        Mot de passe modifié. Les autres sessions ont été révoquées.
      </p>
      <UButton type="submit" block size="lg" :loading="pending" :disabled="pending || disabled">{{
        pending ? 'Modification…' : 'Changer le mot de passe'
      }}</UButton>
    </form>
  </UCard>
</template>
