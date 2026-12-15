/** The small settings subset the page can render before the engine answers. */
import { DEFAULT_SETTINGS } from '../../lib/contracts.js'

export const initialClientSettings = () => ({
  autoMinutes: DEFAULT_SETTINGS.autoMinutes,
  refineMaxMinutes: DEFAULT_SETTINGS.refineMaxMinutes,
  translateTo: [...DEFAULT_SETTINGS.translateTo],
  overlayEnabled: DEFAULT_SETTINGS.overlayEnabled,
})
