import { create } from 'zustand'
import { NOME_RADIO } from '../../shared/lib/nomeRadio'
import { readStorage, writeStorage } from '../../shared/lib/safeStorage'

export const STREAM_URL = '/stream/radio.mp3'

const VOLUME_KEY = 'webradio:player:volume'
const MUTED_KEY = 'webradio:player:muted'

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30_000

export type PlayerStatus = 'idle' | 'connecting' | 'playing' | 'paused' | 'error'

interface PlayerState {
  status: PlayerStatus
  volume: number
  muted: boolean
  nowPlaying: string | null
  reconnectAttempt: number
  /** true quando o usuário pausou de propósito — suprime a reconexão automática. */
  userPaused: boolean
}

interface PlayerActions {
  attachAudioElement: (el: HTMLAudioElement | null) => void
  play: () => void
  pause: () => void
  toggle: () => void
  /** Tenta voltar já, sem esperar o backoff: usada quando o servidor mostra que o stream está de pé. */
  reconectarAgora: () => void
  setVolume: (volume: number) => void
  toggleMute: () => void
  setNowPlaying: (title: string | null) => void
}

let audioEl: HTMLAudioElement | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let detachListeners: (() => void) | null = null

function clearReconnectTimer() {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
}

/**
 * Stream ao vivo: o `<audio>` guarda o que já baixou e `play()` continuaria dali, minutos atrás (P17). Pede a fonte
 * de novo, com um parâmetro que impede o navegador de reaproveitar o buffer.
 */
function recarregarAoVivo(el: HTMLAudioElement) {
  el.src = `${STREAM_URL}?t=${Date.now()}`
  el.load()
}

/**
 * Sem estes handlers, o play do teclado de mídia, do fone ou da tela bloqueada chama o `<audio>` direto, que
 * retomaria o buffer velho. `null` desliga.
 */
function ligarControlesDoSistema(acoes: { play: () => void; pause: () => void } | null) {
  if (!('mediaSession' in navigator)) return
  navigator.mediaSession.setActionHandler('play', acoes && acoes.play)
  navigator.mediaSession.setActionHandler('pause', acoes && acoes.pause)
}

function updateMediaSession(title: string | null, status: PlayerStatus) {
  if (!('mediaSession' in navigator)) return
  navigator.mediaSession.metadata = new MediaMetadata({
    title: title ?? NOME_RADIO,
    artist: NOME_RADIO,
  })
  navigator.mediaSession.playbackState = status === 'playing' ? 'playing' : 'paused'
}

export const usePlayerStore = create<PlayerState & PlayerActions>((set, get) => ({
  status: 'idle',
  volume: (() => {
    const stored = Number(readStorage(VOLUME_KEY))
    return Number.isFinite(stored) && stored >= 0 && stored <= 1 ? stored : 1
  })(),
  muted: readStorage(MUTED_KEY) === 'true',
  nowPlaying: null,
  reconnectAttempt: 0,
  userPaused: false,

  attachAudioElement: (el) => {
    // Guardian L7: cada attach adicionava listeners novos sem tirar os antigos — em
    // StrictMode (dev) ou numa re-attach de verdade, os handlers duplicavam. Desliga
    // o attach anterior antes de ligar (ou de sair, se el for null no unmount).
    detachListeners?.()
    detachListeners = null
    audioEl = el
    if (!el) return

    const { volume, muted } = get()
    el.volume = volume
    el.muted = muted

    const onPlaying = () => {
      clearReconnectTimer()
      set({ status: 'playing', reconnectAttempt: 0 })
      updateMediaSession(get().nowPlaying, 'playing')
    }
    const onPause = () => {
      if (!get().userPaused) return
      set({ status: 'paused' })
      updateMediaSession(get().nowPlaying, 'paused')
    }
    const onWaiting = () => set({ status: 'connecting' })

    // Guardian M5: um stream ao vivo nunca devia "terminar" — se o Icecast fechar a
    // conexão de forma limpa (troca de fonte, restart), o <audio> dispara 'ended',
    // não 'error'/'stalled', e sem isso a barra ficava presa em "Ao vivo" sem som.
    const scheduleReconnect = () => {
      if (get().userPaused) return
      set({ status: 'error' })
      clearReconnectTimer()
      const attempt = get().reconnectAttempt
      // Jitter: evita que todos os ouvintes reconectem no mesmo milissegundo depois
      // de um restart do Icecast.
      const jitter = Math.random() * 250
      const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS) + jitter
      reconnectTimer = setTimeout(() => {
        set({ reconnectAttempt: attempt + 1 })
        const current = audioEl
        if (!current) return
        recarregarAoVivo(current)
        current.play().catch(() => {
          /* a próxima tentativa de reconexão cobre a falha */
        })
      }, delay)
    }

    el.addEventListener('playing', onPlaying)
    el.addEventListener('pause', onPause)
    el.addEventListener('waiting', onWaiting)
    el.addEventListener('error', scheduleReconnect)
    el.addEventListener('stalled', scheduleReconnect)
    el.addEventListener('ended', scheduleReconnect)
    ligarControlesDoSistema({ play: () => get().play(), pause: () => get().pause() })

    detachListeners = () => {
      ligarControlesDoSistema(null)
      el.removeEventListener('playing', onPlaying)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('waiting', onWaiting)
      el.removeEventListener('error', scheduleReconnect)
      el.removeEventListener('stalled', scheduleReconnect)
      el.removeEventListener('ended', scheduleReconnect)
    }
  },

  play: () => {
    if (!audioEl) return
    set({ userPaused: false, status: 'connecting' })
    recarregarAoVivo(audioEl)
    audioEl.play().catch(() => set({ status: 'error' }))
  },

  pause: () => {
    if (!audioEl) return
    clearReconnectTimer()
    set({ userPaused: true })
    audioEl.pause()
  },

  toggle: () => {
    const { status, play, pause } = get()
    if (status === 'playing' || status === 'connecting') pause()
    else play()
  },

  reconectarAgora: () => {
    const { status, userPaused } = get()
    if (!audioEl || userPaused || status !== 'error') return
    clearReconnectTimer()
    set({ status: 'connecting' })
    recarregarAoVivo(audioEl)
    audioEl.play().catch(() => set({ status: 'error' }))
  },

  setVolume: (volume) => {
    const clamped = Math.min(1, Math.max(0, volume))
    if (audioEl) audioEl.volume = clamped
    writeStorage(VOLUME_KEY, String(clamped))
    set({ volume: clamped })
  },

  toggleMute: () => {
    const next = !get().muted
    if (audioEl) audioEl.muted = next
    writeStorage(MUTED_KEY, String(next))
    set({ muted: next })
  },

  setNowPlaying: (title) => {
    set({ nowPlaying: title })
    updateMediaSession(title, get().status)
  },
}))
