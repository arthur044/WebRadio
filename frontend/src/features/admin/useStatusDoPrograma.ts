import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '../../shared/api/httpClient'
import type { ProgramaDto } from '../../shared/api/types'

/**
 * Status atual do programa em edição, que o Worker muda sozinho (P4). É uma consulta separada da que preenche o
 * formulário de propósito: reler aquela trocaria o `If-Match` por baixo do que o Admin digitou, e o `PUT`
 * sobrescreveria uma edição alheia. A chave começa por `'grade-semana'`: o `ProgramaStatusAlterado` do hub a invalida.
 */
export function useStatusDoPrograma(id: string | null) {
  return useQuery({
    queryKey: ['grade-semana', 'status', id],
    queryFn: () => apiFetch<ProgramaDto>(`/programas/${encodeURIComponent(id!)}`),
    enabled: id !== null,
    select: (programa) => programa.status,
    gcTime: 0,
    retry: false,
  })
}
