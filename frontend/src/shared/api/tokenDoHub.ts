import { useAuthStore } from './authStore'
import { refreshSession } from './httpClient'

/** Abaixo disso o token é renovado antes de abrir a conexão: o hub fecha no `exp`, sem folga (P10/P11). */
const MARGEM_DE_RENOVACAO_MS = 60_000

/** O SignalR embrulha o 401 da negociação num erro que só guarda o status no texto. */
function ehNaoAutorizado(erro: unknown): boolean {
  if (typeof erro !== 'object' || erro === null) return false
  const { statusCode, message } = erro as { statusCode?: unknown; message?: unknown }
  return (
    statusCode === 401 || (typeof message === 'string' && message.includes("Status code '401'"))
  )
}

/**
 * Token do hub. `obter` é o `accessTokenFactory`: renova o token perto do `exp` e o token que o hub já recusou.
 * `anotarFalha` recebe os erros de conexão, porque a negociação com 401 não chama a factory de novo. Se a renovação
 * falhar sem derrubar a sessão, vai o token atual e o backoff da reconexão segura a próxima tentativa.
 */
export function criarTokenDoHub(renovar: typeof refreshSession = refreshSession) {
  let entregue: string | null = null
  let recusado: string | null = null

  return {
    async obter(): Promise<string> {
      const { accessToken, expiraEmMs } = useAuthStore.getState()
      if (accessToken !== null) {
        const pertoDoExp = expiraEmMs !== null && expiraEmMs - Date.now() < MARGEM_DE_RENOVACAO_MS
        if (pertoDoExp || accessToken === recusado) await renovar(accessToken)
      }
      entregue = useAuthStore.getState().accessToken
      return entregue ?? ''
    },
    anotarFalha(erro: unknown): void {
      if (ehNaoAutorizado(erro)) recusado = entregue
    },
  }
}
