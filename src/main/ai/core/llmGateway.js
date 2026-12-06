const { generateWithOpenAI, generateWithOpenAITools } = require('../providers/openaiProvider')
const { generateWithGemini, generateWithGeminiTools } = require('../providers/geminiProvider')
const { customChatProvider } = require('../providers/customChatProvider')

async function generateLLMResponse({ settings, systemPrompt, userPrompt }) {
  const provider = settings.provider || 'gemini'
  const model = settings.model
  const apiKey = settings.apiKey || ''

  if (provider === 'openai') {
    return generateWithOpenAI({ apiKey, model, systemPrompt, userPrompt })
  }

  if (provider === 'gemini') {
    return generateWithGemini({ apiKey, model, systemPrompt, userPrompt })
  }

  throw new Error(`Unsupported AI provider: ${provider}`)
}

const { setTimeout: delay } = require('node:timers/promises')

const RATE_LIMIT_RETRIES = 2

/**
 * Tool-calling request with retry on rate limits (429) and overload (503).
 * Waits 15 s, then 30 s, before giving up.
 */
async function generateWithTools(args) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await generateWithToolsOnce(args)
    } catch (err) {
      const message = String(err?.message || '')
      const retryable = /\((429|503)\)/.test(message) && !/per.?day|PerDay|insufficient_quota/i.test(message)
      if (!retryable || attempt >= RATE_LIMIT_RETRIES) {
        if (/\(429\)/.test(message)) {
          throw new Error(`Rate limit or quota reached for ${args?.settings?.provider || 'the AI provider'}. Wait a minute and try again. (${message.slice(0, 200)})`)
        }
        throw err
      }
      const waitMs = (attempt + 1) * 15000
      console.warn(`[llmGateway] Rate limited, retrying in ${waitMs / 1000}s...`)
      await delay(waitMs, undefined, { signal: args.signal })
    }
  }
}

async function generateWithToolsOnce({ settings, messages, tools, signal }) {
  const provider = settings.provider || 'gemini'
  const model = settings.model
  const apiKey = settings.apiKey || ''

  if (provider === 'openai') {
    return generateWithOpenAITools({ apiKey, model, messages, tools, signal })
  }

  if (provider === 'gemini') {
    return generateWithGeminiTools({ apiKey, model, messages, tools, signal })
  }

  throw new Error(`Unsupported AI provider for tool calling: "${provider}". Auto-Navigation requires Gemini or OpenAI. Please set a Gemini or OpenAI API key in Controls > AI Settings.`)
}

module.exports = { generateLLMResponse, generateWithTools }

