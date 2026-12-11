<script setup lang="ts">
/** Route wrapper for the Padlock tool: sets the tab title and mounts <Padlock />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.padlock.name')}`,
  meta: [{ name: 'description', content: () => t('tools.padlock.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.padlock.tagline') }}</h1>
      <p class="lead">{{ t('tools.padlock.description') }}</p>
    </header>

    <Padlock />
  </section>
</template>
