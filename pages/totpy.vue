<script setup lang="ts">
/** Route wrapper for the Totpy tool: sets the tab title and mounts <Totpy />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.totpy.name')}`,
  meta: [{ name: 'description', content: () => t('tools.totpy.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.totpy.tagline') }}</h1>
      <p class="lead">{{ t('tools.totpy.description') }}</p>
    </header>

    <Totpy />
  </section>
</template>
