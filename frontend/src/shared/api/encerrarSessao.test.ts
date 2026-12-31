import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from './authStore'
import { encerrarSessao, refreshSession } from './httpClient'

const usuario = {
  id: '1',
  nome: 'Ana',
  email: 'a@a.com',
  role: 'Locutor' as const,
  deveTrocarSenha: false,
}

function respostaDoRefresh() {
  return new Response(JSON.stringify({ accessToken: 'token-novo', usuario }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function adiada() {
  let resolver!: (resposta: Response) => void
  const promessa = new Promise<Response>((resolve) => {
    resolver = resolve
  })
  return { promessa, resolver }
}

/** Deixa as filas do lock e do fetch andarem. */
const assentar = () => new Promise((resolve) => setTimeout(resolve, 0))

function stubDaApi(respostas: {
  refresh: () => Promise<Response>
  logout: () => Promise<Response>
}) {
  const chamadas: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const rota = url.endsWith('/auth/refresh') ? 'refresh' : 'logout'
      chamadas.push(rota)
      return respostas[rota]()
    }),
  )
  return chamadas
}

describe('encerrarSessao ("Sair")', () => {
  beforeEach(() => {
    useAuthStore.getState().setSession('token-atual', usuario)
  })

  afterEach(() => {
    useAuthStore.getState().clearSession()
    vi.unstubAllGlobals()
  })

  it('refresh em voo: o logout espera por ele, e a resposta não traz a sessão de volta', async () => {
    const refresh = adiada()
    const chamadas = stubDaApi({
      refresh: () => refresh.promessa,
      logout: async () => new Response(null, { status: 204 }),
    })

    const renovacao = refreshSession('token-atual')
    await assentar()
    const saida = encerrarSessao()
    await assentar()
    expect(chamadas).toEqual(['refresh'])

    refresh.resolver(respostaDoRefresh())
    await Promise.all([renovacao, saida])

    expect(chamadas).toEqual(['refresh', 'logout'])
    expect(useAuthStore.getState().accessToken).toBeNull()
    expect(useAuthStore.getState().usuario).toBeNull()
  })

  it('refresh pedido durante o logout: não vai à rede e não manda repetir a chamada', async () => {
    const logout = adiada()
    const chamadas = stubDaApi({
      refresh: async () => respostaDoRefresh(),
      logout: () => logout.promessa,
    })

    const saida = encerrarSessao()
    await assentar()
    const renovacao = refreshSession('token-atual')
    await assentar()
    logout.resolver(new Response(null, { status: 204 }))
    await saida

    await expect(renovacao).resolves.toBe(false)
    expect(chamadas).toEqual(['logout'])
    expect(useAuthStore.getState().usuario).toBeNull()
  })

  it.each([
    ['erro do servidor', async () => new Response(null, { status: 500 })],
    ['falha de rede', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s no logout: a sessão local cai mesmo assim', async (_, resposta) => {
    stubDaApi({ refresh: async () => respostaDoRefresh(), logout: resposta })

    await expect(encerrarSessao()).rejects.toThrow()

    expect(useAuthStore.getState().accessToken).toBeNull()
    expect(useAuthStore.getState().usuario).toBeNull()
  })
})
