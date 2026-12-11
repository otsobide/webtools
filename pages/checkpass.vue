<script setup lang="ts">
/** Route wrapper for the Checkpass tool: sets the tab title and mounts <Checkpass />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.checkpass.name')}`,
  meta: [{ name: 'description', content: () => t('tools.checkpass.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.checkpass.tagline') }}</h1>
      <p class="lead">{{ t('tools.checkpass.description') }}</p>
    </header>

    <Checkpass />
  </section>
</template>
