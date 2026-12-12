/**
 * Passwords for the sign-ins saved with Teach Mode tasks, in the OS keychain (keytar).
 * workflows.json keeps only each sign-in's origin and username.
 * One keychain entry per task and site: account "<workflowId> <origin>".
 */

const keytar = require('keytar')
const { app } = require('electron')

class TaskSecretsStore {
  constructor() {
    this.serviceName = `${app.getName()}-tasks`
  }

  _account(workflowId, origin) {
    return `${workflowId} ${origin}`
  }

  async savePassword(workflowId, origin, password) {
    const value = String(password || '')
    if (!workflowId || !origin || !value) throw new Error('Nothing to save.')
    await keytar.setPassword(this.serviceName, this._account(workflowId, origin), value)
  }

  async getPassword(workflowId, origin) {
    try {
      return (await keytar.getPassword(this.serviceName, this._account(workflowId, origin))) || ''
    } catch (err) {
      console.error('[TaskSecrets] keychain read failed:', err)
      return ''
    }
  }

  async forget(workflowId, origin) {
    try {
      await keytar.deletePassword(this.serviceName, this._account(workflowId, origin))
    } catch (err) {
      console.error('[TaskSecrets] keychain delete failed:', err)
    }
  }

  /** Removes every saved password of a task (when the task is deleted). */
  async forgetAll(workflowId) {
    try {
      const prefix = `${workflowId} `
      const entries = await keytar.findCredentials(this.serviceName)
      await Promise.all(entries.filter(e => e.account.startsWith(prefix)).map(e => keytar.deletePassword(this.serviceName, e.account)))
    } catch (err) {
      console.error('[TaskSecrets] keychain cleanup failed:', err)
    }
  }

  /**
   * The task's saved sign-ins that still have a password in the keychain.
   * @returns {Promise<{ origin: string, username: string, password: string }[]>}
   */
  async credentialsFor(workflow) {
    const list = Array.isArray(workflow?.signIns) ? workflow.signIns : []
    const withPasswords = await Promise.all(list.map(async s => ({ ...s, password: await this.getPassword(workflow.id, s.origin) })))
    return withPasswords.filter(s => s.password)
  }
}

module.exports = { TaskSecretsStore }
