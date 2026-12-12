/**
 * i18n.config.ts — vue-i18n runtime options.
 *
 * @nuxtjs/i18n v9 reads vue-i18n options such as the fallback locale only
 * from this file (found by default in the `i18n/` folder). Set as a module
 * option in nuxt.config.ts, `fallbackLocale` was silently ignored and any
 * missing key rendered raw instead of in English.
 */
export default defineI18nConfig(() => ({
  fallbackLocale: 'en',
}))
