<script setup lang="ts">
/** Route wrapper for the Flippy tool: sets the tab title and mounts <Flippy />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.flippy.name')}`,
  meta: [{ name: 'description', content: () => t('tools.flippy.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.flippy.tagline') }}</h1>
      <p class="lead">{{ t('tools.flippy.description') }}</p>
    </header>

    <Flippy />
  </section>
</template>
