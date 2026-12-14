// 浏览器端 API 封装：token 存 localStorage，与旧地图模块共用同一套键
const TOKEN_KEY = 'kinmap_token'
const USER_KEY = 'kinmap_user'

export const session = {
  token: '',
  user: null,
}

try {
  session.token = localStorage.getItem(TOKEN_KEY) || ''
  session.user = JSON.parse(localStorage.getItem(USER_KEY) || 'null')
} catch (e) {
  session.token = ''
  session.user = null
}

export function setSession(token, user) {
  session.token = token || ''
  session.user = user || null
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user))
    else localStorage.removeItem(USER_KEY)
  } catch (e) {}
  // 同步给旧地图模块（它有自己的 apiState）
  if (typeof window.saveSession === 'function') {
    window.saveSession(session.token, session.user)
  }
}

export function clearSession() {
  setSession('', null)
}

class ApiError extends Error {
  constructor(status, message, data) {
    super(message)
    this.status = status
    this.data = data
  }
}

export async function api(path, opts = {}) {
  const headers = {}
  let body = opts.body
  if (body !== undefined && body !== null && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  Object.assign(headers, opts.headers || {})
  if (session.token) headers.Authorization = 'Bearer ' + session.token

  const res = await fetch(path, { method: opts.method || 'GET', headers, body })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch (e) {
    data = null
  }
  if (res.ok) return data
  if (res.status === 401) clearSession()
  const detail = data && data.detail
  let msg = detail && (detail.message || detail)
  if (!msg || typeof msg !== 'string') msg = '请求失败（' + res.status + '）'
  throw new ApiError(res.status, msg, data)
}