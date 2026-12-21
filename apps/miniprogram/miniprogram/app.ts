import { initializeNavigation } from './utils/navigation'
import { refreshAuthResult } from './utils/auth'

App({
  onLaunch() {
    initializeNavigation()
  },

  onShow() { void refreshAuthResult() },

  globalData: {
    appName: '九辰保研',
  },
})
