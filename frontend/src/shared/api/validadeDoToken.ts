/**
 * Quanto o access token dura (`exp - iat`), em ms, ou null se o JWT não puder ser lido. É a duração, e não o `exp`,
 * para a conta não depender de o relógio do navegador bater com o do servidor. Não valida nada: quem valida é a API.
 */
export function duracaoDoTokenMs(token: string): number | null {
  try {
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const { iat, exp } = JSON.parse(atob(base64)) as { iat?: unknown; exp?: unknown }
    return typeof iat === 'number' && typeof exp === 'number' ? (exp - iat) * 1000 : null
  } catch {
    return null
  }
}
