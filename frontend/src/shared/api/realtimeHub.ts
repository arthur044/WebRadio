import { HubConnectionBuilder, HubConnectionState, LogLevel } from '@microsoft/signalr'
import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useAlertasHarbor } from './alertasHarborStore'
import { useAuthStore } from './authStore'
import { getListenerId } from './listenerId'
import { criarTokenDoHub } from './tokenDoHub'

const HUB_URL = '/hubs/radio'

const ATRASO_MAX_MS = 30_000

/** Backoff exponencial 0s, 2s, 4s, ... com teto de 30s — nunca desiste (nunca devolve null). */
export function atrasoDeRetry(tentativa: number): number {
  return tentativa <= 0 ? 0 : Math.min(2 ** tentativa * 1000, ATRASO_MAX_MS)
}

/** Conexão que cai antes disso conta como queda rápida. */
const CONEXAO_ESTAVEL_MS = 10_000

/**
 * Backoff mínimo contra o laço de conectar e cair (P10): uma conexão que abre zera a contagem do
 * `withAutomaticReconnect`, então sem isto cada reconexão sairia na hora. `caiu` devolve a tentativa a usar em
 * `atrasoDeRetry`: 0 depois de uma conexão que durou, e crescente enquanto ela cair logo após abrir.
 */
export function criarControleDeQuedas(agora: () => number = Date.now) {
  let conectadoEm: number | null = null
  let rapidas = 0
  return {
    conectou(): void {
      conectadoEm = agora()
    },
    caiu(): number {
      const durou = conectadoEm === null || agora() - conectadoEm >= CONEXAO_ESTAVEL_MS
      rapidas = durou ? 0 : rapidas + 1
      conectadoEm = null
      return rapidas
    },
  }
}

/**
 * `withAutomaticReconnect` só cobre queda DEPOIS de conectado, e a política padrão desiste após
 * 4 tentativas. Aqui o `start()` inicial (e a retomada após `onclose`) repete com backoff até
 * conseguir ou até `cancelado()` virar true (unmount). `aoConectar` roda depois de cada `start()` que deu certo: o
 * handshake responde antes de a conexão entrar nos grupos (`RadioHub.OnConnectedAsync`), então um evento dessa janela
 * se perde e só a releitura por REST o recupera (E4-146). `aoFalhar` recebe o erro de cada tentativa.
 */
export async function iniciarComRetry(
  connection: Pick<import('@microsoft/signalr').HubConnection, 'start' | 'state'>,
  cancelado: () => boolean,
  esperar: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  aoConectar?: () => void,
  aoFalhar?: (erro: unknown) => void,
): Promise<void> {
  for (let tentativa = 0; !cancelado(); tentativa++) {
    if (connection.state !== HubConnectionState.Disconnected) return
    try {
      await connection.start()
      if (!cancelado()) aoConectar?.()
      return
    } catch (erro) {
      // Sem hub (deploy/rede) — a UI segue só com REST; tenta de novo com backoff.
      aoFalhar?.(erro)
    }
    await esperar(atrasoDeRetry(tentativa + 1))
  }
}

/** Teto do dedupe por eventoId (02-api-rest.md §10) — evita crescer sem limite numa aba aberta por dias. */
const MAX_EVENTOS_LEMBRADOS = 500

interface EventoBase {
  eventoId?: string
  ocorridoEmUtc: string
}

export function criarDedupe() {
  const vistos = new Set<string>()
  const ordem: string[] = []

  /** true se já processado (e marca como visto); false na 1ª vez. */
  return function jaProcessado(eventoId: string): boolean {
    if (vistos.has(eventoId)) return true
    vistos.add(eventoId)
    ordem.push(eventoId)
    if (ordem.length > MAX_EVENTOS_LEMBRADOS) {
      const maisAntigo = ordem.shift()
      if (maisAntigo !== undefined) vistos.delete(maisAntigo)
    }
    return false
  }
}

/**
 * Liga os 7 eventos do hub (02-api-rest.md §10) às invalidações de query que cada um afeta.
 * As chaves ('programa-ao-vivo', 'stream-info', ...) são o contrato entre este módulo e as
 * páginas que ainda vão consumi-las — combinar o nome ao criar cada `useQuery`.
 */
