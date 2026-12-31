import { campoLocalBrasiliaParaUtc, utcParaCampoLocalBrasilia } from './timezone'

/** O que o Admin digita, sempre no padrão brasileiro: `dd/mm/aaaa` e `hh:mm` (24 h), em horário de Brasília. */
export interface DataHora {
  data: string
  hora: string
}

export const DATA_HORA_VAZIA: DataHora = { data: '', hora: '' }

export function estaVazia({ data, hora }: DataHora): boolean {
  return data.trim() === '' && hora.trim() === ''
}

/** `dd/mm/aaaa` -> chave `aaaa-mm-dd`, ou `''` se o texto não tiver esse formato. Não confere se o dia existe. */
export function chaveDeDataBr(texto: string): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texto.trim())
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''
}

export function dataBrDeChave(chave: string): string {
  const [ano, mes, dia] = chave.split('-')
  return `${dia}/${mes}/${ano}`
}

export function dataHoraDeUtc(isoUtc: string): DataHora {
  const [chave, hora] = utcParaCampoLocalBrasilia(isoUtc).split('T')
  return { data: dataBrDeChave(chave), hora }
}

/** Instante UTC do que foi digitado, ou `null` se incompleto ou inexistente (31/02, 24:00). */
export function utcDeDataHora({ data, hora }: DataHora): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hora.trim())
  return m
    ? campoLocalBrasiliaParaUtc(`${chaveDeDataBr(data)}T${m[1].padStart(2, '0')}:${m[2]}`)
    : null
}

/**
 * Máscara de digitação: põe o separador quando um grupo enche e chega mais um dígito, e respeita o separador
 * digitado. Assim apagar volta sem o separador reaparecer.
 */
export function mascarar(texto: string, tamanhos: readonly number[], separador: string): string {
  const grupos = ['']
  for (const caractere of texto) {
    let atual = grupos.length - 1
    const temProximo = grupos.length < tamanhos.length
    if (/\d/.test(caractere)) {
      if (grupos[atual].length === tamanhos[atual] && temProximo) atual = grupos.push('') - 1
      if (grupos[atual].length < tamanhos[atual]) grupos[atual] += caractere
    } else if (grupos[atual] !== '' && temProximo) {
      grupos.push('')
    }
  }
  return grupos.join(separador)
}
