import { copyFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const projectDir = fileURLToPath(new URL('../', import.meta.url))
const extensionDir = path.join(projectDir, 'chrome-extension')
const compiledWebpack = require('next/dist/compiled/webpack/webpack.js')
// Older Next releases initialize lazily; current releases already export webpack.
const { webpack } = compiledWebpack.init?.() ?? compiledWebpack
const { minify } = require('next/dist/compiled/terser')

// Next's webpack still defaults to a removed terser-webpack-plugin path.
// Use its bundled Terser directly and retain third-party license notices.
const minifier = {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('ExtensionMinifier', compilation => {
      compilation.hooks.processAssets.tapPromise({
        name: 'ExtensionMinifier',
        stage: webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE,
      }, async assets => {
        for (const [filename, source] of Object.entries(assets)) {
          if (!filename.endsWith('.js')) continue
          const licenses = new Set()
          const result = await minify(source.source().toString(), {
            ecma: 2020,
            module: true,
            format: {
              comments(_node, comment) {
                if (/^!|@preserve|@license|@cc_on/i.test(comment.value)) {
                  licenses.add(comment.type === 'comment2' ? `/*${comment.value}*/` : `//${comment.value}`)
                }
                return false
              },
            },
          })
          const licenseFile = `${filename}.LICENSE.txt`
          const banner = licenses.size ? `/*! For license information please see ${licenseFile} */\n` : ''
          compilation.updateAsset(filename, new webpack.sources.RawSource(banner + result.code), {
            minimized: true,
            ...(licenses.size ? { related: { license: licenseFile } } : {}),
          })
          if (licenses.size) compilation.emitAsset(licenseFile, new webpack.sources.RawSource([...licenses].join('\n\n') + '\n'))
        }
      })
    })
  },
}

const compiler = webpack({
  mode: 'production',
  context: projectDir,
  entry: './chrome-extension/receipt-account.jsx',
  target: ['web', 'es2020'],
  // MV3 allows only packaged scripts and forbids eval-based development output.
  devtool: false,
  experiments: { outputModule: true },
  output: {
    path: extensionDir,
    filename: 'receipt-account.js',
    module: true,
    library: { type: 'module' },
  },
  resolve: { extensions: ['.jsx', '.js', '.mjs'] },
  module: {
    rules: [{
      test: /\.jsx$/,
      exclude: /node_modules/,
      use: [{ loader: path.join(projectDir, 'scripts/extension-jsx-loader.cjs') }],
    }],
  },
  optimization: { splitChunks: false, runtimeChunk: false, minimizer: [minifier] },
  performance: false,
})

const stats = await new Promise((resolve, reject) => {
  compiler.run((error, result) => {
    compiler.close(closeError => {
      if (error || closeError) reject(error || closeError)
      else resolve(result)
    })
  })
})
if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true, errorDetails: true }))
if (stats.hasWarnings()) console.warn(stats.toString({ all: false, warnings: true }))

await copyFile(path.join(projectDir, 'ui/form-controls.css'), path.join(extensionDir, 'form-controls.css'))
const { assets } = stats.toJson({ all: false, assets: true, cachedAssets: true, relatedAssets: true })
const filenames = new Set(['form-controls.css'])
function collectAssets(items = []) {
  for (const asset of items) {
    if (asset.name) filenames.add(asset.name)
    collectAssets(asset.related)
    collectAssets(asset.children)
  }
}
collectAssets(assets)
for (const filename of [...filenames].sort()) console.log(`chrome-extension/${filename}`)
