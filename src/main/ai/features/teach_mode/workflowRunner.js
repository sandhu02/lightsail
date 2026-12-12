/**
 * Builds everything the auto-nav orchestrator needs to replay a saved workflow:
 * parameter substitution, the plan goal prompt, and per-step target hints.
 */

const { substituteParams } = require('./workflowSchema')
const { MAX_STEPS } = require('../auto_nav/autoNavTypes')
const { resolveTargetIndex } = require('./targetResolver')

// Tools that move the plan forward (scroll / wait / read are "helper" moves)
const PROGRESS_TOOLS = new Set(['click', 'type_text', 'navigate', 'select_option', 'copy_to_clipboard', 'paste_text', 'go_back'])
const HINT_ACTIONS = new Set(['click', 'type', 'select', 'paste', 'copy'])

/**
 * Resolves run-time parameter values. Sensitive values must be supplied by the caller.
 * @returns {Record<string,string>}
 */
function resolveParamValues(workflow, provided = {}) {
  const values = {}
  for (const p of workflow.parameters || []) {
    const given = provided && Object.prototype.hasOwnProperty.call(provided, p.key) ? String(provided[p.key] ?? '') : ''
    if (p.sensitive) {
      if (!given) throw new Error(`"${p.label}" is required to run this task.`)
      values[p.key] = given
    } else {
      values[p.key] = given || p.defaultValue || ''
    }
  }
  return values
}

function substituteSteps(workflow, values) {
  return workflow.steps.map(step => ({
    ...step,
    url: step.url ? substituteParams(step.url, values) : step.url,
    value: step.value !== undefined ? substituteParams(step.value, values) : step.value,
    description: substituteParams(step.description, values),
    selectionRule: step.selectionRule ? substituteParams(step.selectionRule, values) : step.selectionRule
  }))
}

function describeStep(step, i) {
  let line = `${i + 1}. ${step.description}`
  const extras = []
  if (step.action === 'navigate' && step.url && !step.description.includes(step.url)) extras.push(`URL: ${step.url}`)
  if ((step.action === 'type' || step.action === 'select') && step.value !== undefined && !step.description.includes(step.value)) {
    extras.push(`value: "${step.value}"`)
  }
  if (step.secret === 'password') extras.push('LightSail fills in the saved password, or asks the user; never type a password yourself')
  if (step.secret === 'code') extras.push('the user types the code when asked; never type one yourself')
  if (step.pressEnter && !/enter/i.test(step.description)) extras.push('then press Enter')
  if (!step.dynamic && step.target?.text && !step.description.includes(step.target.text)) extras.push(`element text: "${step.target.text}"`)
  if (extras.length) line += ` (${extras.join('; ')})`
  if (step.dynamic) {
    line += `\n   Decide on this run: ${step.selectionRule || "choose the item that matches this step's intent on the current page."}`
    if (step.example) line += `\n   While teaching, the user opened "${step.example}" only as an example. Do not pick it again unless it is the item that matches the rule now.`
  }
  if (step.output) line += `\n   Keep for later steps (save_note): ${step.output}`
  return line
}

/** Accounts the task signs in with. Only the site and username: passwords never go into a prompt. */
function describeSignIns(credentials) {
  if (!credentials.length) return ''
  const accounts = credentials.map(c => `- ${c.origin.replace(/^https?:\/\//, '')}${c.username ? `: ${c.username}` : ''}`)
  return `Saved sign-ins: when one of these sites asks you to sign in, use its account. LightSail fills in the saved password by itself as soon as the password field is on the screen: type the username or email if the page asks for it, leave the password field alone, then submit. If the site is already signed in, skip the sign-in steps.
${accounts.join('\n')}
`
}

function buildWorkflowGoalPrompt(workflow, steps, credentials = []) {
  const guidelines = (workflow.guidelines || []).filter(Boolean)
  return `Perform this saved task that the user taught the browser. Follow the plan in order, but think about each step: it describes intent, not a fixed click path.
The user demonstrated the task once with example data. Pages now show current data: emails, search results, items and their contents differ from the teaching session. Pick every run-dependent item by the step's rule on the current page (for example, the newest unread matching email), never by what was opened while teaching.
Derive search queries, research, summaries, subjects, bodies and documents from what you find on this run. For each outcome, take the browser actions needed to reach and verify it. Preserve the user's topic, recipients, formatting and destinations. If a step would submit a payment, send a message, or delete data, do it only because it is an explicit plan step.
If the task cannot be completed (login required, missing element, or nothing matches a step's rule), call done with success=false and explain briefly.

Task: ${workflow.name}
${workflow.description ? `About: ${workflow.description}\n` : ''}${guidelines.length ? `Rules for every run:\n${guidelines.map(g => `- ${g}`).join('\n')}\n` : ''}${describeSignIns(credentials)}The browser tab has already been opened at ${workflow.startUrl} (if step 1 only opens that page, it is already done).

Plan:
${steps.map(describeStep).join('\n')}

Call done when the final step is complete, with a one-line summary.`
}

/**
 * Returns a beforeStep hook for AgentOrchestrator that hints which element matches
 * the next plan step's recorded target.
 */
function sameUrl(a, b) {
  const clean = u => String(u || '').replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase()
  return clean(a) === clean(b)
}

function createHintProvider(steps, startUrl) {
  const skipFirst = steps[0]?.action === 'navigate' && sameUrl(steps[0].url, startUrl) ? 1 : 0
  return async ({ webContents, executedActions }) => {
    const done = executedActions.filter(a => a.success && PROGRESS_TOOLS.has(a.tool)).length
    const progress = Math.min(steps.length, skipFirst + done)
    const hints = []
    for (let i = progress; i < Math.min(steps.length, progress + 2); i++) {
      const step = steps[i]
      if (!HINT_ACTIONS.has(step.action) || step.dynamic || !step.target) continue
      const index = await resolveTargetIndex(webContents, step.target)
      if (index !== null) {
        const label = step.target.text || step.target.ariaLabel || step.target.placeholder || step.description
        hints.push(`plan step ${i + 1}'s recorded target ("${String(label).slice(0, 60)}") is likely element [${index}]`)
      }
    }
    return hints.length ? `Hint: ${hints.join('; ')}. Verify before acting.` : null
  }
}

/**
 * @param {Object} workflow
 * @param {Record<string,string>} providedParams
 * @param {{ origin: string, username: string }[]} [credentials] - saved sign-ins (only origin and username are used here)
 */
function prepareRun(workflow, providedParams, credentials = []) {
  const values = resolveParamValues(workflow, providedParams)
  const steps = substituteSteps(workflow, values)
  return {
    steps,
    // Values the agent may type into a password / code field (sensitive inputs entered for this run)
    goalSecrets: (workflow.parameters || []).filter(p => p.sensitive).map(p => values[p.key]).filter(Boolean),
    goalPrompt: buildWorkflowGoalPrompt(workflow, steps, credentials),
    maxSteps: Math.min(300, Math.max(MAX_STEPS, steps.length * 6)),
    beforeStep: steps.some(step => step.action === 'task') ? undefined : createHintProvider(steps, workflow.startUrl)
  }
}

module.exports = { prepareRun, resolveParamValues, buildWorkflowGoalPrompt }
