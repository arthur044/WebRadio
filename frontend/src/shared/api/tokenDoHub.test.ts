import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAuthStore } from './authStore'
import { criarTokenDoHub } from './tokenDoHub'
import type { UsuarioDto } from './types'

const usuario: UsuarioDto = {
  id: 'u1',
  nome: 'Locutor',
  email: 'l@radio.test',
  role: 'Locutor',
  deveTrocarSenha: false,
}

/** JWT sem assinatura válida: o front só lê `iat`/`exp`. */
function jwt(claims: object): string {
  const parte = (valor: object) =>
    btoa(JSON.stringify(valor)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${parte({ alg: 'HS256' })}.${parte(claims)}.assinatura`
}

const AGORA = new Date('2026-11-30T12:00:00Z').getTime()

function entrar(vidaSegundos: number, adiantamentoDoServidorSegundos = 0): string {
  const iat = AGORA / 1000 + adiantamentoDoServidorSegundos
  const token = jwt({ iat, exp: iat + vidaSegundos })
  useAuthStore.getState().setSession(token, usuario)
  return token
}

/** Renovação que troca o token da store, como o `refreshSession` faz quando dá certo. */
function renovacaoQueFunciona() {
  return vi.fn(async () => {
    useAuthStore.getState().setSession('token-novo', usuario)
    return true
  })
}

describe('tokenDoHub', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(AGORA)
    useAuthStore.getState().clearSession()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('anônimo: devolve vazio sem tentar renovar', async () => {
    const renovar = renovacaoQueFunciona()

    await expect(criarTokenDoHub(renovar).obter()).resolves.toBe('')

    expect(renovar).not.toHaveBeenCalled()
  })

  it('token longe do exp vai como está', async () => {
    const token = entrar(900)
    const renovar = renovacaoQueFunciona()
    vi.advanceTimersByTime(839_000)

    await expect(criarTokenDoHub(renovar).obter()).resolves.toBe(token)

    expect(renovar).not.toHaveBeenCalled()
  })

  it.each([
    ['faltando menos de 60 s', 841_000],
    ['já vencido', 905_000],
  ])('%s renova antes de entregar', async (_caso, passados) => {
    const token = entrar(900)
    const renovar = renovacaoQueFunciona()
    vi.advanceTimersByTime(passados)

    await expect(criarTokenDoHub(renovar).obter()).resolves.toBe('token-novo')

    expect(renovar).toHaveBeenCalledExactlyOnceWith(token)
  })

  it('relógio do cliente fora do servidor não faz renovar token recém-emitido', async () => {
    const token = entrar(900, -3600)
    const renovar = renovacaoQueFunciona()

    await expect(criarTokenDoHub(renovar).obter()).resolves.toBe(token)

    expect(renovar).not.toHaveBeenCalled()
  })

  it('negociação com 401 renova na tentativa seguinte, mesmo com o token no prazo', async () => {
    const token = entrar(900)
    const renovar = renovacaoQueFunciona()
    const tokenDoHub = criarTokenDoHub(renovar)
    await tokenDoHub.obter()

    tokenDoHub.anotarFalha(
      new Error(
        "Failed to complete negotiation with the server: Error: Unauthorized: Status code '401'",
      ),
    )

    await expect(tokenDoHub.obter()).resolves.toBe('token-novo')
    expect(renovar).toHaveBeenCalledExactlyOnceWith(token)
  })

  it('falha que não é 401 não renova', async () => {
    const token = entrar(900)
    const renovar = renovacaoQueFunciona()
    const tokenDoHub = criarTokenDoHub(renovar)
    await tokenDoHub.obter()

    tokenDoHub.anotarFalha(new Error("Bad Gateway: Status code '502'"))
    tokenDoHub.anotarFalha(undefined)

    await expect(tokenDoHub.obter()).resolves.toBe(token)
    expect(renovar).not.toHaveBeenCalled()
  })

  it('renovação que falha sem derrubar a sessão (429) é tentada de novo na próxima conexão', async () => {
    const token = entrar(900)
    const renovar = vi.fn(async () => false)
    const tokenDoHub = criarTokenDoHub(renovar)
    await tokenDoHub.obter()
    tokenDoHub.anotarFalha({ statusCode: 401 })

    await expect(tokenDoHub.obter()).resolves.toBe(token)
    await expect(tokenDoHub.obter()).resolves.toBe(token)

    expect(renovar).toHaveBeenCalledTimes(2)
  })

  it('sessão morta na renovação: o hub segue sem token', async () => {
    entrar(900)
    vi.advanceTimersByTime(900_000)
    const tokenDoHub = criarTokenDoHub(async () => {
      useAuthStore.getState().clearSession()
      return false
    })

    await expect(tokenDoHub.obter()).resolves.toBe('')
  })
})
