import { useState, type FormEvent } from 'react'
import { useLocation, useNavigate, type Location } from 'react-router-dom'
import { useAuthStore } from '../../shared/api/authStore'
import { apiFetch, ApiError } from '../../shared/api/httpClient'
import type { LoginResponse } from '../../shared/api/types'

type ErrosDeCampo = { email?: string; senha?: string }

/** Validação própria, com `noValidate` no form: o balão do navegador sai no idioma dele (P15). */
function validar(email: string, senha: string): ErrosDeCampo {
  const erros: ErrosDeCampo = {}
  if (email.trim() === '') erros.email = 'Informe o e-mail.'
  else if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) erros.email = 'Informe um e-mail válido.'
  if (senha === '') erros.senha = 'Informe a senha.'
  return erros
}

export function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [erro, setErro] = useState<string | null>(null)
  const [errosDeCampo, setErrosDeCampo] = useState<ErrosDeCampo>({})
  const [enviando, setEnviando] = useState(false)
  // Guardian N1: aviso vindo de outra página (ex.: TrocarSenhaPage depois do 204,
  // se o refresh que troca o token falhar) — não é erro, é informativo.
  const mensagem = (location.state as { mensagem?: string } | null)?.mensagem ?? null

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setErro(null)
    const locais = validar(email, senha)
    setErrosDeCampo(locais)
    if (Object.keys(locais).length > 0) return
    setEnviando(true)
    try {
      const data = await apiFetch<LoginResponse>('/auth/login', {
        method: 'POST',
        skipAuth: true,
        // /auth/login está no SEM_RETRY central do httpClient (Guardian N2): um 401 de
        // senha errada não pode virar 2 tentativas contadas no bloqueio do D21.
        body: { email, senha },
      })
      useAuthStore.getState().setSession(data.accessToken, data.usuario)
      const from = (location.state as { from?: Location } | null)?.from
      navigate(data.deveTrocarSenha ? '/trocar-senha' : (from?.pathname ?? '/'), { replace: true })
    } catch (err) {
      // 429 é limite de tentativas, não credencial errada — não faz sentido fingir
      // que é a mesma coisa, e não revela nada sobre a conta (Guardian L4).
      if (err instanceof ApiError && err.status === 429) {
        setErro('Muitas tentativas. Tente novamente em alguns minutos.')
      } else {
        // Mensagem sempre genérica — nunca revela se o e-mail existe, conta bloqueada
        // ou senha errada (D21/S-A12: qualquer falha de login vira 401 genérico).
        setErro('E-mail ou senha inválidos')
      }
    } finally {
      setEnviando(false)
    }
  }

  return (
    <section className="mx-auto max-w-sm">
      <h1 className="font-display text-2xl font-bold">Entrar</h1>
      {mensagem && (
        <p role="status" className="text-text-muted mt-2 text-sm">
          {mensagem}
        </p>
      )}
      <form onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3">
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="login-email">E-mail</label>
          <input
            id="login-email"
            type="email"
            aria-required="true"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={errosDeCampo.email ? true : undefined}
            aria-describedby={errosDeCampo.email ? 'erro-login-email' : undefined}
            className="border-border rounded-md border px-3 py-2"
            autoComplete="username"
          />
          {errosDeCampo.email && (
            <span id="erro-login-email" role="alert" className="text-on-air text-xs">
              {errosDeCampo.email}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="login-senha">Senha</label>
          <input
            id="login-senha"
            type="password"
            aria-required="true"
            value={senha}
            onChange={(e) => setSenha(e.target.value)}
            aria-invalid={errosDeCampo.senha ? true : undefined}
            aria-describedby={errosDeCampo.senha ? 'erro-login-senha' : undefined}
            className="border-border rounded-md border px-3 py-2"
            autoComplete="current-password"
          />
          {errosDeCampo.senha && (
            <span id="erro-login-senha" role="alert" className="text-on-air text-xs">
              {errosDeCampo.senha}
            </span>
          )}
        </div>
        {erro && (
          <p role="alert" className="text-on-air text-sm">
            {erro}
          </p>
        )}
        <button
          type="submit"
          disabled={enviando}
          className="bg-accent text-accent-contrast rounded-md px-3 py-2 disabled:opacity-50"
        >
          {enviando ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </section>
  )
}
