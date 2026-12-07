declare module "*.html" {
  const text: string
  export default text
}

declare module "*.md" {
  const text: string
  export default text
}

declare module "*.svg" {
  const text: string
  export default text
}

declare module "*.png" {
  const data: ArrayBuffer
  export default data
}

declare module "*.woff2" {
  const data: ArrayBuffer
  export default data
}
