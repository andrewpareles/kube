import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { repoPath } from './testPaths.ts'

// Run the real composer in Chromium without starting a server or creating games.
test('suggestions fill an editable prompt without submitting and stay disabled during creation', async (t) => {
    const require = createRequire(repoPath('packages/website/package.json'))
    const { chromium } = require('playwright')
    const { build } = require('esbuild')
    const bundle = await build({
        stdin: { contents: `
            import { useRef, useState } from 'react'
            import { createRoot } from 'react-dom/client'
            import { CreateGamePrompt } from './app/create/CreateGamePrompt'

            const Composer = () => {
                const [input, setInput] = useState('')
                const [submittedInput, setSubmittedInput] = useState('')
                const textareaRef = useRef(null)
                return <>
                    <CreateGamePrompt input={input} isSubmitting={submittedInput.length > 0} textareaRef={textareaRef} onInputChange={setInput} onSubmit={async () => { setSubmittedInput(input) }} />
                    <output>{submittedInput}</output>
                </>
            }
            createRoot(document.getElementById('root')).render(<Composer />)
        `, resolveDir: repoPath('packages/website'), loader: 'tsx' },
        bundle: true, write: false, format: 'iife', jsx: 'automatic',
        tsconfig: repoPath('packages/website/tsconfig.json'),
    })
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error: Error) => errors.push(error.message))
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addStyleTag({ content: await readFile(repoPath('packages/website/app/site.css'), 'utf8') })
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const textarea = page.getByRole('textbox', { name: 'Describe your game' })
    const submitButton = page.getByRole('button', { name: 'Start building', includeHidden: true })
    await textarea.waitFor()
    assert.equal(await submitButton.isEnabled(), false)

    // Every idea remains a draft, focuses the input, and can replace an earlier draft on either layout.
    for (const width of [1280, 561, 560, 390, 320]) {
        await page.setViewportSize({ width, height: 900 })
        const isMobile = width <= 560
        assert.equal(await page.locator('.create-suggestions button:visible').count(), isMobile ? 2 : 3)
        for (const suggestion of [
            { label: 'Freeze Tag', prompt: 'Make freeze tag with powerups.' },
            { label: 'Zombie Survival', prompt: 'Make a zombies vs humans game with guns.' },
            { label: 'Combine Genres', prompt: 'Combine Subway Surfers and Flappy Bird.' },
        ]) {
            if (isMobile && suggestion.label === 'Combine Genres') continue
            await page.getByRole('button', { name: suggestion.label }).click()
            assert.equal(await textarea.inputValue(), suggestion.prompt)
            assert.equal(await textarea.evaluate((element: HTMLTextAreaElement) => element === document.activeElement), true)
            assert.equal(await page.locator('output').textContent(), '')
            assert.equal(await submitButton.isEnabled(), true)
            const textareaBounds = await textarea.boundingBox()
            const suggestionBounds = await page.getByRole('button', { name: suggestion.label }).boundingBox()
            assert.ok(textareaBounds && suggestionBounds)
            assert.ok(suggestionBounds.y > textareaBounds.y + textareaBounds.height)
        }
        const suggestionBounds = await page.locator('.create-suggestions button:visible').evaluateAll((buttons: HTMLButtonElement[]) => buttons.map(button => ({ top: button.getBoundingClientRect().top, right: button.getBoundingClientRect().right })))
        assert.ok(suggestionBounds.every(button => button.top === suggestionBounds[0].top && button.right <= width))
    }

    // Editing and Shift+Enter keep the draft local; Enter submits the edited text.
    await textarea.fill('Make freeze tag on the moon.')
    await textarea.press('Shift+Enter')
    assert.equal(await page.locator('output').textContent(), '')
    const editedPrompt = await textarea.inputValue()
    assert.ok(editedPrompt.includes('\n'))
    await textarea.press('Enter')
    await page.getByRole('button', { name: 'Start building' }).filter({ hasText: 'Opening Editor...' }).waitFor()
    assert.equal(await page.locator('output').textContent(), editedPrompt)
    assert.equal(await submitButton.isEnabled(), false)
    for (const suggestion of await page.locator('.create-suggestions button').all()) {
        assert.equal(await suggestion.isEnabled(), false)
    }
    assert.deepEqual(errors, [])
})
