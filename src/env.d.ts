interface ImportMetaEnv {
  readonly VITE_MEDIA_BASE_URL?: string
  readonly VITE_FAMILY_MEDIA_BASE_URL?: string
  /** The Inn's Worker, e.g. `http://localhost:8787`. The Inn's routes exist only when it is set. */
  readonly VITE_INN_API_URL?: string
  readonly VITE_TURNSTILE_SITE_KEY?: string
}
