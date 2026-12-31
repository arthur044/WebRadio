import { useState, type FormEvent } from 'react'
import { apiFetchComEtag } from '../../shared/api/httpClient'
import { descreverErro, semVersao, type ErroDescrito } from '../../shared/api/descreverErro'
import type { ProgramaDto, ProgramaRequest } from '../../shared/api/types'
import {
  DATA_HORA_VAZIA,
  dataHoraDeUtc,
  utcDeDataHora,
  type DataHora,
} from '../../shared/lib/dataHora'
import { CampoDataHora } from '../../shared/ui/CampoDataHora'
import { ConflitoDeGrade } from './ConflitoDeGrade'
import { fimSugerido, inicioSugerido } from './sugestaoDeHorario'
import type { LocutorOpcao } from './useLocutores'

const HORA_MS = 3_600_000
const MINUTO_MS = 60_000
const DURACAO_MINIMA_MS = 5 * MINUTO_MS
const DURACAO_MAXIMA_MS = 12 * HORA_MS

type Campo = 'titulo' | 'descricao' | 'locutorId' | 'inicioUtc' | 'fimUtc'
type ErrosDeCampo = Partial<Record<Campo, string>>

interface ProgramaFormProps {
  /** `null` = programa novo. */
  programa: ProgramaDto | null
  /** ETag lido no `GET /programas/{id}`; vai no `If-Match` do `PUT`. `null` no programa novo. */
  etag: string | null
  locutores: LocutorOpcao[]
  /** Programas de agora em diante, para sugerir o horário do programa novo; `undefined` enquanto carregam. */
  proximos?: ProgramaDto[]
  /** Aviso que sobreviveu a uma recarga (412, transição inválida): o formulário é remontado. */
  avisoInicial: string | null
  onSalvo: (mensagem: string) => void
  onDescartar: () => void
  /** O que a tela mostra está velho: o pai relê o programa e remonta o formulário. */
  onRecarregar: (erro: ErroDescrito) => void
}

/**
 * Horário mostrado no formulário (P20): o que o Admin digitou ou, no programa novo, a sugestão para os campos em que
 * ele não mexeu. O fim sugerido acompanha o início digitado.
 */
function horarios(
  inicioDigitado: DataHora | null,
  fimDigitado: DataHora | null,
  proximos: ProgramaDto[] | undefined,
  agoraMs: number,
): { inicio: DataHora; fim: DataHora } {
  const sugestao = (ms: number) => dataHoraDeUtc(new Date(ms).toISOString())
  const inicio =
    inicioDigitado ?? (proximos ? sugestao(inicioSugerido(proximos, agoraMs)) : DATA_HORA_VAZIA)
  const inicioUtc = utcDeDataHora(inicio)
  const fim =
    fimDigitado ??
    (proximos && inicioUtc !== null
      ? sugestao(fimSugerido(proximos, Date.parse(inicioUtc)))
      : DATA_HORA_VAZIA)
  return { inicio, fim }
}

/** As regras de texto e de horário do `01 §2.3`, para o Admin ver o erro sem uma ida à API. */
function validar(
  valores: { titulo: string; descricao: string; locutorId: string },
  inicioUtc: string | null,
  fimUtc: string | null,
): ErrosDeCampo {
  const erros: ErrosDeCampo = {}
  const titulo = valores.titulo.trim()
  if (titulo === '') erros.titulo = 'Informe o título.'
  else if (titulo.length > 120) erros.titulo = 'O título tem no máximo 120 caracteres.'
  if (valores.descricao.trim().length > 1000) {
    erros.descricao = 'A descrição tem no máximo 1000 caracteres.'
  }
  if (valores.locutorId === '') erros.locutorId = 'Escolha o locutor.'
  if (inicioUtc === null) erros.inicioUtc = 'Informe o início (dd/mm/aaaa e hh:mm).'
  if (fimUtc === null) erros.fimUtc = 'Informe o fim (dd/mm/aaaa e hh:mm).'

  if (inicioUtc !== null && fimUtc !== null) {
    const duracao = new Date(fimUtc).getTime() - new Date(inicioUtc).getTime()
    if (duracao <= 0) erros.fimUtc = 'O fim precisa ser depois do início.'
    else if (duracao < DURACAO_MINIMA_MS || duracao > DURACAO_MAXIMA_MS) {
      erros.fimUtc = 'A duração precisa estar entre 5 minutos e 12 horas.'
    }
  }
  return erros
}

const entrada = 'border-border bg-surface-raised rounded-md border px-3 py-2'

