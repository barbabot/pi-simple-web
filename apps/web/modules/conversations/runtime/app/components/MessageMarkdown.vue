<script setup lang="ts">
withDefaults(defineProps<{
  text: string
  streaming?: boolean
}>(), { streaming: false })
</script>

<template>
  <div class="pi-markdown min-w-0 break-words [&_pre]:max-w-full [&_pre]:overflow-x-auto">
    <Suspense>
      <MessageMarkdownContent :text="text" :streaming="streaming" />
      <template #fallback>
        <p class="whitespace-pre-wrap">
          {{ text }}
        </p>
      </template>
    </Suspense>
  </div>
</template>
