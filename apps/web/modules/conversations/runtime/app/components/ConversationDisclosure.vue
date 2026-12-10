<script setup lang="ts">
defineProps<{ label: string }>()
const opened = ref(false)
function toggle(event: Event) {
  if ((event.target as HTMLDetailsElement | null)?.open)
    opened.value = true
}
</script>

<template>
  <details @toggle="toggle">
    <summary class="cursor-pointer text-sm">
      {{ label }}
    </summary>
    <div v-if="opened" class="mt-3">
      <slot />
    </div>
  </details>
</template>
