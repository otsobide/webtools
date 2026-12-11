<script setup lang="ts">
/** Route wrapper for the Subby tool: sets the tab title and mounts <Subby />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.subby.name')}`,
  meta: [{ name: 'description', content: () => t('tools.subby.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.subby.tagline') }}</h1>
      <p class="lead">{{ t('tools.subby.description') }}</p>
    </header>

    <Subby />
  </section>
</template>
