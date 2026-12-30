import { locks } from 'node:worker_threads'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createMemoryHistory } from 'vue-router'
import { api, sessionVersionKey } from './api'
import App from './App.vue'
import { makeRouter } from './router'
import { useSession } from './stores/session'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

const alice = {
  id: 'alice',
  username: 'Alice',
  email: 'alice@example.test',
  isAdmin: false,
  isActive: true,
}
const folder = {
  id: 'private',
  name: 'Dossier privé Alice',
  kind: 'folder',
  size: null,
  addedAt: '2026-10-24T12:00:00Z',
}

function browse(
  elements: (typeof folder)[] = [],
  current: typeof folder | null = null,
  capabilities: { canRename?: boolean } = {},
) {
  return Response.json({
    context: {
      space: { kind: 'personal' },
      element: current,
      ancestors: [],
      capabilities: { canAdd: true },
    },
    entries: elements.map((element) => ({ element, capabilities })),
  })
}

function pendingResponse<T = Response>() {
  let resolve!: (response: T) => void
  const promise = new Promise<T>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}

async function open(path = '/', history = createMemoryHistory()) {
  const pinia = createPinia()
  const router = makeRouter(pinia, history)
  await router.push(path)
  const page = mount(App, { attachTo: document.body, global: { plugins: [pinia, router] } })
  await flushPromises()
  return { page, router, pinia }
}

it('reports the restored name and root fallback and disables a refused restoration still listed by the server', async () => {
  const entries = ['photos', 'expired'].map((id) => ({
    id,
    deletionId: `first-${id}`,
    element: { ...folder, id, name: id },
    originalPath: '/Archives',
    deletedAt: folder.addedAt,
  }))
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return Response.json(alice)
    if (path === '/api/spaces/personal/trash') return Response.json(entries)
    if (path === '/api/trash/photos/restore') {
      entries.shift()
      return Response.json({ ...folder, name: 'photos (1)', parentId: null })
    }
    return new Response(null, { status: 404 })
  })
  const { page } = await open('/corbeille')
  expect(page.text()).toContain('/Archives')
  await page.get('input[type="checkbox"]').setValue(true)
  await page
    .findAll('button')
    .find((button) => button.text() === 'Restaurer')!
    .trigger('click')
  await flushPromises()
  expect(page.text()).toContain('photos (1) » à la racine')
  expect(page.get('[role="alert"]').text()).toContain('expired')
  await page.get('input[type="checkbox"]').setValue(true)
  expect(
    page
      .findAll('button')
      .some((button) => button.text() === 'Restaurer' && !button.element.disabled),
  ).toBe(false)
  entries[0]!.deletionId = 'second-deletion'
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  await page.get('section li input').setValue(true)
  expect(
    page.findAll('button').find((button) => button.text() === 'Restaurer')!.element.disabled,
  ).toBe(false)
})

it('uses the server date for expiry, confirms purges and retries only remaining entries', async () => {
  const entries = ['old', 'recent'].map((id, index) => ({
    id,
    deletionId: `deletion-${id}`,
    element: { ...folder, id, name: id },
    originalPath: '/',
    deletedAt: `2026-01-01T12:00:0${index}Z`,
  }))
  const writes: string[] = []
  const firstPurge = pendingResponse<void>()
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (options.method === 'DELETE') {
      writes.push(path)
      if (writes.length === 1) await firstPurge.promise
      if (writes.length === 2) return new Response(null, { status: 403 })
      entries.shift()
      return new Response(null, { status: 204 })
    }
    return Response.json(entries, { headers: { Date: 'Sat, 31 Jan 2026 12:00:00 GMT' } })
  })
  const { page, router } = await open('/corbeille')
  const click = async (label: string, scope = 'main') => {
    Array.from(document.querySelectorAll<HTMLButtonElement>(`${scope} button`))
      .find((button) => button.textContent?.trim() === label)!
      .click()
    await flushPromises()
  }
  expect(page.get('section li:first-child').text()).toContain('Restauration indisponible')
  expect(page.get('section li:last-child').text()).not.toContain('Restauration indisponible')
  await page.get('section li input').setValue(true)
  await click('Supprimer définitivement')
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('recent')
  await click('Annuler', '[role="dialog"]')
  await click('Vider la corbeille')
  expect(writes).toEqual([])
  await click('Vider définitivement', '[role="dialog"]')
  await router.push('/')
  expect(router.currentRoute.value.path).toBe('/corbeille')
  firstPurge.resolve()
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('recent')
  await page.get('section li input').setValue(true)
  await click('Supprimer définitivement')
  await click('Supprimer définitivement', '[role="dialog"]')
  expect(writes).toEqual([
    '/api/trash/old?deletionId=deletion-old',
    '/api/trash/recent?deletionId=deletion-recent',
    '/api/trash/recent?deletionId=deletion-recent',
  ])
  expect(page.text()).toContain('Votre corbeille est vide')
  await router.push('/')
  expect(router.currentRoute.value.path).toBe('/')
})

const device = {
  id: 'phone',
  deviceName: 'Téléphone',
  isCurrent: false,
  createdAt: '2026-10-20T10:00:00Z',
  lastSeenAt: '2026-10-23T11:00:00Z',
  expiresAt: '2026-11-22T11:00:00Z',
}

it('refreshes devices on focus and ignores a stale list arriving after verification', async () => {
  const stale = pendingResponse()
  let reads = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return Response.json(alice)
    if (path === '/api/account/sessions')
      return ++reads === 1 ? stale.promise : Response.json([device])
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/compte')
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  stale.resolve(Response.json([{ ...device, deviceName: 'Ancien appareil' }]))
  await flushPromises()
  expect(page.text()).toContain('Téléphone')
  expect(page.text()).not.toContain('Ancien appareil')
})

