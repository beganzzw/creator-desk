const swc = require('next/dist/build/swc')
let bindingsReady

module.exports = function extensionJsxLoader(source) {
  const done = this.async()
  bindingsReady ??= swc.loadBindings()
  bindingsReady.then(() => swc.transform(source, {
    filename: this.resourcePath,
    sourceMaps: false,
    swcrc: false,
    configFile: false,
    jsc: {
      target: 'es2020',
      parser: { syntax: 'ecmascript', jsx: true },
      transform: { react: { runtime: 'automatic', development: false } },
    },
    module: { type: 'es6' },
  })).then(({ code }) => done(null, code), error => done(error))
}
