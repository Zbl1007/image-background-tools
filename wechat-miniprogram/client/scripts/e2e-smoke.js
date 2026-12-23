import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import automator from 'miniprogram-automator'

const projectPath = fileURLToPath(new URL('..', import.meta.url))
const outputDir = join(projectPath, '.e2e')

async function smoke() {
  const miniProgram = await automator.launch({
    cliPath: '/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
    projectPath,
  })

  try {
    const errors = []
    miniProgram.on('console', (log) => {
      if (log.type === 'error' || log.level === 'error') errors.push(log)
    })
    miniProgram.on('exception', (error) => errors.push(error))

    await mkdir(outputDir, { recursive: true })
    const landmarks = { cutout: '.portrait-sheet', stitch: '.stage-empty', collage: '.collage-paper', pdf: '.stage-empty' }
    for (const [tab, landmark] of Object.entries(landmarks)) {
      const path = `pages/${tab}/index`
      const page = await miniProgram.switchTab(`/${path}`)
      assert.equal(page?.path?.replace(/^\//, ''), path, `未进入 ${path}`)
      await page.waitFor(landmark)

      await miniProgram.screenshot({ path: join(outputDir, `${tab}.png`) })
      console.log(`ok ${tab}`)
    }

    const privacyPath = 'pages/privacy/index'
    const privacy = await miniProgram.navigateTo(`/${privacyPath}`)
    assert.equal(privacy?.path?.replace(/^\//, ''), privacyPath, `未进入 ${privacyPath}`)
    await privacy.waitFor('.privacy-page')
    await miniProgram.screenshot({ path: join(outputDir, 'privacy.png') })
    console.log('ok privacy')

    assert.equal(errors.length, 0, `小程序控制台错误\n${JSON.stringify(errors, null, 2)}`)
  } finally {
    await miniProgram.disconnect()
  }
}

smoke().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
