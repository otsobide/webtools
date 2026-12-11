<script setup lang="ts">
/** Route wrapper for the Barcody tool: sets the tab title and mounts <Barcody />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.barcody.name')}`,
  meta: [{ name: 'description', content: () => t('tools.barcody.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.barcody.tagline') }}</h1>
      <p class="lead">{{ t('tools.barcody.description') }}</p>
    </header>

    <Barcody />
  </section>
</template>