it.each([
  { action: 'Nouveau dossier', nextUser: 'Bob' },
  { action: 'Renommer', nextUser: 'Alice' },
])('keeps $action until $nextUser starts a new session', async ({ action, nextUser }) => {
  let offline = false
  let account = alice
  const writes: string[] = []
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (options.method && options.method !== 'GET') writes.push(path)
    if (offline) throw new TypeError('offline')
    if (path === '/api/account') return Response.json(account)
    if (path.startsWith('/api/spaces/personal/browse?')) {
      if (account.id !== alice.id) return browse()
      return browse([{ ...folder, id: 'other', name: 'Archives' }, folder], null, {
        canRename: true,
      })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  if (action === 'Renommer')
    await page.get(`input[aria-label="Sélectionner ${folder.name}"]`).setValue(true)
  await page
    .findAll('button')
    .find((button) => button.text() === action)!
    .trigger('click')
  await flushPromises()
  const field = () => document.querySelector<HTMLInputElement>('#element-name')
  const input = field()!
  expect(input.value).toBe(action === 'Renommer' ? folder.name : '')
  input.value = 'Brouillon privé'
  input.dispatchEvent(new Event('input', { bubbles: true }))

  async function disconnect() {
    offline = true
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(field()).toBeNull()
    expect(page.get('[role="alert"]').text()).toContain('Impossible de vérifier')
  }

  async function reconnect() {
    offline = false
    await page
      .findAll('button')
      .find((button) => button.text() === 'Réessayer')!
      .trigger('click')
    await flushPromises()
  }

  await disconnect()
  await reconnect()
  expect(field()?.value).toBe('Brouillon privé')
  if (action === 'Renommer')
    expect(field()?.closest('[role="dialog"]')?.textContent).toContain(folder.name)

  await disconnect()
  if (nextUser === 'Bob') account = { ...alice, id: 'bob', username: 'Bob' }
  else {
    // Another tab logged Alice in again; retry before its storage event arrives.
    localStorage.setItem(sessionVersionKey, 'replacement-session')
  }
  await reconnect()
  expect(page.text()).toContain(nextUser)
  expect(field()).toBeNull()
  expect(writes).toEqual([])
})

it('blocks revocation during a password change and keeps offline input until explicit retry', async () => {
  const retry = pendingResponse()
  let writes = 0
  let offline = false
  vi.stubGlobal('fetch', async (path: string) => {
    if (offline) throw new TypeError('offline')
    if (path === '/api/account') return Response.json(alice)
    if (path === '/api/account/sessions') return Response.json([device])
    if (path === '/api/account/password') {
      if (++writes === 1) throw new TypeError('offline')
      return retry.promise
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/compte')
  await page.get('input[autocomplete="current-password"]').setValue('current-secret')
  await page.get('input[autocomplete="new-password"]').setValue('new-secret-123')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('Changement non confirmé')
  offline = true
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(page.text()).not.toContain('Téléphone')
  offline = false
  await page.get('main button').trigger('click')
  await flushPromises()
  const current = page.get<HTMLInputElement>('input[autocomplete="current-password"]')
  const next = page.get<HTMLInputElement>('input[autocomplete="new-password"]')
  expect(current.element.value).toBe('current-secret')
  expect(next.element.value).toBe('new-secret-123')
  expect(writes).toBe(1)
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.get('li button').attributes('disabled')).toBeDefined()
  retry.resolve(new Response(null, { status: 204 }))
  await flushPromises()
  expect(page.text()).toContain('Mot de passe modifié')
  expect(current.element.value).toBe('')
  expect(next.element.value).toBe('')
})

it('keeps the account open and clears both secrets when the current password is refused', async () => {
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return Response.json(alice)
    if (path === '/api/account/sessions') return Response.json([])
    if (path === '/api/account/password')
      return Response.json({ error: 'incorrect_password' }, { status: 400 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, pinia } = await open('/compte')
  const actions: string[] = []
  useSession(pinia).$onAction(({ args }) => actions.push(JSON.stringify(args)))
  const current = page.get<HTMLInputElement>('input[autocomplete="current-password"]')
  const next = page.get<HTMLInputElement>('input[autocomplete="new-password"]')
  await current.setValue('wrong-password')
  await next.setValue('replacement-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('mot de passe actuel est incorrect')
  expect(page.text()).toContain(alice.email)
  expect(actions.join()).not.toMatch(/wrong-password|replacement-password/)
  expect(current.element.value).toBe('')
  expect(next.element.value).toBe('')
})

it('verifies the server session at startup and removes private content when a refreshed session is rejected', async () => {
  let revoked = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/account')
        return revoked ? new Response('', { status: 401 }) : Response.json(alice)
      if (path.startsWith('/api/spaces/personal/browse?')) return browse([folder])
      throw new Error(`Unexpected request: ${path}`)
    }),
  )
  const { page, router } = await open()
  expect(page.text()).toContain('Dossier privé Alice')
  revoked = true
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/connexion')
  expect(page.find('input[name="identifier"]').exists()).toBe(true)
  expect(page.get('[role="alert"]').text()).toContain('Votre session n’est plus valide')
  expect(page.text()).not.toContain('Dossier privé Alice')
  expect(page.text()).not.toContain('Alice')
})

it('does not restore a late private response after logout or reuse it for the next account', async () => {
  let pendingRoot: ((response: Response) => void) | undefined
  let signedOut = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/account') return Response.json(alice)
      if (path === '/api/auth/logout') {
        signedOut = true
        return new Response(null, { status: 204 })
      }
      if (path === '/api/auth/web/login')
        return Response.json({ ...alice, id: 'bob', username: 'Bob' })
      if (path.startsWith('/api/spaces/personal/browse?')) {
        if (signedOut) return browse()
        return new Promise<Response>((resolve) => {
          pendingRoot = resolve
        })
      }
      throw new Error(`Unexpected request: ${path}`)
    }),
  )
  const { page, router } = await open('/?filtre=confidentiel')
  const logout = page.findAll('button').find((button) => button.text() === 'Se déconnecter')!
  await logout.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe('/connexion')
  expect(page.text()).not.toContain('Votre session n’est plus valide')
  await page.get('input[name="identifier"]').setValue('Bob')
  await page.get('input[name="password"]').setValue('another-account-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  pendingRoot!(browse([folder]))
  await flushPromises()
  expect(page.text()).toContain('Bob')
  expect(page.get<HTMLInputElement>('#folder-filter').element.value).toBe('')
  expect(page.text()).toContain('Votre espace est encore vide')
  expect(page.text()).not.toContain('Dossier privé Alice')
})

it('keeps the new account session when an old response renews its cookie during account switching', async () => {
  vi.stubGlobal('navigator', { locks })
  let cookie = alice
  let firstRead = true
  let release: (() => void) | undefined
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/auth/web/login') {
        cookie = { ...alice, id: 'bob', username: 'Bob' }
        return Response.json(cookie)
      }
      if (path === '/api/account') {
        if (!firstRead) return Response.json(cookie)
        firstRead = false
        const previous = cookie
        return new Promise<Response>((resolve) => {
          release = () => {
            // A delayed Set-Cookie is applied by the browser before fetch resolves.
            cookie = previous
            resolve(Response.json(previous))
          }
        })
      }
      throw new Error(`Unexpected request: ${path}`)
    }),
  )
  const reading = api('/account')
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  const switching = api('/auth/web/login', { method: 'POST' })
  await flushPromises()
  release!()
  await Promise.all([reading, switching])
  expect((await api('/account')).value).toMatchObject({ id: 'bob', username: 'Bob' })
})

it('rechecks identity when another tab logs in between account verification and root loading', async () => {
  vi.stubGlobal('navigator', { locks })
  const bob = { ...alice, id: 'bob', username: 'Bob' }
  let cookie = alice
  let firstRead = true
  let release: (() => void) | undefined
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') {
      if (!firstRead) return Response.json(cookie)
      firstRead = false
      return new Promise<Response>((resolve) => {
        release = () => resolve(Response.json(alice))
      })
    }
    if (path === '/api/auth/web/login') {
      cookie = bob
      return Response.json(bob)
    }
    if (path.startsWith('/api/spaces/personal/browse?'))
      return browse([{ ...folder, name: `Dossier privé ${cookie.username}` }])
    throw new Error(`Unexpected request: ${path}`)
  })
  const opening = open()
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  const switching = useSession(createPinia()).credentials.login('Bob', 'another-account-password')
  await flushPromises()
  release!()
  const { page } = await opening
  await switching
  await vi.waitFor(() => expect(page.text()).toContain('Dossier privé Bob'))
  expect(page.get('header').text()).toContain('Bob')
  expect(page.text()).not.toContain('Alice')
})

it('clears private content on a cross-tab logout and ignores an old verification response', async () => {
  vi.stubGlobal('navigator', { locks })
  let signedOut = false
  let delay = false
  let release: (() => void) | undefined
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') {
      if (signedOut) return new Response(null, { status: 401 })
      if (!delay) return Response.json(alice)
      return new Promise<Response>((resolve) => {
        release = () => resolve(Response.json(alice))
      })
    }
    if (path.startsWith('/api/spaces/personal/browse?')) return browse([folder])
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open()
  expect(page.text()).toContain(folder.name)
  delay = true
  window.dispatchEvent(new Event('focus'))
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  // The other tab changes the shared marker; the browser delivers storage asynchronously.
  localStorage.setItem(sessionVersionKey, 'logged-out-in-another-tab')
  window.dispatchEvent(
    new StorageEvent('storage', { key: sessionVersionKey, storageArea: localStorage }),
  )
  signedOut = true
  release!()
  await vi.waitFor(() => expect(page.find('input[name="identifier"]').exists()).toBe(true))
  expect(router.currentRoute.value.path).toBe('/connexion')
  expect(page.text()).not.toContain('Alice')
})