export function registrarEventos(
  connection: import('@microsoft/signalr').HubConnection,
  queryClient: QueryClient,
  jaProcessado: (eventoId: string) => boolean,
) {
  function on<T extends EventoBase>(nomeEvento: string, aoReceber: (dados: T) => void) {
    connection.on(nomeEvento, (dados: T) => {
      // Sem eventoId não dá pra deduplicar: processa sempre (invalidar é idempotente).
      if (dados.eventoId && jaProcessado(dados.eventoId)) return
      aoReceber(dados)
    })
  }

  on('ProgramaStatusAlterado', () => {
    queryClient.invalidateQueries({ queryKey: ['programa-ao-vivo'] })
    queryClient.invalidateQueries({ queryKey: ['grade-semana'] })
  })
  on('TocandoAgora', () => {
    queryClient.invalidateQueries({ queryKey: ['stream-info'] })
  })
  // O ao vivo muda a barra do player e o painel do Estúdio. Reler o `/stream/info` em vez de aplicar o
  // payload: a ordem de chegada não é garantida com mais de uma réplica (02 §10), e o REST é a fonte.
  on('TransmissaoAoVivoAlterada', () => {
    queryClient.invalidateQueries({ queryKey: ['stream-info'] })
  })
  on('PedidoCriado', () => {
    queryClient.invalidateQueries({ queryKey: ['pedidos-moderacao'] })
  })
  // Os dois vão para o `listener:{hash}` (Meus pedidos) e para `locutores` (a fila de moderação): cada tela relê a sua.
  on('PedidoModerado', () => {
    queryClient.invalidateQueries({ queryKey: ['pedidos-meus'] })
    queryClient.invalidateQueries({ queryKey: ['pedidos-moderacao'] })
  })
  on('PedidoTocado', () => {
    queryClient.invalidateQueries({ queryKey: ['pedidos-meus'] })
    queryClient.invalidateQueries({ queryKey: ['pedidos-moderacao'] })
  })
  on('MidiaSanitizada', () => {
    queryClient.invalidateQueries({ queryKey: ['midias'] })
  })
  // Não é evento de estado (06 §SignalR): o aviso vive só na memória da sessão e o `eventoId` repetido já foi
  // descartado acima.
  on('AlertaHarborFalhas', (dados) => {
    useAlertasHarbor.getState().registrar(dados)
  })
}

/**
 * Eventos podem ter se perdido durante a queda (02-api-rest.md §10): ao reconectar o cliente
 * ressincroniza por REST o que os eventos de estado mantêm em dia.
 */
export function invalidarEstadoDaRadio(queryClient: Pick<QueryClient, 'invalidateQueries'>) {
  queryClient.invalidateQueries({ queryKey: ['programa-ao-vivo'] })
  queryClient.invalidateQueries({ queryKey: ['grade-semana'] })
  queryClient.invalidateQueries({ queryKey: ['stream-info'] })
  // Pedidos criados e moderados durante a queda (E3-P02, E3-P03).
  queryClient.invalidateQueries({ queryKey: ['pedidos-meus'] })
  queryClient.invalidateQueries({ queryKey: ['pedidos-moderacao'] })
  // Mídias sanitizadas durante a queda (E4-P01): o status da biblioteca só muda por `MidiaSanitizada`.
  queryClient.invalidateQueries({ queryKey: ['midias'] })
}

/**
 * E1-P07: conecta no hub `/hubs/radio` (ainda sem backend — depende do E1-F10 do Forge; até
 * lá, `connection.start()` falha e fica em silêncio, sem tempo real, sem quebrar a REST) com
 * reconexão automática. `listenerId` vai na query da conexão (o padrão do SignalR não dá pra
 * mandar em header customizado no handshake WebSocket); o token vai via `accessTokenFactory`,
 * lido da store a cada tentativa — nunca uma cópia presa no closure, porque ele pode ter
 * mudado (refresh) entre a conexão inicial e uma reconexão — e renovado antes de vencer (`criarTokenDoHub`).
 */
export function useRealtimeHub(): void {
  const queryClient = useQueryClient()
  // A identidade do hub (papel/grupos) vem do token: nova sessão => nova conexão.
  const usuarioId = useAuthStore((estado) => estado.usuario?.id ?? null)

  useEffect(() => {
    const jaProcessado = criarDedupe()
    const tokenDoHub = criarTokenDoHub()
    const quedas = criarControleDeQuedas()
    let quedasRapidas = 0
    const connection = new HubConnectionBuilder()
      .withUrl(
        `${window.location.origin}${HUB_URL}?listenerId=${encodeURIComponent(getListenerId())}`,
        {
          accessTokenFactory: tokenDoHub.obter,
        },
      )
      .withAutomaticReconnect({
        nextRetryDelayInMilliseconds: (ctx) => {
          // Contagem 0 é a própria queda; as seguintes são tentativas de reconexão que falharam.
          if (ctx.previousRetryCount === 0) quedasRapidas = quedas.caiu()
          else tokenDoHub.anotarFalha(ctx.retryReason)
          return atrasoDeRetry(Math.max(ctx.previousRetryCount, quedasRapidas))
        },
      })
      // Em `Information`, o padrão, o SignalR imprime a URL do WebSocket com o `access_token` (P1).
      .configureLogging(LogLevel.Warning)
      .build()

    registrarEventos(connection, queryClient, jaProcessado)

    // 02-api-rest.md §10 / E1-P07: eventos podem ter se perdido durante a queda, então ao
    // reconectar invalida explicitamente em vez de confiar só nos eventos que chegarem depois.
    const aoConectar = () => {
      quedas.conectou()
      invalidarEstadoDaRadio(queryClient)
    }
    connection.onreconnected(aoConectar)

    let cancelado = false
    let espera: ReturnType<typeof setTimeout> | undefined
    const iniciar = () =>
      void iniciarComRetry(
        connection,
        () => cancelado,
        undefined,
        aoConectar,
        tokenDoHub.anotarFalha,
      )
    // Rede de segurança: se mesmo assim a conexão fechar, volta a tentar com backoff.
    connection.onclose(() => {
      if (cancelado) return
      espera = setTimeout(iniciar, atrasoDeRetry(quedas.caiu()))
    })
    iniciar()

    return () => {
      cancelado = true
      clearTimeout(espera)
      void connection.stop()
    }
  }, [queryClient, usuarioId])
}
