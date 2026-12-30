<script setup lang="ts">
import { shallowRef } from 'vue'

const { link, name, successMessage, failureMessage } = defineProps<{
  link: string
  name: string
  successMessage: string
  failureMessage: string
}>()
const emit = defineEmits<{ hide: [] }>()
const copyMessage = shallowRef('')

async function copy() {
  const current = link
  let message: string
  try {
    await navigator.clipboard.writeText(current)
    message = successMessage
  } catch {
    message = failureMessage
  }
  if (link === current) copyMessage.value = message
}
</script>

<template>
  <UFormField label="Lien secret à transmettre" :name="name">
    <UTextarea :model-value="link" :name="name" readonly :rows="3" class="w-full" />
  </UFormField>
  <div class="flex flex-wrap gap-3">
    <UButton icon="i-lucide-copy" @click="copy">Copier le lien</UButton>
    <UButton color="neutral" variant="outline" @click="emit('hide')">Masquer le lien</UButton>
  </div>
  <p v-if="copyMessage" role="status" class="text-sm">{{ copyMessage }}</p>
</template>
