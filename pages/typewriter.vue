<script setup lang="ts">
/** Route wrapper for the Typewriter tool: sets the tab title and mounts <Typewriter />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.typewriter.name')}`,
  meta: [{ name: 'description', content: () => t('tools.typewriter.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.typewriter.tagline') }}</h1>
      <p class="lead">{{ t('tools.typewriter.description') }}</p>
    </header>

    <Typewriter />
  </section>
</template>