it('does not log out the replacement account when a stale tab acts before its storage event', async () => {
  vi.stubGlobal('navigator', { locks })
  let cookie: typeof alice | null = alice
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account')
      return cookie ? Response.json(cookie) : new Response(null, { status: 401 })
    if (path === '/api/auth/web/login') {
      cookie = { ...alice, id: 'bob', username: 'Bob' }
      return Response.json(cookie)
    }
    if (path === '/api/auth/logout') {
      cookie = null
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const oldTab = useSession(createPinia())
  await oldTab.verify()
  await useSession(createPinia()).credentials.login('Bob', 'another-account-password')
  await oldTab.logout()
  expect((await api('/account')).value).toMatchObject({ id: 'bob' })
  expect(oldTab.account?.username).toBe('Bob')
  expect(oldTab.status).toBe('authenticated')
})

it.each(['http', 'network'])(
  'allows retrying a failed logout after a %s error',
  async (failure) => {
    let failed = false
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account') return Response.json(alice)
      if (path.startsWith('/api/spaces/personal/browse?')) return browse([folder])
      if (path === '/api/auth/logout') {
        if (failed) return new Response(null, { status: 204 })
        failed = true
        if (failure === 'network') throw new TypeError('Failed to fetch')
        return new Response(null, { status: 503 })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    const { page, router } = await open()
    await page
      .findAll('button')
      .find((button) => button.text() === 'Se déconnecter')!
      .trigger('click')
    await flushPromises()
    expect(page.get('[role="alert"]').text()).toContain('La déconnexion n’a pas pu être confirmée')
    expect(page.text()).not.toContain('Alice')
    await page.get('button').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/connexion')
    expect(page.find('input[name="identifier"]').exists()).toBe(true)
  },
)

it.each([
  ['/?vue=liste#contenu', '/?vue=liste#contenu'],
  [
    '/dossiers/nested?tri=size&ordre=desc&filtre=été',
    '/dossiers/nested?tri=size&ordre=desc&filtre=%C3%A9t%C3%A9',
  ],
  ['https://evil.example/', '/'],
  ['//evil.example/', '/'],
  ['/\\evil.example/', '/'],
  ['/admin/accounts', '/'],
])('resumes only an implemented authorized internal destination: %s', async (retour, expected) => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/account') return Response.json(alice)
      if (path.startsWith('/api/spaces/personal/browse?')) return browse()
      throw new Error(`Unexpected request: ${path}`)
    }),
  )
  const { router } = await open(`/connexion?retour=${encodeURIComponent(retour)}`)
  expect(router.currentRoute.value.fullPath).toBe(expected)
})

const ticket = {
  id: 'upload',
  method: 'PUT',
  headers: { 'Content-Type': 'text/plain' },
  partSize: 7,
  parts: [{ number: 1, url: 'https://s3.example.test/signed' }],
}

class S3Request extends EventTarget {
  upload = new EventTarget()
  status = 200
  withCredentials = false
  open = vi.fn<(method: string, url: string) => void>()
  setRequestHeader = vi.fn<(name: string, value: string) => void>()
  send(_body: Blob) {
    this.dispatchEvent(new Event('load'))
  }
  abort() {
    this.dispatchEvent(new Event('abort'))
  }
}

async function chooseFile(
  page: Awaited<ReturnType<typeof open>>['page'],
  files = [new File(['bonjour'], 'preuve.txt', { type: 'text/plain' })],
) {
  const input = page.get('input[type="file"]')
  Object.defineProperty(input.element, 'files', {
    value: files,
    configurable: true,
  })
  await input.trigger('change')
  await flushPromises()
}

it('reports independent batch results and keeps its captured destination after navigation', async () => {
  const archives = { ...folder, id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'Archives' }
  const published: { name: string; parentId: string | null }[] = []
  let release: (() => void) | undefined
  vi.stubGlobal('XMLHttpRequest', S3Request)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?'))
      return path.includes(`folderId=${archives.id}`) ? browse([], archives) : browse([archives])
    if (path === '/api/uploads') {
      const input = JSON.parse(options!.body as string)
      if (input.name === 'refus.txt')
        return Response.json({ error: 'invalid_name' }, { status: 400 })
      published.push({ name: input.name, parentId: input.parentId })
      return Response.json({
        id: input.name,
        method: 'PUT',
        headers: {},
        partSize: 7,
        parts: [{ number: 1, url: 'https://s3.example.test/signed' }],
      })
    }
    if (path === '/api/uploads/premier.txt/complete')
      return new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({ name: 'premier.txt' }))
      })
    if (path === '/api/uploads/dernier.txt/complete') return Response.json({ name: 'dernier.txt' })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open(`/dossiers/${archives.id}`)
  await chooseFile(page, [
    new File(['a'], 'premier.txt'),
    new File(['bb'], 'refus.txt'),
    new File(['ccc'], 'dernier.txt'),
  ])
  await router.push('/')
  await flushPromises()
  release!()
  await flushPromises()
  expect(published).toEqual([
    { name: 'premier.txt', parentId: archives.id },
    { name: 'dernier.txt', parentId: archives.id },
  ])
  expect(page.get('aside').text()).toContain('Réussites : 2')
  expect(page.get('aside').text()).toContain('Échecs : 1')
  expect(page.get('aside').text()).toContain('Ignorés : 0')
  expect(page.get('aside').text()).toContain('Espace personnel / Archives')
})

it('keeps an upload in its original folder across navigation and publishes only after confirmation', async () => {
  const folderA = { ...folder, id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'Dossier A' }
  let confirm: ((response: Response) => void) | undefined
  let published = false
  let declaration: unknown
  class CheckedS3 extends S3Request {
    override send(body: Blob) {
      expect(body.size).toBe(7)
      expect(this.withCredentials).toBe(false)
      super.send(body)
    }
  }
  vi.stubGlobal('XMLHttpRequest', CheckedS3)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?'))
      return path.includes(`folderId=${folderA.id}`)
        ? browse(published ? [{ ...folder, kind: 'file', name: 'preuve.txt' }] : [], folderA)
        : browse([folderA])
    if (path === '/api/uploads') {
      declaration = JSON.parse(options!.body as string)
      return Response.json(ticket)
    }
    if (path === '/api/uploads/upload/complete')
      return new Promise<Response>((resolve) => {
        confirm = (response) => {
          published = true
          resolve(response)
        }
      })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open()
  await page.get('a[href*="/dossiers/"]').trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe(`/dossiers/${folderA.id}`)
  await chooseFile(page)
  expect(page.get('aside').text()).toContain('Dossier A')
  expect(declaration).toMatchObject({ parentId: folderA.id, name: 'preuve.txt', size: 7 })
  expect(page.text()).toContain('Finalisation')
  expect(page.find('tbody').exists()).toBe(false)
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(page.text()).toContain('Finalisation')
  await router.push('/')
  await flushPromises()
  expect(page.text()).toContain('Finalisation')
  confirm!(Response.json({ id: 'new-file', name: 'preuve.txt' }, { status: 201 }))
  await flushPromises()
  expect(page.text()).toContain('Terminé')
  expect(page.get('tbody').text()).not.toContain('preuve.txt')
  await router.push(`/dossiers/${folderA.id}`)
  await flushPromises()
  expect(page.get('tbody').text()).toContain('preuve.txt')
})

it('retains an unconfirmed upload across a failed session check without reporting success', async () => {
  let verificationFails = false
  vi.stubGlobal('XMLHttpRequest', S3Request)
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') {
      if (verificationFails) throw new TypeError('Connection lost during verification')
      return Response.json(alice)
    }
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads') return Response.json(ticket)
    if (path === '/api/uploads/upload/complete') throw new TypeError('Connection lost')
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page)
  expect(page.get('aside').text()).toContain('Erreur')
  expect(page.get('aside').text()).toContain('preuve.txt')
  expect(page.get('aside').text()).not.toContain('Terminé')
  expect(page.get('[role="alert"]').text()).toContain('Publication non confirmée')
  expect(page.find('tbody').exists()).toBe(false)
  verificationFails = true
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('Impossible de vérifier votre session')
  expect(page.find('aside').exists()).toBe(false)
  verificationFails = false
  await page.get('button').trigger('click')
  await flushPromises()
  expect(page.get('aside').text()).toContain('preuve.txt')
  expect(page.get('aside').text()).toContain('Erreur')
})

