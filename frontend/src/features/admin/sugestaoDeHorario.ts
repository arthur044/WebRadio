import type { ProgramaDto } from '../../shared/api/types'

const MINUTO_MS = 60_000
const HORA_MS = 60 * MINUTO_MS
/** Menor programa que a API aceita (01 §2.3): um vão menor que isso não é horário livre. */
const DURACAO_MINIMA_MS = 5 * MINUTO_MS

type Janela = Pick<ProgramaDto, 'inicioUtc' | 'fimUtc' | 'status'>

/** Os programas que ocupam a grade, em ordem de início. */
function ocupados(programas: readonly Janela[]) {
  return programas
    .filter((p) => p.status === 'Agendado' || p.status === 'AoVivo')
    .map((p) => ({ inicio: Date.parse(p.inicioUtc), fim: Date.parse(p.fimUtc) }))
    .sort((a, b) => a.inicio - b.inicio)
}

/** P20: o primeiro horário livre a partir de agora, no minuto cheio seguinte. */
export function inicioSugerido(programas: readonly Janela[], agoraMs: number): number {
  const noMinuto = (ms: number) => Math.ceil(ms / MINUTO_MS) * MINUTO_MS
  let livre = noMinuto(agoraMs)
  for (const { inicio, fim } of ocupados(programas)) {
    if (inicio - livre >= DURACAO_MINIMA_MS) break
    if (fim > livre) livre = noMinuto(fim)
  }
  return livre
}

/** P20: uma hora depois do início, encurtado até o próximo programa quando ele começa antes. */
export function fimSugerido(programas: readonly Janela[], inicioMs: number): number {
  const proximo = ocupados(programas).find((p) => p.inicio > inicioMs)
  return Math.min(inicioMs + HORA_MS, proximo?.inicio ?? Number.POSITIVE_INFINITY)
}
