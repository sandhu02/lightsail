// Backend endpoints. The auth server and the chat server are separate hosts
// (VS Code dev tunnels: the forwarded port is part of the host name).

// Google sign-in (opened in a popup by `auth:start` in ipcHandlers.js).
const AUTH_SERVER_URL = 'https://gzmd3vmz-8080.inc1.devtunnels.ms'
const AUTH_URL = `${AUTH_SERVER_URL}/auth/google`

// Chat backend used by the Custom provider (customChatProvider.js).
const CHAT_SERVER_URL = 'https://gzmd3vmz-8000.inc1.devtunnels.ms'
const GET_SESSION_URL = `${CHAT_SERVER_URL}/getSession`
const GET_CHAT_URL = `${CHAT_SERVER_URL}/getChat`
const QUERY_URL = `${CHAT_SERVER_URL}/query`

// Dev tunnels show a "you are about to connect to a dev tunnel" page to
// browser requests; this header skips it (harmless on any other host).
const TUNNEL_HEADERS = { 'X-Tunnel-Skip-AntiPhishing-Page': 'true' }

module.exports = {
  TUNNEL_HEADERS,
  AUTH_SERVER_URL,
  AUTH_URL,
  CHAT_SERVER_URL,
  GET_SESSION_URL,
  GET_CHAT_URL,
  QUERY_URL
}