it('resolves late and queued conflicts for one batch without replaying confirmed files or choosing for another batch', async () => {
  const existing = new Map([['other.txt', 'old']])
  const tickets = new Map<string, { name: string; onConflict?: string }>()
  let next = 0
  let releaseConflict: (() => void) | undefined
  vi.stubGlobal('XMLHttpRequest', S3Request)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?'))
      return browse(Array.from(existing, ([name]) => ({ ...folder, id: name, kind: 'file', name })))
    if (path === '/api/uploads') {
      const input = JSON.parse(options!.body as string)
      if (input.name === 'other.txt' && !input.onConflict)
        return new Promise<Response>((resolve) => {
          releaseConflict = () =>
            resolve(Response.json({ error: 'name_conflict' }, { status: 409 }))
        })
      if (existing.has(input.name) && !input.onConflict)
        return Response.json({ error: 'name_conflict' }, { status: 409 })
      const id = String(++next)
      tickets.set(id, input)
      return Response.json({
        id,
        method: 'PUT',
        headers: {},
        partSize: 7,
        parts: [{ number: 1, url: 'https://s3.example.test/signed' }],
      })
    }
    const id = path.match(/^\/api\/uploads\/(.+)\/complete$/)?.[1]
    if (id) {
      const input = tickets.get(id)!
      if (input.name === 'late.txt' && !input.onConflict) {
        existing.set('late.txt', 'concurrent file')
        return Response.json({ error: 'name_conflict' }, { status: 409 })
      }
      const name = existing.has(input.name) ? input.name.replace('.txt', ' (1).txt') : input.name
      existing.set(name, 'new')
      return Response.json({ name })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page, [
    new File(['a'], 'valid.txt'),
    new File(['bb'], 'late.txt'),
    new File(['ccc'], 'other.txt'),
  ])
  expect(page.get('aside').text()).toContain('Conflit de nom')
  expect(page.get('aside').text()).toContain('Réussites : 1')
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain('late.txt')
  dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  dialog.querySelector<HTMLFormElement>('form')!.requestSubmit()
  await flushPromises()
  expect(page.get('aside').text()).toContain('Réussites : 2')
  releaseConflict!()
  await flushPromises()
  expect(page.get('aside').text()).toContain('Réussites : 3')
  expect(page.get('aside').text()).toContain('late (1).txt')
  expect(Array.from(existing.keys())).toEqual([
    'other.txt',
    'valid.txt',
    'late.txt',
    'late (1).txt',
    'other (1).txt',
  ])

  await chooseFile(page, [new File(['different'], 'other.txt')])
  releaseConflict!()
  await flushPromises()
  const second = document.querySelector('[role="dialog"]')!
  expect(second.textContent).toContain('other.txt')
  second.querySelector<HTMLInputElement>('input[value="skip"]')!.click()
  await flushPromises()
  second.querySelector<HTMLFormElement>('form')!.requestSubmit()
  await flushPromises()
  expect(page.get('aside').text()).toContain('Ignorés : 1')
  expect(existing.get('other.txt')).toBe('old')
  expect(existing.size).toBe(5)
})

it('does not preempt an open conflict dialog when an earlier batch hits a late conflict', async () => {
  let failBatch1Complete: (() => void) | undefined
  vi.stubGlobal('XMLHttpRequest', S3Request)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads') {
      const input = JSON.parse(options!.body as string)
      if (input.name === 'second.txt' && !input.onConflict)
        return Response.json({ error: 'name_conflict' }, { status: 409 })
      return Response.json({
        id: `${input.name}-${input.onConflict ?? 'initial'}`,
        method: 'PUT',
        headers: {},
        partSize: 7,
        parts: [{ number: 1, url: 'https://s3.example.test/signed' }],
      })
    }
    if (path === '/api/uploads/first.txt-initial/complete')
      return new Promise<Response>((resolve) => {
        failBatch1Complete = () =>
          resolve(Response.json({ error: 'name_conflict' }, { status: 409 }))
      })
    const match = path.match(/^\/api\/uploads\/(.+)-(.+)\/complete$/)
    if (match) return Response.json({ name: match[1] })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page, [new File(['a'], 'first.txt')])
  await chooseFile(page, [new File(['b'], 'second.txt')])
  const openDialog = document.querySelector('[role="dialog"]')!
  expect(openDialog.textContent).toContain('Lot 2')
  expect(openDialog.textContent).toContain('second.txt')
  openDialog.querySelector<HTMLInputElement>('input[value="replace"]')!.click()
  await flushPromises()

  // Earlier batch hits a late conflict while Lot 2's dialog is open.
  failBatch1Complete!()
  await flushPromises()
  const stillOpen = document.querySelector('[role="dialog"]')!
  expect(stillOpen.textContent).toContain('Lot 2')
  expect(stillOpen.textContent).toContain('second.txt')
  expect(stillOpen.querySelector<HTMLInputElement>('input[value="replace"]')!.checked).toBe(true)

  stillOpen.querySelector<HTMLFormElement>('form')!.requestSubmit()
  await flushPromises()
  const nextDialog = document.querySelector('[role="dialog"]')!
  expect(nextDialog.textContent).toContain('Lot 1')
  expect(nextDialog.textContent).toContain('first.txt')
  nextDialog.querySelector<HTMLInputElement>('input[value="skip"]')!.click()
  await flushPromises()
  nextDialog.querySelector<HTMLFormElement>('form')!.requestSubmit()
  await flushPromises()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('resolves queued batch conflicts sequentially and reports an explicit refusal when a folder shares the name', async () => {
  let releaseFirstRetry: (() => void) | undefined
  const retryOrder: string[] = []
  vi.stubGlobal('XMLHttpRequest', S3Request)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads') {
      const input = JSON.parse(options!.body as string)
      if (!input.onConflict) return Response.json({ error: 'name_conflict' }, { status: 409 })
      retryOrder.push(input.name)
      if (input.name === 'dossier')
        return Response.json({ error: 'name_conflict' }, { status: 409 })
      return Response.json({ ...ticket, id: input.name })
    }
    if (path === '/api/uploads/alpha.txt/complete')
      return new Promise<Response>((resolve) => {
        releaseFirstRetry = () => resolve(Response.json({ name: 'alpha.txt' }))
      })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page, [new File(['a'], 'alpha.txt'), new File(['b'], 'dossier')])
  const dialog = document.querySelector('[role="dialog"]')!
  dialog.querySelector<HTMLInputElement>('input[value="replace"]')!.click()
  dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  await flushPromises()
  dialog.querySelector<HTMLFormElement>('form')!.requestSubmit()
  await flushPromises()
  // Second conflict waits until the first retry finishes.
  expect(retryOrder).toEqual(['alpha.txt'])
  releaseFirstRetry!()
  await flushPromises()
  expect(retryOrder).toEqual(['alpha.txt', 'dossier'])
  expect(page.get('aside').text()).toContain('Réussites : 1')
  expect(page.get('aside').text()).toContain('Échecs : 1')
  expect(page.get('aside').text()).toContain('un dossier de même nom ne peut pas être remplacé')
})

it('does not display the root upload destination on an unavailable subfolder', async () => {
  const missingId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.includes(`folderId=${missingId}`)) return new Response(null, { status: 404 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open(`/dossiers/${missingId}`)
  expect(page.text()).toContain('Ce dossier est introuvable')
  expect(page.text()).not.toContain('Envoyer vers :')
  expect(page.find('input[type="file"]').exists()).toBe(false)
})

it.each(['alice', 'bob'])(
  'checks the account before accepting a picker result after focus: %s',
  async (id) => {
    const check = pendingResponse()
    let checking = false
    let declarations = 0
    const folderId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    let reads = 0
    vi.stubGlobal('XMLHttpRequest', S3Request)
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account') return checking ? check.promise : Response.json(alice)
      if (path.includes(`folderId=${folderId}`)) {
        reads++
        return browse([], { ...folder, id: folderId })
      }
      if (path.startsWith('/api/spaces/personal/browse?')) return browse()
      if (path === '/api/uploads') {
        declarations++
        return Response.json(ticket)
      }
      if (path === '/api/uploads/upload/complete') return Response.json({ id: 'published' })
      throw new Error(`Unexpected request: ${path}`)
    })
    const { page, router } = await open(`/dossiers/${folderId}`)
    const picker = page.get('input[type="file"]').element
    checking = true
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(picker.isConnected).toBe(true)
    await chooseFile(page)
    expect(declarations).toBe(0)
    check.resolve(Response.json({ ...alice, id, username: id }))
    await flushPromises()
    if (id === 'alice') {
      expect(declarations).toBe(1)
      expect(page.get('aside').text()).toContain('Terminé')
    } else {
      expect(declarations).toBe(0)
      expect(reads).toBe(1)
      expect(router.currentRoute.value.path).toBe('/')
    }
  },
)

