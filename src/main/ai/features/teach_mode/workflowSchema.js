/**
 * Workflow data model + validation / normalisation helpers.
 *
 * @typedef {Object} Workflow
 * @property {1}        schemaVersion
 * @property {string}   id
 * @property {string}   name
 * @property {string}   description
 * @property {'recording'|'upload'} source
 * @property {string}   startUrl
 * @property {string}   siteHost
 * @property {Param[]}  parameters
 * @property {string[]} guidelines - run-wide rules taken from the narration
 * @property {SignIn[]} signIns    - accounts used while teaching (passwords are in the OS keychain)
 * @property {Step[]}   steps
 * @property {Stats}    stats
 * @property {number}   createdAt
 * @property {number}   updatedAt
 *
 * @typedef {Object} Param
 * @property {string}  key
 * @property {string}  label
 * @property {string}  defaultValue
 * @property {boolean} sensitive
 *
 * @typedef {Object} Step
 * @property {string} id
 * @property {string} action
 * @property {string} description
 * @property {string=} url
 * @property {string=} value
 * @property {boolean=} pressEnter
 * @property {Target=} target          - recorded element (fixed controls only)
 * @property {boolean=} dynamic        - picks a run-dependent item (email, result, ...) by rule
 * @property {string=} selectionRule   - how to pick that item on each run
 * @property {string=} example         - the item picked while teaching (illustration only)
 * @property {string=} output          - what this step produces for later steps
 * @property {('password'|'code')=} secret - fills a password (from the saved sign-in) or a code the user types
 *
 * @typedef {Object} SignIn
 * @property {string} origin   - e.g. https://accounts.example.com; the password is only filled in there
 * @property {string} username
 *
 * @typedef {Object} Target
 * @property {string=} text
 * @property {string=} role
 * @property {string=} ariaLabel
 * @property {string=} placeholder
 * @property {string[]=} selectors
 *
 * @typedef {Object} Stats
 * @property {number} runCount
 * @property {number=} lastRunAt
 * @property {string=} lastRunStatus
 */

const crypto = require('crypto')
const { STEP_ACTIONS } = require('./teachModeTypes')

const SCHEMA_VERSION = 1
const PARAM_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g

function str(value, max = 500) {
  if (value === undefined || value === null) return ''
  return String(value).replace(/\s+/g, ' ').trim().slice(0, max)
}

function isHttpUrl(value) {
  try {
    const u = new URL(String(value || ''))
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch (_) {
    return false
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch (_) {
    return ''
  }
}

function toParamKey(value) {
  const key = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  return key || 'input'
}

function normalizeTarget(target) {
  if (!target || typeof target !== 'object') return undefined
  const out = {}
  const text = str(target.text, 120)
  const role = str(target.role, 40)
  const ariaLabel = str(target.ariaLabel, 120)
  const placeholder = str(target.placeholder, 120)
  if (text) out.text = text
  if (role) out.role = role
  if (ariaLabel) out.ariaLabel = ariaLabel
  if (placeholder) out.placeholder = placeholder
  if (Array.isArray(target.selectors)) {
    const selectors = target.selectors.map(s => String(s || '').slice(0, 300)).filter(Boolean).slice(0, 6)
    if (selectors.length) out.selectors = selectors
  }
  return Object.keys(out).length ? out : undefined
}

function normalizeStep(step) {
  if (!step || typeof step !== 'object') return null
  const action = STEP_ACTIONS.includes(step.action) ? step.action : null
  if (!action) return null
  const description = str(step.description, action === 'task' ? 2000 : 240)
  if (!description) return null

  const out = { id: str(step.id, 64) || crypto.randomUUID(), action, description }
  if (action === 'navigate') {
    const url = str(step.url, 2000)
    if (!url) return null
    out.url = url
  }
  if (step.secret === 'password' || step.secret === 'code') {
    // A password (filled from the saved sign-in) or a code (typed by the user): never a literal value
    out.secret = step.secret
  } else if (step.value !== undefined && step.value !== null && String(step.value) !== '') {
    out.value = String(step.value).slice(0, 2000)
  }
  if (step.pressEnter) out.pressEnter = true
  if (step.dynamic) {
    // The recorded element was only an example: never hint it on replay
    out.dynamic = true
    const rule = str(step.selectionRule, 400)
    const example = str(step.example, 200)
    if (rule) out.selectionRule = rule
    if (example) out.example = example
  } else {
    const target = normalizeTarget(step.target)
    if (target) out.target = target
  }
  const output = str(step.output, 200)
  if (output) out.output = output
  return out
}

function normalizeGuidelines(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map(g => str(g, 300)).filter(Boolean))].slice(0, 10)
}

