import { create } from 'zustand'
import type { UsuarioDto } from './types'
import { duracaoDoTokenMs } from './validadeDoToken'

interface AuthState {
  /** Só em memória — nunca localStorage/sessionStorage (spec: access token só em memória). */
  accessToken: string | null
  /** Quando o access token vence, no relógio do navegador (null: sem token ou ilegível). */
  expiraEmMs: number | null
  usuario: UsuarioDto | null
  /** true até a tentativa de restaurar sessão (POST /auth/refresh) no boot terminar. */
  restoring: boolean
  setSession: (accessToken: string, usuario: UsuarioDto) => void
  clearSession: () => void
  setRestoring: (restoring: boolean) => void
}

export const useAuthStore = create<AuthState>((set) => ({
  accessToken: null,
  expiraEmMs: null,
  usuario: null,
  restoring: true,
  setSession: (accessToken, usuario) => {
    const duracao = duracaoDoTokenMs(accessToken)
    set({ accessToken, usuario, expiraEmMs: duracao === null ? null : Date.now() + duracao })
  },
  clearSession: () => set({ accessToken: null, expiraEmMs: null, usuario: null }),
  setRestoring: (restoring) => set({ restoring }),
}))