it('keeps a picker batch destination when focus refreshes the folder before change arrives', async () => {
  const folderId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const reload = pendingResponse()
  let reads = 0
  const declared: { name: string; parentId: string | null }[] = []
  vi.stubGlobal('XMLHttpRequest', S3Request)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.includes(`folderId=${folderId}`)) {
      reads++
      return reads === 1
        ? browse([], { ...folder, id: folderId, name: 'Archives' })
        : reload.promise
    }
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads') {
      const input = JSON.parse(options!.body as string)
      declared.push({ name: input.name, parentId: input.parentId })
      return Response.json({ ...ticket, id: input.name })
    }
    const match = path.match(/^\/api\/uploads\/(.+)\/complete$/)
    if (match) return Response.json({ name: match[1] })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open(`/dossiers/${folderId}`)
  const pickButton = page.findAll('button').find((b) => b.text() === 'Choisir des fichiers')!
  await pickButton.trigger('click')
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  // Folder listing is now reloading (content is null, destination is temporarily null).
  expect(page.text()).toContain('Chargement du dossier')
  await chooseFile(page, [new File(['a'], 'un.txt'), new File(['bb'], 'deux.txt')])
  expect(declared).toEqual([
    { name: 'un.txt', parentId: folderId },
    { name: 'deux.txt', parentId: folderId },
  ])
  expect(page.get('aside').text()).toContain('Réussites : 2')
  expect(page.get('aside').text()).toContain('Espace personnel / Archives')
  reload.resolve(browse([], { ...folder, id: folderId, name: 'Archives' }))
  await flushPromises()
})

it('interrupts revoked-session uploads and never carries them into the next account', async () => {
  let revoked = false
  let interrupted = false
  const folderId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  class PendingS3 extends S3Request {
    override send() {}
    override abort() {
      interrupted = true
      super.abort()
    }
  }
  vi.stubGlobal('XMLHttpRequest', PendingS3)
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account')
      return revoked ? new Response(null, { status: 401 }) : Response.json(alice)
    if (path.includes(`folderId=${folderId}`))
      return revoked
        ? new Response(null, { status: 404 })
        : browse([], { ...folder, id: folderId, name: 'Archives' })
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/auth/web/login')
      return Response.json({ ...alice, id: 'bob', username: 'Bob' })
    if (path === '/api/uploads') return Response.json(ticket)
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open(`/dossiers/${folderId}?nom=Dossier+privé+Alice`)
  expect(router.currentRoute.value.fullPath).toBe(`/dossiers/${folderId}`)
  expect(page.text()).not.toContain('Dossier privé Alice')
  expect(page.text()).not.toContain('Cet espace vous appartient')
  expect(page.get('h1').text()).toBe('Archives')
  await chooseFile(page)
  expect(page.get('aside').text()).toContain('Espace personnel / Archives')
  expect(page.get('aside').text()).toContain('preuve.txt')
  revoked = true
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(interrupted).toBe(true)
  expect(router.currentRoute.value.fullPath).not.toContain(folderId)
  expect(page.find('aside').exists()).toBe(false)
  await page.get('input[name="identifier"]').setValue('Bob')
  await page.get('input[name="password"]').setValue('another-account-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.text()).toContain('Bob')
  expect(page.text()).not.toContain('preuve.txt')
  expect(page.text()).not.toContain('Dossier privé Alice')
  expect(router.currentRoute.value.path).toBe('/')
  expect(page.find('aside').exists()).toBe(false)
})

it('resets once with a fragment secret and offers manual login even with an existing session', async () => {
  const token = 'B'.repeat(64)
  const password = 'changed-passphrase'
  const fetch = vi.fn(async (path: string, options: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path === '/api/auth/reset-password' && options.method === 'POST')
      return new Response(null, { status: 204 })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  const { page, router } = await open('/reset-password#token=' + token)
  expect(router.currentRoute.value.fullPath).toBe('/reset-password')
  await page.get('input[autocomplete="new-password"]').setValue(password)
  await page.get('form').trigger('submit')
  await flushPromises()
  const options = fetch.mock.calls.find(([path]) => path === '/api/auth/reset-password')![1]
  expect(JSON.parse(String(options.body))).toEqual({ token, password })
  expect(options.headers).toMatchObject({ 'X-Shelf-CSRF': '1' })
  expect(page.text()).toContain('mot de passe a été modifié')
  expect(page.find('form').exists()).toBe(false)
  expect(fetch.mock.calls.some(([path]) => path.includes('login'))).toBe(false)
  await router.push('/connexion')
  expect(page.find('input[name="identifier"]').exists()).toBe(true)
})

it.each(['rejected', 'unknown'])(
  'distinguishes a %s reset without repeating the request',
  async (outcome) => {
    const result = pendingResponse()
    let attempts = 0
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account') return new Response(null, { status: 401 })
      if (path === '/api/auth/reset-password') attempts++
      return result.promise
    })
    const { page, router } = await open('/reset-password#token=malformed')
    expect(page.find('form').exists()).toBe(false)
    await router.push('/reset-password#token=' + 'A'.repeat(64))
    await flushPromises()
    await page.get('input').setValue('changed-passphrase')
    await page.get('form').trigger('submit')
    await page.get('form').trigger('submit')
    result.resolve(
      outcome === 'rejected'
        ? Response.json({ error: 'invalid_token', email: alice.email }, { status: 400 })
        : new Response(null, { status: 502 }),
    )
    await flushPromises()
    expect(page.get('[role="alert"]').text()).toContain(
      outcome === 'rejected' ? 'invalide' : 'Impossible de confirmer',
    )
    expect(page.text()).not.toContain(alice.email)
    expect(page.find('form').exists()).toBe(false)
    expect(attempts).toBe(1)
  },
)

it.each(['/accept-invitation', '/reset-password'])(
  'removes the %s fragment while the account request is still pending',
  async (path) => {
    const account = pendingResponse()
    vi.stubGlobal('fetch', () => account.promise)
    const history = createMemoryHistory()
    const opening = open(path + '#token=' + 'A'.repeat(64), history)
    await flushPromises()
    const locationWhilePending = history.location
    account.resolve(new Response(null, { status: 401 }))
    await opening
    expect(locationWhilePending).toBe(path)
  },
)

it('keeps invitation credentials locally after a network failure without replaying registration', async () => {
  let attempts = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return new Response(null, { status: 401 })
    if (path === '/api/auth/web/register') attempts++
    throw new TypeError('Offline')
  })
  const { page } = await open('/accept-invitation#token=' + 'A'.repeat(64))
  const username = page.get<HTMLInputElement>('input[name="username"]')
  const password = page.get<HTMLInputElement>('input[name="password"]')
  await username.setValue('Alice')
  await password.setValue('a-long-private-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('Impossible de confirmer')
  expect(attempts).toBe(1)
  expect(username.element.value).toBe('Alice')
  expect(password.element.value).toBe('a-long-private-password')
})

it.each(['login failed', 'missing cookie', 'previous account', 'truncated 201'])(
  'offers login without replaying a confirmed registration: %s',
  async (failure) => {
    let created = false
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account')
        return failure !== 'missing cookie'
          ? Response.json({ ...alice, id: 'previous', isAdmin: true })
          : new Response(null, { status: 401 })
      if (path === '/api/auth/web/register') {
        if (created) throw new Error('Registration must not be replayed')
        created = true
        if (failure === 'truncated 201') return new Response('{', { status: 201 })
        return Response.json(alice, { status: 201 })
      }
      if (path === '/api/auth/web/login')
        return failure === 'login failed'
          ? new Response(null, { status: 503 })
          : Response.json(alice)
      throw new Error(`Unexpected request: ${path}`)
    })
    const { page, router } = await open('/accept-invitation#token=' + 'A'.repeat(64))
    await page.get('input[name="username"]').setValue('Alice')
    await page.get('input[name="password"]').setValue('a-long-private-password')
    await page.get('form').trigger('submit')
    await flushPromises()
    expect(created).toBe(true)
    expect(page.text()).toContain('Votre compte est créé')
    expect(page.find('form').exists()).toBe(false)
    expect(page.get('a').attributes('href')).toBe('/connexion')
    expect(router.currentRoute.value.hash).toBe('')
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('A'.repeat(64))
    await router.push('/connexion')
    await flushPromises()
    expect(page.find('input[name="identifier"]').exists()).toBe(true)
  },
)

