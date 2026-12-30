<script setup lang="ts">
import { shallowRef } from 'vue'
import { useSession } from '../stores/session'
import { useTransfers } from '../stores/transfers'

defineProps<{ disabled?: boolean }>()
const session = useSession()
const transfers = useTransfers()
const confirmLogout = shallowRef(false)

function logout() {
  if (transfers.active) confirmLogout.value = true
  else void session.logout()
}
</script>

<template>
  <UButton color="neutral" variant="outline" size="sm" :disabled="disabled" @click="logout">
    <slot>Se déconnecter</slot>
  </UButton>
  <UModal
    v-model:open="confirmLogout"
    title="Quitter pendant un envoi ?"
    description="La déconnexion interrompt les requêtes en cours et efface le suivi privé. Une publication déjà confirmée reste acquise ; une confirmation en cours peut avoir abouti."
  >
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-3">
        <UButton color="neutral" variant="outline" @click="confirmLogout = false"
          >Continuer les envois</UButton
        >
        <UButton color="error" @click="session.logout">Interrompre et se déconnecter</UButton>
      </div>
    </template>
  </UModal>
</template>
