declare module "*.html" {
  const text: string
  export default text
}

declare module "*.woff2" {
  const data: ArrayBuffer
  export default data
}
