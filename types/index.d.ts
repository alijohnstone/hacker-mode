// What Hacker Mode keeps in the session's state: whether the
// "Open Hacker Mode" link row above the prompt is showing.
declare module 'claude-code' {
  interface PluginState {
    'hacker-mode': { isLinkShown: IsLinkShown }
  }
}
export type IsLinkShown = boolean
