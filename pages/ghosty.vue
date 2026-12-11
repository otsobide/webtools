<script setup lang="ts">
/** Route wrapper for the Ghosty tool: sets the tab title and mounts <Ghosty />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.ghosty.name')}`,
  meta: [{ name: 'description', content: () => t('tools.ghosty.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.ghosty.tagline') }}</h1>
      <p class="lead">{{ t('tools.ghosty.description') }}</p>
    </header>

    <Ghosty />
  </section>
</template>
