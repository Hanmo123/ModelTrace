/** Internal release gates, not CLI options or user configuration.
 * Keep the Worker implementation and stored settings intact for later reuse.
 * Disabled means no UI entry points and no application-layer proxy requests,
 * including when the settings file still contains an old authorization.
 */
export interface TuiFeatures {
  readonly workerProxy: boolean;
}
export const TUI_FEATURES: Readonly<TuiFeatures> = Object.freeze({
  workerProxy: false,
});
