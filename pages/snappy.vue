<script setup lang="ts">
/** Route wrapper for the Snappy tool: sets the tab title and mounts <Snappy />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.snappy.name')}`,
  meta: [{ name: 'description', content: () => t('tools.snappy.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.snappy.tagline') }}</h1>
      <p class="lead">{{ t('tools.snappy.description') }}</p>
    </header>

    <Snappy />
  </section>
</template>
