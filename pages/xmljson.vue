<script setup lang="ts">
/** Route wrapper for the XmlJson tool: sets the tab title and mounts <XmlJson />. */
const { t } = useI18n()

useHead({
  title: () => `Cervantic · ${t('tools.xmljson.name')}`,
  meta: [{ name: 'description', content: () => t('tools.xmljson.description') }],
})
</script>

<template>
  <section class="page">
    <header class="page-header">
      <h1>{{ t('tools.xmljson.tagline') }}</h1>
      <p class="lead">{{ t('tools.xmljson.description') }}</p>
    </header>

    <XmlJson />
  </section>
</template>
