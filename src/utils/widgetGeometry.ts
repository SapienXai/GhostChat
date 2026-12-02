export const LAUNCHER_SIZE = 56
export const DEFAULT_PANEL_HEIGHT = 660
export const MIN_PANEL_HEIGHT = 320

export function clampLauncher(x: number, y: number, width: number, height: number) {
  return {
    x: Math.max(34, Math.min(x, width - 34)),
    y: Math.max(60, Math.min(y, height - 16))
  }
}

export function clampPanelWidth(size: number, width: number) {
  return Math.min(Math.max(size, 320), Math.min(680, width - 16))
}

export function clampPanelHeight(size: number, availableHeight: number) {
  return Math.min(Math.max(size, MIN_PANEL_HEIGHT), availableHeight)
}
