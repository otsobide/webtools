<script setup lang="ts">
/** Route wrapper for the Mocky tool: sets the tab title and mounts <Mocky />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.mocky.name')}`,
  meta: [{ name: 'description', content: () => t('tools.mocky.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.mocky.tagline') }}</h1>
      <p class="lead">{{ t('tools.mocky.description') }}</p>
    </header>

    <Mocky />
  </section>
</template>
