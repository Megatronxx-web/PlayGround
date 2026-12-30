import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectDir = dirname(fileURLToPath(import.meta.url))
const runtimeDir = process.env.RUNTIME_DIR
const captureURL = process.env.CAPTURE_URL
const captureDir = process.env.CAPTURE_DIR

function fail(message, code = 1) {
  const error = new Error(message)
  error.exitCode = code
  throw error
}
function timed(label, operation) {
  const started = Date.now()
  return Promise.resolve().then(operation).finally(() => {
    console.log(`[timing] ${label}: ${Date.now() - started} ms`)
  })
}
function navigationFailure(error) {
  return error?.name === 'TimeoutError' || /net::ERR_|ECONN|ENOTFOUND|EAI_AGAIN|browser has been closed|target closed|disconnected/i.test(error?.message || '')
}

let browser
let exitCode = 0
try {
  if (!runtimeDir || !captureURL || !captureDir) fail('RUNTIME_DIR, CAPTURE_URL, and CAPTURE_DIR are required.')
  let parsedURL
  try { parsedURL = new URL(captureURL) } catch { fail('CAPTURE_URL must be an absolute HTTP or HTTPS URL.') }
  if (!['http:', 'https:'].includes(parsedURL.protocol)) fail('CAPTURE_URL must use HTTP or HTTPS.')
  if (!isAbsolute(captureDir)) fail('CAPTURE_DIR must be an absolute path outside the project directory.')
  const resolvedCaptureDir = resolve(captureDir)
  const resolvedProjectDir = realpathSync(projectDir)
  if (resolvedCaptureDir === resolvedProjectDir || resolvedCaptureDir.startsWith(`${resolvedProjectDir}${sep}`)) {
    fail('CAPTURE_DIR must be outside the project directory.')
  }
  mkdirSync(resolvedCaptureDir, { recursive: true })

  const playwrightHome = join(process.env.HOME || '', '.local/share/omgithub-playwright')
  const require = createRequire(join(playwrightHome, 'package.json'))
  const { chromium } = require('playwright')
  const instrument = require(join(runtimeDir, 'scripts/wip-screenshots.cjs'))
  instrument.instrument({ chromium })
  const configPath = join(playwrightHome, process.platform === 'darwin' ? 'metal.json' : 'linux.json')
  const config = JSON.parse(readFileSync(configPath, 'utf8'))
  if (process.platform === 'linux') process.env.DISPLAY ||= `:${readFileSync(join(playwrightHome, 'display'), 'utf8').trim()}`

  browser = await timed('launch browser', () => chromium.launch({ ...config.browser.launchOptions, timeout: 30000 }).catch(error => {
    error.exitCode = 75
    throw error
  }))

  for (const [name, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    const page = await timed(`${name} page`, () => browser.newPage({ viewport: { width, height } }).catch(error => {
      error.exitCode = 75
      throw error
    }))
    page.setDefaultTimeout(30000)
    const pageErrors = []
    const responseErrors = []
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('response', response => {
      try {
        const responseURL = new URL(response.url())
        if (responseURL.origin === parsedURL.origin && response.status() >= 400 && !/\/favicon\.ico(?:$|\?)/i.test(responseURL.pathname + responseURL.search)) {
          responseErrors.push(`HTTP ${response.status()} ${response.url()}`)
        }
      } catch {}
    })

    let response
    try {
      response = await timed(`${name} navigation`, () => page.goto(captureURL, { waitUntil: 'load', timeout: 45000 }))
    } catch (error) {
      if (navigationFailure(error)) fail(`Temporary browser/navigation failure (${name}): ${error.message}`, 75)
      throw error
    }
    if (!response?.ok()) {
      const status = response?.status()
      fail(`Preview returned HTTP ${status ?? 'no response'} (${name}).`, !status || [408, 429, 500, 502, 503, 504].includes(status) ? 75 : 1)
    }

    await timed(`${name} rendered-content check`, async () => {
      await page.locator('body').waitFor({ state: 'visible' })
      await page.waitForFunction(() => {
        const game = document.querySelector('#game')
        const cover = document.querySelector('#cover')
        const menu = document.querySelector('#menu')
        if (!(game instanceof HTMLCanvasElement) || !(cover instanceof HTMLCanvasElement) || !menu) return false
        if (game.width < 2 || game.height < 2 || cover.width < 2 || cover.height < 2) return false
        const coverContext = cover.getContext('2d')
        if (!coverContext) return false
        const pixel = coverContext.getImageData(Math.floor(cover.width / 2), Math.floor(cover.height / 2), 1, 1).data
        return document.title === 'Anger American' &&
          menu.textContent.includes('ANGER') &&
          document.querySelectorAll('.char').length === 3 &&
          pixel[3] > 0
      }, null, { timeout: 10000 })
      await page.waitForFunction(() => document.fonts.status === 'loaded')
    }).catch(error => {
      fail(`The ${name} page did not render the Anger American game: ${error.message}`)
    })

    if (pageErrors.length) fail(`JavaScript error on ${name}: ${pageErrors.join('; ')}`)
    if (responseErrors.length) fail(`Failed same-origin resource on ${name}: ${responseErrors.join('; ')}`)

    await page.waitForTimeout(1000)
    const file = join(resolvedCaptureDir, `final-${name}.png`)
    try {
      await timed(`${name} screenshot`, () => page.screenshot({ path: file, timeout: 30000 }))
    } catch (error) {
      if (navigationFailure(error)) fail(`Temporary browser failure taking ${name} screenshot: ${error.message}`, 75)
      throw error
    }
    console.log(`Captured ${name}: ${file}`)
    await page.close()
  }
} catch (error) {
  console.error(error)
  exitCode = error.exitCode || 1
} finally {
  if (browser) {
    try { await timed('close browser', () => browser.close()) }
    catch (error) {
      console.error(`Could not close capture browser: ${error.message}`)
      if (!exitCode) exitCode = 75
    }
  }
}
process.exitCode = exitCode
