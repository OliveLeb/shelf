<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { ApiError } from '../api'
import LogoutButton from '../components/LogoutButton.vue'
import PasswordForm from '../components/PasswordForm.vue'
import { useSession } from '../stores/session'

interface DeviceSession {
  id: string
  deviceName: string
  createdAt: string
  lastSeenAt: string
  expiresAt: string
  isCurrent: boolean
}

const session = useSession()
const devices = shallowRef<DeviceSession[]>([])
const loading = shallowRef(false)
const revoking = shallowRef('')
const changingPassword = shallowRef(false)
const busy = computed(() => changingPassword.value || !!revoking.value)
const error = shallowRef('')
const message = shallowRef('')
const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'medium' })
let revision = 0

async function load() {
  const current = ++revision
  devices.value = []
  if (session.status !== 'authenticated' || revoking.value) return
  loading.value = true
  try {
    const result = await session.request<DeviceSession[]>('/account/sessions')
    if (current === revision) devices.value = result
  } catch {
    if (current === revision)
      error.value = 'Impossible de charger les sessions. Actualisez la liste.'
  } finally {
    if (current === revision) loading.value = false
  }
}

async function revoke(device: DeviceSession) {
  if (busy.value) return
  const current = revision
  revoking.value = device.id
  error.value = message.value = ''
  try {
    await session.request<void>(`/account/sessions/${device.id}`, { method: 'DELETE' })
    devices.value = devices.value.filter((item) => item.id !== device.id)
    message.value = `Session révoquée : ${device.deviceName}.`
  } catch (cause) {
    error.value =
      cause instanceof ApiError && cause.code === 'session_not_found'
        ? 'Cette session n’existe plus. Actualisez la liste.'
        : 'Révocation non confirmée. Actualisez la liste pour vérifier.'
  } finally {
    revoking.value = ''
    // A focus check invalidated the list while this write was in flight.
    if (current !== revision) await load()
  }
}

function refresh() {
  error.value = message.value = ''
  return load()
}

watch(() => session.status, refresh, { immediate: true })
</script>

<template>
  <main class="mx-auto w-full max-w-5xl space-y-8 px-5 py-8 sm:px-8">
    <div>
      <h1 class="text-2xl font-semibold tracking-tight">Mon compte</h1>
      <p class="mt-2 wrap-anywhere text-sm text-muted">
        <strong class="font-medium text-default">{{ session.account?.username }}</strong> ·
        {{ session.account?.email }}
      </p>
    </div>
    <div class="grid items-start gap-8 lg:grid-cols-[2fr_3fr]">
      <PasswordForm v-model:pending="changingPassword" :disabled="!!revoking" @changed="refresh" />
      <section aria-labelledby="sessions-title" class="min-w-0 space-y-4" :aria-busy="loading">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 id="sessions-title" class="font-semibold">Sessions actives</h2>
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-refresh-cw"
            :disabled="loading || busy"
            @click="refresh"
            >Actualiser</UButton
          >
        </div>
        <p v-if="loading" role="status" class="text-sm text-muted">Chargement des sessions…</p>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <p v-if="message" role="status" class="text-sm text-success">{{ message }}</p>
        <ul
          v-if="devices.length"
          class="divide-y divide-default rounded-xl border border-default bg-default"
        >
          <li
            v-for="device in devices"
            :key="device.id"
            class="flex flex-wrap items-center justify-between gap-4 p-5"
          >
            <div class="min-w-0 space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <span class="wrap-anywhere font-medium">{{ device.deviceName }}</span>
                <UBadge v-if="device.isCurrent" variant="subtle">Cet appareil</UBadge>
              </div>
              <div class="text-sm leading-relaxed text-muted">
                <p>Connexion : {{ date.format(new Date(device.createdAt)) }}</p>
                <p>Dernière activité : {{ date.format(new Date(device.lastSeenAt)) }}</p>
                <p>Expiration : {{ date.format(new Date(device.expiresAt)) }}</p>
              </div>
            </div>
            <LogoutButton v-if="device.isCurrent" :disabled="busy"
              >Déconnecter cet appareil</LogoutButton
            >
            <UButton
              v-else
              color="error"
              variant="outline"
              size="sm"
              :loading="revoking === device.id"
              :disabled="busy"
              @click="revoke(device)"
              >Révoquer<span class="sr-only">
                la session de {{ device.deviceName }} du
                {{ date.format(new Date(device.createdAt)) }}</span
              ></UButton
            >
          </li>
        </ul>
      </section>
    </div>
  </main>
</template>
