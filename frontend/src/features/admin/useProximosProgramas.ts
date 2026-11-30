import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '../../shared/api/httpClient'
import type { ProgramaDto } from '../../shared/api/types'

/** A API aceita até 31 dias de intervalo (02 §4). */
const HORIZONTE_MS = 30 * 24 * 3_600_000

/**
 * Programas de agora em diante, para sugerir o horário de um programa novo (a grade da tela é só a semana escolhida).
 * A chave começa por `'grade-semana'`: o hub a invalida junto com a grade.
 */
export function useProximosProgramas(ativo: boolean) {
  return useQuery({
    queryKey: ['grade-semana', 'proximos'],
    queryFn: () => {
      const agora = Date.now()
      const deUtc = new Date(agora).toISOString()
      const ateUtc = new Date(agora + HORIZONTE_MS).toISOString()
      return apiFetch<ProgramaDto[]>(
        `/programas?deUtc=${encodeURIComponent(deUtc)}&ateUtc=${encodeURIComponent(ateUtc)}`,
      )
    },
    enabled: ativo,
    gcTime: 0,
  })
}