/** http(s) origin of a URL ('' when it has none). */
function originOf(value) {
  try {
    const u = new URL(String(value || ''))
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : ''
  } catch (_) {
    return ''
  }
}

/** Sign-ins saved with the task: the site origin and username. The password lives in the OS keychain. */
function normalizeSignIns(list) {
  if (!Array.isArray(list)) return []
  const out = new Map()
  for (const item of list) {
    const origin = originOf(item?.origin)
    if (!origin || origin !== item.origin || out.has(origin)) continue
    out.set(origin, { origin, username: str(item.username, 200) })
  }
  return [...out.values()].slice(0, 5)
}

function normalizeParam(param) {
  if (!param || typeof param !== 'object') return null
  const key = toParamKey(param.key || param.label)
  const sensitive = Boolean(param.sensitive)
  return {
    key,
    label: str(param.label, 60) || key,
    defaultValue: sensitive ? '' : String(param.defaultValue ?? '').slice(0, 500),
    sensitive
  }
}

/** Returns the set of {{keys}} referenced in step values/urls/descriptions. */
function referencedParamKeys(steps) {
  const keys = new Set()
  for (const step of steps) {
    for (const field of [step.value, step.url, step.description, step.selectionRule]) {
      if (!field) continue
      for (const match of String(field).matchAll(PARAM_PATTERN)) keys.add(match[1])
    }
  }
  return keys
}

/**
 * Validates and normalises a workflow-like object. Throws on fatal problems.
 * @returns {Workflow}
 */
function validateWorkflow(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid workflow data.')

  const name = str(raw.name, 60)
  if (!name) throw new Error('Task name is required.')

  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map(normalizeStep).filter(Boolean)
  if (steps.length > 150) throw new Error('A saved task supports up to 150 plan steps. Group related actions into an outcome.')
  if (!steps.length) throw new Error('A task needs at least one step.')

  // Parameters: keep only referenced ones, add any referenced-but-undeclared ones
  const declared = new Map()
  for (const p of (Array.isArray(raw.parameters) ? raw.parameters : [])) {
    const param = normalizeParam(p)
    if (param && !declared.has(param.key)) declared.set(param.key, param)
  }
  const referenced = referencedParamKeys(steps)
  const parameters = []
  for (const key of referenced) {
    parameters.push(declared.get(key) || { key, label: key, defaultValue: '', sensitive: false })
  }

  const firstNavigate = steps.find(s => s.action === 'navigate' && isHttpUrl(s.url))
  const startUrl = isHttpUrl(raw.startUrl) ? String(raw.startUrl) : (firstNavigate?.url || '')
  if (!startUrl) throw new Error('Could not determine the website this task starts on.')

  const now = Date.now()
  const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {}

  return {
    schemaVersion: SCHEMA_VERSION,
    id: str(raw.id, 64) || crypto.randomUUID(),
    name,
    description: str(raw.description, 160),
    source: raw.source === 'upload' ? 'upload' : 'recording',
    startUrl,
    siteHost: hostOf(startUrl),
    parameters,
    guidelines: normalizeGuidelines(raw.guidelines),
    signIns: normalizeSignIns(raw.signIns),
    steps,
    stats: {
      runCount: Number.isFinite(stats.runCount) ? stats.runCount : 0,
      ...(stats.lastRunAt ? { lastRunAt: stats.lastRunAt } : {}),
      ...(stats.lastRunStatus ? { lastRunStatus: String(stats.lastRunStatus) } : {})
    },
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: now
  }
}

/** Replaces {{key}} placeholders with values. Unknown keys are left as-is. */
function substituteParams(text, values) {
  if (!text) return text
  return String(text).replace(PARAM_PATTERN, (whole, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole
  ))
}

module.exports = {
  SCHEMA_VERSION,
  PARAM_PATTERN,
  validateWorkflow,
  substituteParams,
  referencedParamKeys,
  toParamKey,
  isHttpUrl,
  hostOf,
  originOf
}