it('accepts an invitation after a session refresh and enters the new ordinary account’s personal space', async () => {
  let current = { ...alice, isAdmin: true }
  const secret = 'B'.repeat(64)
  let registration: unknown
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(current)
    if (path === '/api/auth/web/register') {
      registration = JSON.parse(String(options?.body))
      return Response.json({ ...alice, id: 'camille', username: 'Camille' }, { status: 201 })
    }
    if (path === '/api/auth/web/login') {
      current = { ...alice, id: 'camille', username: 'Camille' }
      return Response.json(current)
    }
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open('/accept-invitation#token=' + secret)
  await page.get('input[name="username"]').setValue('Camille')
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect((page.get('input[name="username"]').element as HTMLInputElement).value).toBe('Camille')
  await page.get('input[name="password"]').setValue('a-long-private-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(registration).toEqual({
    token: secret,
    username: 'Camille',
    password: 'a-long-private-password',
  })
  expect(router.currentRoute.value.path).toBe('/')
  expect(page.get('header').text()).toContain('Camille')
  expect(page.text()).toContain('Votre espace est encore vide')
  expect(page.text()).not.toContain('Administration')
})

it('shows a generic unusable-link refusal without claiming account creation', async () => {
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return new Response(null, { status: 401 })
    if (path === '/api/auth/web/register')
      return Response.json({ error: 'invalid_token' }, { status: 400 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/accept-invitation#token=' + 'C'.repeat(64))
  await page.get('input[name="username"]').setValue('Camille')
  await page.get('input[name="password"]').setValue('a-long-private-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.get('[role="alert"]').text()).toContain('invalide, expiré, révoqué ou déjà utilisé')
  expect(page.text()).not.toContain('Votre compte est créé')
  expect(page.find('form').exists()).toBe(false)
})

it('reads a replacement invitation opened on the same page after a missing link', async () => {
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return new Response(null, { status: 401 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open('/accept-invitation')
  expect(page.find('form').exists()).toBe(false)
  await router.push('/accept-invitation#token=' + 'E'.repeat(64))
  await flushPromises()
  expect(page.find('input[name="username"]').exists()).toBe(true)
  expect(router.currentRoute.value.hash).toBe('')
})

it('keeps the acceptance page open until registration and automatic login finish', async () => {
  const registration = pendingResponse()
  let current = { ...alice, isAdmin: true }
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return Response.json(current)
    if (path === '/api/auth/web/register') return registration.promise
    if (path === '/api/auth/web/login') {
      current = { ...alice, id: 'new-account' }
      return Response.json(current)
    }
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page, router } = await open('/accept-invitation#token=' + 'F'.repeat(64))
  await page.get('input[name="username"]').setValue('Camille')
  await page.get('input[name="password"]').setValue('a-long-private-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  await router.push('/connexion')
  expect(router.currentRoute.value.name).toBe('accept-invitation')
  registration.resolve(Response.json({ ...alice, id: 'new-account' }, { status: 201 }))
  await flushPromises()
  expect(router.currentRoute.value.path).toBe('/')
  expect(page.text()).toContain('Votre espace est encore vide')
})

it('does not replace a login queued ahead of registration', async () => {
  vi.stubGlobal('navigator', { locks })
  const bob = { ...alice, id: 'bob', username: 'Bob' }
  let current: typeof alice | null = null
  const reading = pendingResponse()
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/account')
      return current ? Response.json(current) : new Response(null, { status: 401 })
    if (path === '/api/admin/invitations') return reading.promise
    if (path === '/api/auth/web/register') return Response.json(alice, { status: 201 })
    if (path === '/api/auth/web/login') {
      current = JSON.parse(String(options.body)).identifier === 'Bob' ? bob : alice
      return Response.json(current)
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/accept-invitation#token=' + 'F'.repeat(64))
  await page.get('input[name="username"]').setValue('Alice')
  await page.get('input[name="password"]').setValue('a-long-private-password')
  const read = api('/admin/invitations')
  const switching = useSession(createPinia()).credentials.login('Bob', 'another-account-password')
  await page.get('form').trigger('submit')
  reading.resolve(Response.json([]))
  await Promise.all([read, switching])
  await vi.waitFor(() => expect(page.find('[role="alert"]').exists()).toBe(true))
  expect(page.text()).toContain('Votre compte est créé')
  expect(current).toEqual(bob)
})

it('offers the login form even after another tab changes the session during registration', async () => {
  let logins = 0
  let switched = false
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account')
      return switched
        ? Response.json({ ...alice, id: 'bob', username: 'Bob' })
        : new Response(null, { status: 401 })
    if (path === '/api/auth/web/register') {
      switched = true
      localStorage.setItem(sessionVersionKey, 'logged-in-in-another-tab')
      return Response.json(alice, { status: 201 })
    }
    if (path === '/api/auth/web/login') {
      logins++
      return Response.json(alice)
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/accept-invitation#token=' + 'F'.repeat(64))
  await page.get('input[name="username"]').setValue('Alice')
  await page.get('input[name="password"]').setValue('a-long-private-password')
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(logins).toBe(0)
  expect(page.text()).toContain('Votre compte est créé')
  expect(page.find('form').exists()).toBe(false)
  window.dispatchEvent(
    new StorageEvent('storage', { key: sessionVersionKey, storageArea: localStorage }),
  )
  await flushPromises()
  await page.get('a').trigger('click')
  await flushPromises()
  expect(page.find('input[name="identifier"]').exists()).toBe(true)
})

it('preserves administrator input and an invitation created during same-session verification', async () => {
  const link = 'https://shelf.example.test/accept-invitation#token=' + 'F'.repeat(64)
  const creation = pendingResponse()
  let unavailable = false
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account')
      return unavailable
        ? new Response(null, { status: 503 })
        : Response.json({ ...alice, isAdmin: true })
    if (path === '/api/admin/invitations' && options?.method === 'POST') return creation.promise
    if (path === '/api/admin/invitations') return Response.json([])
    if (path === '/api/auth/logout') return new Response(null, { status: 204 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/administration/invitations')
  await page.get('input[name="email"]').setValue('invitee@example.test')
  unavailable = true
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(page.text()).toContain('Impossible de vérifier votre session')
  expect(page.get('input[name="email"]').isVisible()).toBe(false)
  unavailable = false
  await page
    .findAll('button')
    .find((b) => b.text() === 'Réessayer')!
    .trigger('click')
  await flushPromises()
  expect((page.get('input[name="email"]').element as HTMLInputElement).value).toBe(
    'invitee@example.test',
  )
  await page.get('form').trigger('submit')
  await flushPromises()
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  creation.resolve(
    Response.json(
      {
        id: 'new-invitation',
        email: 'invitee@example.test',
        expiresAt: '2099-11-01T10:00:00Z',
        link,
      },
      { status: 201 },
    ),
  )
  await flushPromises()
  expect((page.get('textarea').element as HTMLTextAreaElement).value).toBe(link)
  await page
    .findAll('button')
    .find((b) => b.text() === 'Se déconnecter')!
    .trigger('click')
  await flushPromises()
  expect(page.find('textarea').exists()).toBe(false)
  expect(page.find('input[name="email"]').exists()).toBe(false)
})

it('issues a reset only for the selected active account and discards the link on dismissal', async () => {
  const link = 'https://shelf.example.test/reset-password#token=' + 'D'.repeat(64)
  const writeText = vi.fn()
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const fetch = vi.fn(async (path: string, options: RequestInit) => {
    if (path === '/api/account') return Response.json({ ...alice, isAdmin: true })
    if (path === '/api/admin/accounts')
      return Response.json([{ ...alice, id: 'inactive', username: 'Bob', isActive: false }, alice])
    if (path === '/api/admin/accounts/alice/password-reset' && options.method === 'POST')
      return Response.json({ link })
    throw new Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  const { page } = await open('/administration/comptes')
  expect(page.text()).toContain(alice.email)
  expect(page.findAll('li button')).toHaveLength(1)
  await page.get('li button').trigger('click')
  await flushPromises()
  expect(fetch.mock.calls.at(-1)?.[1].headers).toMatchObject({ 'X-Shelf-CSRF': '1' })
  expect(page.text()).toContain('plus récupérable')
  await page
    .findAll('button')
    .find((b) => b.text() === 'Copier le lien')!
    .trigger('click')
  expect(writeText).toHaveBeenCalledWith(link)
  await page
    .findAll('button')
    .find((b) => b.text() === 'Masquer le lien')!
    .trigger('click')
  expect(page.find('textarea').exists()).toBe(false)
  expect(JSON.stringify(localStorage)).not.toContain(link)
})

it.each(['/administration/invitations', '/administration/comptes'])(
  'does not render %s or call its API for an ordinary account even at a direct URL',
  async (path) => {
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account') return Response.json(alice)
      if (path.startsWith('/api/spaces/personal/browse?')) return browse()
      throw new Error(`Unexpected request: ${path}`)
    })
    const { page, router } = await open(path)
    expect(router.currentRoute.value.path).toBe('/')
    expect(page.text()).not.toContain('Administration')
  },
)

it('does not confirm an earlier copy on a new invitation', async () => {
  const copying = pendingResponse<void>()
  let clipboard = ''
  vi.stubGlobal('navigator', {
    clipboard: {
      writeText: async (link: string) => {
        await copying.promise
        clipboard = link
      },
    },
  })
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/account') return Response.json({ ...alice, isAdmin: true })
    if (options.method === 'POST') {
      const { email } = JSON.parse(String(options.body))
      return Response.json({ id: email, email, link: `link-${email}` }, { status: 201 })
    }
    return Response.json([])
  })
  const { page } = await open('/administration/invitations')
  async function invite(email: string) {
    await page.get('input[name="email"]').setValue(email)
    await page.get('form').trigger('submit')
    await flushPromises()
  }
  await invite('a@example.test')
  await page
    .findAll('button')
    .find((b) => b.text() === 'Copier le lien')!
    .trigger('click')
  await invite('b@example.test')
  copying.resolve()
  await flushPromises()
  expect(clipboard).toBe('link-a@example.test')
  expect(page.text()).toContain('Invitation créée pour b@example.test')
  expect(page.text()).not.toContain('Lien copié')
})

it('keeps the refreshed invitation list when the initial read finishes last', async () => {
  const initial = pendingResponse()
  const invitation = {
    id: 'new',
    email: 'new@example.test',
    createdAt: '2026-10-25T10:00:00Z',
    expiresAt: '2099-11-01T10:00:00Z',
    revoked: false,
    consumed: false,
  }
  let created = false
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json({ ...alice, isAdmin: true })
    if (options?.method === 'POST') {
      created = true
      return Response.json({ ...invitation, link: 'https://example.test/link' }, { status: 201 })
    }
    return created ? Response.json([invitation]) : initial.promise
  })
  const { page } = await open('/administration/invitations')
  await page.get('input[name="email"]').setValue(invitation.email)
  await page.get('form').trigger('submit')
  await flushPromises()
  initial.resolve(Response.json([]))
  await flushPromises()
  expect(page.findAll('button').some((b) => b.text().startsWith('Révoquer'))).toBe(true)
})

it('shows a new invitation’s secret only in its initial display, copies it and revokes through the list', async () => {
  const link = 'https://shelf.example.test/accept-invitation#token=' + 'D'.repeat(64)
  const invitation = {
    id: 'invitation',
    email: 'camille@example.test',
    createdAt: '2026-10-25T10:00:00Z',
    expiresAt: '2099-11-01T10:00:00Z',
    revoked: false,
    consumed: false,
  }
  let exists = false
  let copied = ''
  vi.stubGlobal('navigator', {
    clipboard: {
      writeText: async (value: string) => {
        copied = value
      },
    },
  })
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json({ ...alice, isAdmin: true })
    if (path === '/api/admin/invitations' && options?.method === 'POST') {
      exists = true
      return Response.json(
        { id: invitation.id, email: invitation.email, expiresAt: invitation.expiresAt, link },
        { status: 201 },
      )
    }
    if (path === '/api/admin/invitations') return Response.json(exists ? [invitation] : [])
    if (path === '/api/admin/invitations/invitation' && options?.method === 'DELETE') {
      invitation.revoked = true
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open('/administration/invitations')
  expect(page.text()).toContain('Aucune invitation')
  await page.get('input[name="email"]').setValue(invitation.email)
  await page.get('form').trigger('submit')
  await flushPromises()
  expect(page.text()).toContain('il ne sera plus récupérable')
  await page
    .findAll('button')
    .find((b) => b.text() === 'Copier le lien')!
    .trigger('click')
  await flushPromises()
  expect(copied).toBe(link)
  await page
    .findAll('button')
    .find((b) => b.text() === 'Masquer le lien')!
    .trigger('click')
  expect(page.find('textarea').exists()).toBe(false)
  expect(page.text()).toContain(invitation.email)
  expect(page.text()).not.toContain(link)
  await page
    .findAll('button')
    .find((b) => b.text().startsWith('Révoquer'))!
    .trigger('click')
  await flushPromises()
  expect(page.text()).toContain('Révoquée')
  expect(page.findAll('button').some((b) => b.text().startsWith('Révoquer'))).toBe(false)
})

it('retries only missing multipart bytes and waits for publication before reporting completion', async () => {
  const received: string[] = []
  let fail = true
  let confirm: ((response: Response) => void) | undefined
  const ticket = (numbers: number[]) => ({
    id: 'multipart',
    method: 'PUT',
    headers: { 'X-Part-Header': 'prescribed' },
    partSize: 3,
    expiresAt: '2099-01-01T00:00:00Z',
    parts: numbers.map((number) => ({ number, url: `https://s3.example.test/${number}` })),
  })
  class MultipartS3 extends S3Request {
    number = ''
    override open = vi.fn<(method: string, url: string) => void>((_method, url) => {
      this.number = url.split('/').at(-1)!
    })
    override async send(body: Blob) {
      expect(this.withCredentials).toBe(false)
      expect(this.setRequestHeader).toHaveBeenCalledWith('X-Part-Header', 'prescribed')
      received.push(`${this.number}:${await body.text()}`)
      if (this.number === '2' && fail) this.dispatchEvent(new Event('error'))
      else this.dispatchEvent(new Event('load'))
    }
  }
  vi.stubGlobal('XMLHttpRequest', MultipartS3)
  let resumed = false
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads') return Response.json(ticket([1, 2, 3]))
    if (path === '/api/uploads/multipart') {
      const numbers = resumed ? [] : [2, 3]
      resumed = true
      return Response.json(ticket(numbers))
    }
    if (path === '/api/uploads/multipart/complete')
      return new Promise<Response>((resolve) => {
        confirm = resolve
      })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page)
  expect(page.get('aside').text()).toContain('Erreur')
  expect(received).toEqual(['1:bon', '2:jou'])
  fail = false
  await page
    .get('aside')
    .findAll('button')
    .find((button) => button.text() === 'Réessayer')!
    .trigger('click')
  await flushPromises()
  expect(received).toEqual(['1:bon', '2:jou', '2:jou', '3:r'])
  expect(page.get('aside').text()).toContain('Finalisation')
  expect(page.get('aside').text()).not.toContain('Terminé')
  confirm!(Response.json({ id: 'published' }, { status: 201 }))
  await flushPromises()
  expect(page.get('aside').text()).toContain('Terminé')
})

it.each([
  {
    scenario: 'batches',
    expected: ['1:bon', '2:jou', '3:r'],
    status: 'Terminé',
    reads: 2,
    confirmed: true,
  },
  {
    scenario: 'expired',
    expected: ['1:bon', '2:jou', '3:r'],
    status: 'Terminé',
    reads: 1,
    confirmed: true,
  },
  {
    scenario: 'clock-skew',
    expected: ['1:bon', '2:jou', '3:r'],
    status: 'Terminé',
    reads: 1,
    confirmed: true,
  },
  {
    scenario: 'renewed',
    expected: ['1:bon', '1:bon', '2:jou', '3:r'],
    status: 'Terminé',
    reads: 1,
    confirmed: true,
  },
  {
    scenario: 'denied',
    expected: ['1:bon', '1:bon'],
    status: 'Erreur',
    reads: 1,
    confirmed: false,
  },
  { scenario: 'no-progress', expected: ['1:bon'], status: 'Erreur', reads: 1, confirmed: false },
])(
  'handles multipart $scenario without unbounded writes',
  async ({ scenario, expected, status, reads: expectedReads, confirmed: expectedConfirmation }) => {
    const received: string[] = []
    let reads = 0
    let confirmed = false
    const ticket = (numbers: number[], expired = false) => ({
      id: 'paged',
      method: 'PUT',
      headers: {},
      partSize: 3,
      expiresAt: expired ? '2000-01-01T00:00:00Z' : '2099-01-01T00:00:00Z',
      parts: numbers.map((number) => ({
        number,
        url: `https://s3.example.test/${reads ? 'renewed' : 'initial'}/${number}`,
      })),
    })
    class PagedS3 extends S3Request {
      number = ''
      override open = vi.fn<(method: string, url: string) => void>((_method, url) => {
        this.number = url.split('/').at(-1)!
      })
      override async send(body: Blob) {
        received.push(`${this.number}:${await body.text()}`)
        this.status =
          scenario === 'denied' || (scenario === 'renewed' && received.length === 1) ? 403 : 200
        this.dispatchEvent(new Event('load'))
      }
    }
    vi.stubGlobal('XMLHttpRequest', PagedS3)
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account') return Response.json(alice)
      if (path.startsWith('/api/spaces/personal/browse?')) return browse()
      if (path === '/api/uploads')
        return Response.json(ticket([1], scenario === 'expired' || scenario === 'clock-skew'))
      if (path === '/api/uploads/paged') {
        reads++
        if (reads > 4) throw new Error('Unbounded resume loop')
        return Response.json(
          ticket(
            scenario === 'no-progress' || scenario === 'denied'
              ? [1]
              : scenario === 'expired' || scenario === 'clock-skew' || scenario === 'renewed'
                ? [1, 2, 3]
                : reads === 1
                  ? [2]
                  : [3],
            scenario === 'clock-skew',
          ),
        )
      }
      if (path === '/api/uploads/paged/complete') {
        confirmed = true
        return Response.json({ id: 'published' }, { status: 201 })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    const { page } = await open()
    await chooseFile(page)
    expect(page.get('aside').text()).toContain(status)
    expect(confirmed).toBe(expectedConfirmation)
    expect(received).toEqual(expected)
    expect(reads).toBe(expectedReads)
  },
)

it('stops one file without stopping its neighbor and never claims to undo interrupted publication', async () => {
  const requests: S3Request[] = []
  let declarations = 0
  let finishConfirmation: ((response: Response) => void) | undefined
  let completeSignal: AbortSignal | undefined
  class WaitingS3 extends S3Request {
    override send() {
      requests.push(this)
    }
  }
  vi.stubGlobal('XMLHttpRequest', WaitingS3)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads')
      return Response.json({
        id: `upload-${++declarations}`,
        method: 'PUT',
        headers: {},
        partSize: 7,
        parts: [{ number: 1, url: 'https://s3.example.test/signed' }],
      })
    if (path === '/api/uploads/upload-2/complete') {
      completeSignal = options!.signal!
      return new Promise<Response>((resolve) => {
        finishConfirmation = resolve
      })
    }
    if (path === '/api/uploads/upload-2')
      return Response.json({ error: 'upload_not_found' }, { status: 404 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page)
  await chooseFile(page, [new File(['bonjour'], 'voisin.txt', { type: 'text/plain' })])
  const first = page.findAll('article')[0]!
  const second = page.findAll('article')[1]!
  const firstAbort = vi.spyOn(requests[0]!, 'abort')
  const secondAbort = vi.spyOn(requests[1]!, 'abort')
  await first.get('button').trigger('click')
  expect(first.text()).toContain('Arrêté')
  expect(firstAbort).toHaveBeenCalledOnce()
  expect(secondAbort).not.toHaveBeenCalled()
  requests[1]!.dispatchEvent(new Event('load'))
  await flushPromises()
  expect(second.text()).toContain('Finalisation')
  await second.get('button').trigger('click')
  expect(completeSignal!.aborted).toBe(true)
  expect(second.text()).toContain('résultat inconnu')
  finishConfirmation!(Response.json({ id: 'published' }, { status: 201 }))
  await flushPromises()
  expect(second.text()).not.toContain('Terminé')
  await second.get('button').trigger('click')
  await flushPromises()
  expect(second.text()).toContain('résultat inconnu')
  expect(second.text()).not.toContain('Réessayer')
  expect(second.get('[role="status"]').classes()).toContain('text-error')
  expect(second.find('button').exists()).toBe(false)
  expect(declarations).toBe(2)
})

it('stops a queued batch entry without blocking sibling uploads', async () => {
  const requests: S3Request[] = []
  const declared: string[] = []
  class WaitingS3 extends S3Request {
    override send() {
      requests.push(this)
    }
  }
  vi.stubGlobal('XMLHttpRequest', WaitingS3)
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path === '/api/account') return Response.json(alice)
    if (path.startsWith('/api/spaces/personal/browse?')) return browse()
    if (path === '/api/uploads') {
      const { name } = JSON.parse(String(options!.body))
      declared.push(name)
      return Response.json({
        id: name,
        method: 'PUT',
        headers: {},
        partSize: 7,
        parts: [{ number: 1, url: `https://s3.example.test/${name}` }],
      })
    }
    if (path.endsWith('/complete')) return Response.json({ id: 'published' }, { status: 201 })
    throw new Error(`Unexpected request: ${path}`)
  })
  const { page } = await open()
  await chooseFile(page, [
    new File(['a'], 'un.txt'),
    new File(['b'], 'deux.txt'),
    new File(['c'], 'trois.txt'),
  ])
  const second = page.findAll('article')[1]!
  await second.get('button').trigger('click')
  expect(second.text()).toContain('Arrêté')
  requests[0]!.dispatchEvent(new Event('load'))
  await flushPromises()
  requests[1]!.dispatchEvent(new Event('load'))
  await flushPromises()
  expect(declared).toEqual(['un.txt', 'trois.txt'])
  expect(page.get('aside').text()).toContain('Réussites : 2')
  expect(page.get('aside').text()).toContain('Arrêtés : 1')
})

it.each([
  {
    stage: 'resume',
    status: 403,
    code: 'write_forbidden',
    message: 'La destination n’est plus accessible en écriture.',
  },
  {
    stage: 'resume',
    status: 404,
    code: 'upload_not_found',
    message:
      'Ce transfert n’est plus disponible côté serveur. Relancez l’envoi depuis la destination.',
  },
  { stage: 'resume', status: 401, code: 'unauthorized', message: null },
  {
    stage: 'complete',
    status: 403,
    code: 'write_forbidden',
    message: 'La destination n’est plus accessible en écriture.',
  },
])(
  'stops refused $stage work on HTTP $status ($code) without replay',
  async ({ stage, status, code, message }) => {
    let puts = 0
    let confirmations = 0
    class RefusedS3 extends S3Request {
      override send() {
        puts++
        this.dispatchEvent(new Event(stage === 'resume' ? 'error' : 'load'))
      }
    }
    vi.stubGlobal('XMLHttpRequest', RefusedS3)
    vi.stubGlobal('fetch', async (path: string) => {
      if (path === '/api/account') return Response.json(alice)
      if (path.startsWith('/api/spaces/personal/browse?')) return browse()
      if (path === '/api/uploads')
        return Response.json({
          id: 'refused',
          method: 'PUT',
          headers: {},
          partSize: 7,
          parts: [{ number: 1, url: 'https://s3.example.test/signed' }],
        })
      if (path === '/api/uploads/refused') return Response.json({ error: code }, { status })
      if (path === '/api/uploads/refused/complete') {
        confirmations++
        return Response.json({ error: code }, { status })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    const { page } = await open()
    await chooseFile(page)
    if (stage === 'resume') {
      await page.get('article button').trigger('click')
      await flushPromises()
    }
    expect(puts).toBe(1)
    expect(confirmations).toBe(stage === 'complete' ? 1 : 0)
    expect(page.find('article button').exists()).toBe(false)
    expect(page.text()).not.toContain('Terminé')
    const alert = page.find('article [role="alert"]')
    expect(alert.exists() ? alert.text() : null).toBe(message)
    expect(page.find('input[name="identifier"]').exists()).toBe(status === 401)
  },
)
