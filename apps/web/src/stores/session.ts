import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import { api, ApiError, SessionChangedError } from '../api'

export interface Account {
  id: string
  username: string
  email: string
  isAdmin: boolean
  isActive: boolean
}

export const useSession = defineStore('session', () => {
  const account = shallowRef<Account | null>(null)
  const status = shallowRef<'checking' | 'authenticated' | 'anonymous' | 'error'>('checking')
  const logoutFailed = shallowRef(false)
  const sessionLost = shallowRef(false)
  const privacyEpoch = shallowRef(0)
  let generation = 0
  let version: string | null = null
  let verification: Promise<void> | undefined

  function clear(next: typeof status.value, keepAccount = false) {
    generation++
    if (!keepAccount) {
      privacyEpoch.value++
      account.value = null
    }
    status.value = next
  }

  function accept(value: Account) {
    sessionLost.value = false
    // Explicitly retain only public account fields, never a session secret.
    const { id, username, email, isAdmin, isActive } = value
    account.value = { id, username, email, isAdmin, isActive }
    status.value = 'authenticated'
  }

  function rejectSession() {
    sessionLost.value = account.value !== null
    clear('anonymous')
  }

  function verify() {
    if (verification) return verification
    clear('checking', true)
    const current = generation
    verification = (async () => {
      try {
        const result = await api<Account>('/account')
        if (current === generation) {
          if (account.value && (account.value.id !== result.value.id || version !== result.version))
            privacyEpoch.value++
          version = result.version
          accept(result.value)
        }
      } catch (error) {
        if (current === generation) {
          if (error instanceof ApiError && error.status === 401) rejectSession()
          else clear('error', true)
        }
      } finally {
        verification = undefined
      }
    })()
    return verification
  }

  async function invalidate() {
    clear('checking')
    // A verification already in flight belongs to the old generation.
    await verification
    await verify()
  }

  function prepareLogin() {
    // A failed account switch must not redirect the login page to the old account.
    clear('anonymous')
    sessionLost.value = false
    logoutFailed.value = false
  }

  async function login(
    identifier: string,
    password: string,
    registration?: { id: string; version: string | null },
  ) {
    prepareLogin()
    let result = await api<Account>(
      '/auth/web/login',
      {
        method: 'POST',
        body: JSON.stringify({ identifier, password, deviceName: 'Navigateur web' }),
      },
      registration?.version,
    )
    if (registration) {
      // A successful login response alone does not prove the browser accepted the cookie.
      result = await api<Account>('/account', {}, result.version)
      if (result.value.id !== registration.id) throw new SessionChangedError('Session changed')
    }
    version = result.version
    accept(result.value)
  }

  function changePassword(currentPassword: string, password: string) {
    return request<void>('/account/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword, password }),
    })
  }

  async function logout() {
    clear('checking')
    try {
      await api<void>('/auth/logout', { method: 'POST' }, version)
      logoutFailed.value = false
      clear('anonymous')
    } catch (error) {
      if (error instanceof SessionChangedError) {
        await invalidate()
      } else if (error instanceof ApiError && error.status === 401) {
        logoutFailed.value = false
        clear('anonymous')
      } else {
        // Retry this logout's generation, never a replacement from another tab.
        if (error instanceof ApiError) version = error.version
        logoutFailed.value = true
        clear('error')
      }
    }
  }

  async function request<T>(
    path: string,
    options?: RequestInit,
    onHeaders?: (headers: Headers) => void,
  ) {
    const current = privacyEpoch.value
    try {
      const result = await api<T>(path, options, version)
      // A same-session check hides the form but must not discard a committed write's response.
      if (current !== privacyEpoch.value) throw new DOMException('Session changed', 'AbortError')
      onHeaders?.(result.headers)
      return result.value
    } catch (error) {
      if (current === privacyEpoch.value) {
        if (error instanceof SessionChangedError) await invalidate()
        else if (error instanceof ApiError && error.status === 401) rejectSession()
      }
      throw error
    }
  }

  return {
    account,
    status,
    logoutFailed,
    sessionLost,
    privacyEpoch,
    verify,
    invalidate,
    prepareLogin,
    // Pinia instruments top-level actions and publishes their arguments to DevTools.
    // Keep credentials out of that timeline, including the serialized request body.
    credentials: { login, changePassword },
    logout,
    request,
  }
})
