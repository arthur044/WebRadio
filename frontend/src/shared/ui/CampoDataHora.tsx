import type { ChangeEvent, InputHTMLAttributes } from 'react'
import { mascarar, type DataHora } from '../lib/dataHora'

/*
 * Os campos nativos de data e hora seguem o idioma do navegador (AM/PM, mm/dd/aaaa) e o `lang` da página não muda
 * isso (P16). Estes são texto com máscara, sempre dd/mm/aaaa e 24 h.
 */

type EntradaProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  valor: string
  aoMudar: (valor: string) => void
}

function EntradaComMascara({
  valor,
  aoMudar,
  tamanhos,
  separador,
  ...resto
}: EntradaProps & { tamanhos: readonly number[]; separador: string }) {
  function mudar(e: ChangeEvent<HTMLInputElement>) {
    const { value, selectionStart } = e.target
    // Editando no meio do texto, reescrever jogaria o cursor para o fim.
    aoMudar(selectionStart === value.length ? mascarar(value, tamanhos, separador) : value)
  }
  return (
    <input
      {...resto}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={valor}
      onChange={mudar}
    />
  )
}

export function CampoData(props: EntradaProps) {
  return (
    <EntradaComMascara placeholder="dd/mm/aaaa" {...props} tamanhos={[2, 2, 4]} separador="/" />
  )
}

function CampoHora(props: EntradaProps) {
  return <EntradaComMascara placeholder="hh:mm" {...props} tamanhos={[2, 2]} separador=":" />
}

interface CampoDataHoraProps {
  /** Nome curto, que vira o rótulo de cada caixa: "Início: data" e "Início: hora". */
  nome: string
  valor: DataHora
  aoMudar: (valor: DataHora) => void
  erro?: string
  idErro: string
  className: string
}

export function CampoDataHora({
  nome,
  valor,
  aoMudar,
  erro,
  idErro,
  className,
}: CampoDataHoraProps) {
  const comum = {
    'aria-invalid': erro ? true : undefined,
    'aria-describedby': erro ? idErro : undefined,
  } as const
  return (
    <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
      <legend className="mb-1">{nome} (horário de Brasília)</legend>
      <div className="flex gap-2">
        <CampoData
          {...comum}
          aria-label={`${nome}: data`}
          valor={valor.data}
          aoMudar={(data) => aoMudar({ ...valor, data })}
          className={`${className} min-w-0 flex-1`}
        />
        <CampoHora
          {...comum}
          aria-label={`${nome}: hora`}
          valor={valor.hora}
          aoMudar={(hora) => aoMudar({ ...valor, hora })}
          className={`${className} w-24`}
        />
      </div>
      {erro && (
        <p id={idErro} className="text-on-air text-xs">
          {erro}
        </p>
      )}
    </fieldset>
  )
}
