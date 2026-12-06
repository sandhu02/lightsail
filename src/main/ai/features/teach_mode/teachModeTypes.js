/**
 * Shared constants for Teach Mode (recording → analysis → saved workflow → run).
 */

const TEACH_STATE = {
  IDLE: 'idle',
  RECORDING: 'recording',
  ANALYZING: 'analyzing'
}

const DRAFT_PHASE = {
  UPLOADING: 'uploading',
  PROCESSING: 'processing',
  ANALYZING: 'analyzing',
  READY: 'ready',
  INVALID: 'invalid',
  ERROR: 'error'
}

const LIMITS = {
  MAX_RECORDING_MS: 10 * 60 * 1000,
  MAX_RAW_EVENTS: 300,
  MAX_FRAMES_IN_MEMORY: 120,
  MAX_FRAMES_PER_ANALYSIS: 24,
  HEARTBEAT_FRAME_MS: 2000,
  FRAME_WIDTH: 1024,
  FRAME_JPEG_QUALITY: 70,
  MAX_UPLOAD_BYTES: 200 * 1024 * 1024,
  MAX_SAVED_WORKFLOWS: 100,
  MIN_ACTIONS: 2
}

const STEP_ACTIONS = ['navigate', 'click', 'type', 'select', 'press_key', 'scroll', 'wait', 'copy', 'paste', 'task']

const UPLOAD_MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime'
}

const TASKS_SCREEN_PATH = 'src/renderer/components/TasksScreen.html'

module.exports = {
  TEACH_STATE,
  DRAFT_PHASE,
  LIMITS,
  STEP_ACTIONS,
  UPLOAD_MIME_TYPES,
  TASKS_SCREEN_PATH
}
