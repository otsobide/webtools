<script setup lang="ts">
/** Route wrapper for the Chmody tool: sets the tab title and mounts <Chmody />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.chmody.name')}`,
  meta: [{ name: 'description', content: () => t('tools.chmody.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.chmody.tagline') }}</h1>
      <p class="lead">{{ t('tools.chmody.description') }}</p>
    </header>

    <Chmody />
  </section>
</template>