export function ProgramaForm({
  programa,
  etag,
  locutores,
  proximos,
  avisoInicial,
  onSalvo,
  onDescartar,
  onRecarregar,
}: ProgramaFormProps) {
  /** O "agora" da sugestão de horário: o de quando o formulário abriu e, depois, o da última tentativa de salvar. */
  const [referencia, setReferencia] = useState(() => Date.now())
  const [titulo, setTitulo] = useState(programa?.titulo ?? '')
  const [descricao, setDescricao] = useState(programa?.descricao ?? '')
  const [locutorId, setLocutorId] = useState(programa?.locutor.id ?? '')
  const [inicioDigitado, setInicio] = useState<DataHora | null>(() =>
    programa ? dataHoraDeUtc(programa.inicioUtc) : null,
  )
  const [fimDigitado, setFim] = useState<DataHora | null>(() =>
    programa ? dataHoraDeUtc(programa.fimUtc) : null,
  )
  const { inicio, fim } = horarios(inicioDigitado, fimDigitado, proximos, referencia)
  const [erros, setErros] = useState<ErrosDeCampo>({})
  const [erro, setErro] = useState<ErroDescrito | null>(
    avisoInicial
      ? {
          mensagem: avisoInicial,
          campos: {},
          conflitoComId: null,
          recarregar: false,
          esperarSegundos: null,
        }
      : null,
  )
  const [enviando, setEnviando] = useState(false)

  // O locutor do programa continua selecionável mesmo que já não esteja na lista (desativado, rebaixado). O
  // ProgramaDto não traz o papel dele, então o rótulo diz só que está fora da lista, sem chutar Locutor ou Admin.
  const opcoes = locutores.map((l) => ({
    id: l.id,
    rotulo: l.role === 'Admin' ? `${l.nome} (Admin)` : l.nome,
  }))
  if (programa && !locutores.some((l) => l.id === programa.locutor.id)) {
    opcoes.push({ id: programa.locutor.id, rotulo: `${programa.locutor.nome} (fora da lista)` })
  }
  const titulos = programa ? 'Editar programa' : 'Novo programa'

  async function enviar(e: FormEvent) {
    e.preventDefault()
    setErro(null)

    // Recalculado na hora de salvar: um "agora" sugerido há mais de 1 min seria recusado pela API (P20). A tela passa
    // a mostrar o mesmo horário que vai, inclusive quando a validação ou a API recusam.
    const agora = Date.now()
    setReferencia(agora)
    const aEnviar = horarios(inicioDigitado, fimDigitado, proximos, agora)
    const inicioUtc = utcDeDataHora(aEnviar.inicio)
    const fimUtc = utcDeDataHora(aEnviar.fim)
    const locais = validar({ titulo, descricao, locutorId }, inicioUtc, fimUtc)
    setErros(locais)
    if (Object.keys(locais).length > 0 || inicioUtc === null || fimUtc === null) return

    if (programa && etag === null) {
      // Sem ETag não há como mandar o If-Match: não arrisca sobrescrever uma edição alheia.
      onRecarregar(semVersao())
      return
    }

    const corpo: ProgramaRequest = {
      titulo: titulo.trim(),
      descricao: descricao.trim() === '' ? null : descricao.trim(),
      locutorId,
      inicioUtc,
      fimUtc,
    }

    setEnviando(true)
    try {
      await apiFetchComEtag<ProgramaDto>(
        programa ? `/programas/${encodeURIComponent(programa.id)}` : '/programas',
        {
          method: programa ? 'PUT' : 'POST',
          headers: programa ? { 'If-Match': etag! } : undefined,
          body: corpo,
        },
      )
      onSalvo(programa ? 'Programa atualizado.' : 'Programa criado.')
    } catch (err) {
      const descrito = descreverErro(err)
      setErro(descrito)
      setErros(descrito.campos)
      if (descrito.recarregar) onRecarregar(descrito)
    } finally {
      setEnviando(false)
    }
  }

  function campo(nome: Campo) {
    return {
      'aria-invalid': erros[nome] ? true : undefined,
      'aria-describedby': erros[nome] ? `erro-${nome}` : undefined,
    } as const
  }

  function mensagemDoCampo(nome: Campo) {
    return erros[nome] ? (
      <p id={`erro-${nome}`} className="text-on-air text-xs">
        {erros[nome]}
      </p>
    ) : null
  }

  return (
    <form
      aria-label={titulos}
      onSubmit={enviar}
      noValidate
      className="border-border bg-surface-raised mt-4 flex flex-col gap-3 rounded-lg border p-4"
    >
      <h2 className="font-display text-lg font-bold">{titulos}</h2>

      {erro && (
        <div role="alert" className="text-on-air text-sm">
          <p>{erro.mensagem}</p>
          {erro.conflitoComId && <ConflitoDeGrade programaId={erro.conflitoComId} />}
        </div>
      )}

      <label className="flex flex-col gap-1 text-sm">
        Título
        <input
          value={titulo}
          onChange={(e) => setTitulo(e.target.value)}
          className={entrada}
          {...campo('titulo')}
        />
        {mensagemDoCampo('titulo')}
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Descrição
        <textarea
          value={descricao}
          onChange={(e) => setDescricao(e.target.value)}
          rows={3}
          className={entrada}
          {...campo('descricao')}
        />
        {mensagemDoCampo('descricao')}
      </label>

      <label className="flex flex-col gap-1 text-sm">
        Locutor
        <select
          value={locutorId}
          onChange={(e) => setLocutorId(e.target.value)}
          className={entrada}
          {...campo('locutorId')}
        >
          <option value="" disabled>
            Selecione…
          </option>
          {opcoes.map((l) => (
            <option key={l.id} value={l.id}>
              {l.rotulo}
            </option>
          ))}
        </select>
        {mensagemDoCampo('locutorId')}
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <CampoDataHora
          nome="Início"
          valor={inicio}
          aoMudar={setInicio}
          erro={erros.inicioUtc}
          idErro="erro-inicioUtc"
          className={entrada}
        />
        <CampoDataHora
          nome="Fim"
          valor={fim}
          aoMudar={setFim}
          erro={erros.fimUtc}
          idErro="erro-fimUtc"
          className={entrada}
        />
      </div>

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={enviando}
          className="bg-accent text-accent-contrast rounded-md px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          {programa ? 'Salvar alterações' : 'Criar programa'}
        </button>
        <button
          type="button"
          onClick={onDescartar}
          disabled={enviando}
          className="border-border rounded-md border px-4 py-2 text-sm font-medium"
        >
          Descartar
        </button>
      </div>
    </form>
  )
}
