declare const __DEV__: boolean
/** Extension name, defined in packageJson.name */
declare const __NAME__: string
declare const __BUILD_COMMIT__: string

declare module '*.webp' {
  const value: string
  export default value
}
