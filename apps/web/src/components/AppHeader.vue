<script setup lang="ts">
import LogoutButton from './LogoutButton.vue'
import { useSession } from '../stores/session'
import { useTransfers } from '../stores/transfers'

const session = useSession()
const transfers = useTransfers()
</script>

<template>
  <header class="border-b border-default bg-default">
    <div
      class="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-8"
    >
      <RouterLink
        to="/"
        class="rounded text-2xl font-semibold tracking-tight text-primary focus-visible:outline-2"
        >Shelf</RouterLink
      >
      <div class="flex min-w-0 flex-wrap items-center gap-3 sm:gap-6">
        <span class="max-w-32 truncate text-sm text-muted sm:max-w-64">{{
          session.account?.username
        }}</span>
        <a
          v-if="transfers.items.length"
          href="#transfers"
          class="text-sm text-primary underline underline-offset-4"
          >Transferts ({{ transfers.items.length }})</a
        >
        <LogoutButton />
      </div>
      <nav
        aria-label="Navigation principale"
        class="flex w-full flex-wrap gap-2 border-t border-default pt-4"
      >
        <UButton to="/" color="neutral" variant="ghost" active-class="bg-elevated" exact
          >Espace personnel</UButton
        >
        <UButton
          to="/corbeille"
          color="neutral"
          variant="ghost"
          active-class="bg-elevated"
          icon="i-lucide-trash-2"
          >Corbeille</UButton
        >
        <UButton
          to="/compte"
          color="neutral"
          variant="ghost"
          active-class="bg-elevated"
          icon="i-lucide-user-round"
          >Mon compte</UButton
        >
        <UButton
          v-if="session.account?.isAdmin"
          to="/administration/invitations"
          color="neutral"
          variant="ghost"
          active-class="bg-elevated"
          icon="i-lucide-shield"
          >Administration · Invitations</UButton
        >
        <UButton
          to="/administration/comptes"
          color="neutral"
          variant="ghost"
          active-class="bg-elevated"
          icon="i-lucide-users"
          >Comptes</UButton
        >
      </nav>
    </div>
  </header>
</template>
