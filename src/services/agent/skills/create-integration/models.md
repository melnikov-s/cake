# Models and authentication

Expose models.catalog for a selectable model. See [minimal.ts](minimal.ts). Return providers, models keyed by provider and id, and defaults with provider and modelId. IDs may overlap other integrations. A fixed-model service can expose a single named model. Keep catalog requests lazy, honor refresh and signal, and don't contact unrelated providers.

Declare typed option descriptors (string, number, boolean or select) on the catalog or model. Validate IDs, access, choices and limits in models.validate. Consume request.model in create/open. Implement session.configure for actual live changes; never change integration in place. models.inherit may map a parent selection to supported settings or return undefined.

For interactive auth, list the provider even while signed out, with authenticated: false and supported authTypes. Handle login/logout in models.authenticate. Use interaction.request for secret or manual_code, interaction.notify for auth_url, device_code or progress. Respect missing interaction, dismissed prompts and AbortSignal. Use the vendor's secure credential store, not source, presets, options, logs or snapshots. Test a canceled login, refresh after success, and logout without exposing secrets.
