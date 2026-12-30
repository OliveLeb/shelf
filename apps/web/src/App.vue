<script setup lang="ts">
import { fr } from '@nuxt/ui/locale'
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { sessionVersionKey } from './api'
import AppHeader from './components/AppHeader.vue'
import TransferPanel from './components/TransferPanel.vue'
import { sessionRedirect } from './router'
import { useSession } from './stores/session'
import { useTransfers } from './stores/transfers'

const session = useSession()
const transfers = useTransfers()
const router = useRouter()
const route = useRoute()
const staleDestination = computed(
  () =>
    route.meta.protected &&
    route.fullPath !== '/' &&
    route.meta.privacyEpoch !== session.privacyEpoch,
)

watch([() => session.status, staleDestination], ([status, stale]) => {
  if (route.meta.protected && status === 'anonymous') {
    void router.replace('/connexion')
    return
  }
  if (stale && status === 'authenticated') {
    void router.replace('/')
    return
  }
  const redirect = sessionRedirect(router, route, status, session.account?.isAdmin)
  if (redirect) void router.replace(redirect)
})

function refresh() {
  if (document.visibilityState === 'visible' && session.status === 'authenticated')
    void session.verify()
}

function sessionChanged(event: StorageEvent) {
  if (event.storageArea === localStorage && (event.key === sessionVersionKey || event.key === null))
    void session.invalidate()
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (transfers.active) event.preventDefault()
}

onMounted(() => {
  window.addEventListener('storage', sessionChanged)
  window.addEventListener('focus', refresh)
  window.addEventListener('pageshow', refresh)
  window.addEventListener('beforeunload', beforeUnload)
  document.addEventListener('visibilitychange', refresh)
})
onUnmounted(() => {
  window.removeEventListener('storage', sessionChanged)
  window.removeEventListener('focus', refresh)
  window.removeEventListener('pageshow', refresh)
  window.removeEventListener('beforeunload', beforeUnload)
  document.removeEventListener('visibilitychange', refresh)
})
</script>

<template>
  <UApp :locale="fr">
    <main
      v-if="session.status === 'checking' && route.name !== 'accept-invitation'"
      class="flex min-h-dvh items-center justify-center p-6"
    >
      <p role="status" class="text-sm text-muted">Vérification de votre session…</p>
    </main>
    <main
      v-else-if="session.status === 'error' && route.name !== 'accept-invitation'"
      class="flex min-h-dvh flex-col items-center justify-center gap-5 p-6 text-center"
    >
      <p role="alert">
        {{
          session.logoutFailed
            ? 'La déconnexion n’a pas pu être confirmée. Vos données ont été masquées.'
            : 'Impossible de vérifier votre session. Vos données restent masquées.'
        }}
      </p>
      <UButton @click="session.logoutFailed ? session.logout() : session.verify()"
        >Réessayer</UButton
      >
    </main>
    <RouterView
      v-if="
        !route.meta.protected &&
        (route.name === 'accept-invitation' || session.status === 'anonymous')
      "
    />
    <div
      v-if="route.meta.protected && session.account && !staleDestination"
      v-show="session.status === 'authenticated'"
      class="flex min-h-dvh flex-col bg-muted/20"
    >
      <AppHeader v-if="session.status === 'authenticated'" />
      <RouterView
        v-if="
          route.meta.admin
            ? session.account.isAdmin
            : route.name === 'account' || session.status !== 'error'
        "
        :key="`${session.privacyEpoch}:${route.path}`"
        class="flex-1"
      />
      <TransferPanel v-if="session.status === 'authenticated'" />
    </div>
  </UApp>
</template>
