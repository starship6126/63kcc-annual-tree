'use client';

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Menu, Music2, Pause, Play, Volume2, VolumeX, X } from 'lucide-react';
import { createCarolPlaylist, snowCarol, type Carol } from './scene-carols';
import styles from './SceneMusic.module.css';

const PREFERENCES_KEY = 'kcc-stage-music-v1';
type AudioGraph = { context: AudioContext; source: MediaElementAudioSourceNode; gain: GainNode };

export default function SceneMusic({ snow, home = false, children }: { snow: boolean; home?: boolean; children?: ReactNode }) {
  const menuId = useId();
  const panelId = useId();
  const titleId = useId();
  const volumeId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const graphRef = useRef<AudioGraph | null>(null);
  const mounted = useRef(false);
  const playAttempt = useRef(0);
  const wantsPlayback = useRef(false);
  const hasPlayed = useRef(false);
  const [nextCarol] = useState(createCarolPlaylist);
  const [track, setTrack] = useState<Carol | null>(null);
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [pending, setPending] = useState(false);
  const [volume, setVolume] = useState(25);
  const [muted, setMuted] = useState(false);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    mounted.current = true;
    try {
      const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? 'null') as { volume?: unknown; muted?: unknown } | null;
      if (saved && typeof saved.volume === 'number' && Number.isFinite(saved.volume)) setVolume(Math.max(0, Math.min(100, Math.round(saved.volume))));
      if (saved && typeof saved.muted === 'boolean') setMuted(saved.muted);
    } catch { /* Music also works when browser storage is unavailable. */ }
    setPreferencesReady(true);
    const audio = audioRef.current;
    return () => {
      mounted.current = false;
      wantsPlayback.current = false;
      playAttempt.current++;
      audio?.pause();
      if (audio?.hasAttribute('src')) {
        audio.removeAttribute('src');
        audio.load();
      }
      const graph = graphRef.current;
      if (graph) {
        graph.source.disconnect(); graph.gain.disconnect();
        void graph.context.close().catch(() => {});
        graphRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      const graph = graphRef.current;
      audioRef.current.volume = graph ? 1 : volume / 100;
      if (graph) graph.gain.gain.setTargetAtTime(muted ? 0 : volume / 100, graph.context.currentTime, .015);
      audioRef.current.muted = muted;
    }
    if (!preferencesReady) return;
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ volume, muted })); }
    catch { /* Playback does not depend on saving preferences. */ }
  }, [volume, muted, preferencesReady]);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const hideMenu = useCallback(() => {
    setOpen(false); setMenuOpen(false);
    menuToggleRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLButtonElement>('[data-music-play]')?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (open && event.target instanceof Node && !rootRef.current?.contains(event.target)) close();
    };
    const keydown = (event: KeyboardEvent) => {
      // A native letter dialog owns Escape while the dock is inert behind it.
      if (document.querySelector('dialog[open]')) return;
      const withinDock = event.target instanceof Node && rootRef.current?.contains(event.target);
      if (event.key === 'Escape' && (open || (!home && withinDock))) {
        event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation();
        if (open) close(); else hideMenu();
      } else if (withinDock && ['f', 'F', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        // Controls keep their native behavior without moving the presentation.
        event.stopPropagation();
      }
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', keydown, true);
    return () => { document.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', keydown, true); };
  }, [open, menuOpen, close, hideMenu, home]);

  function audioGraph(audio: HTMLAudioElement): AudioGraph | null {
    if (graphRef.current) return graphRef.current;
    const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return null;
    let context: AudioContext | undefined;
    try {
      // Create and connect exactly once, only after a user's playback gesture.
      context = new Context();
      const gain = context.createGain();
      gain.gain.value = muted ? 0 : volume / 100; gain.connect(context.destination);
      const source = context.createMediaElementSource(audio); source.connect(gain);
      graphRef.current = { context, source, gain };
      audio.volume = 1;
      return graphRef.current;
    } catch {
      void context?.close().catch(() => {});
      audio.volume = volume / 100;
      return null;
    }
  }

  async function play(advance = false) {
    const audio = audioRef.current;
    if (!audio) return;
    const attempt = ++playAttempt.current;
    wantsPlayback.current = true;
    setPending(true); setError('');
    try {
      const source = audio.getAttribute('src');
      if (advance || !source || snow !== (source === snowCarol.src)) {
        const next = nextCarol(snow);
        audio.src = next.src;
        setTrack(next);
      } else if (audio.error) {
        audio.load();
      }
      const graph = audioGraph(audio);
      const resume = graph && graph.context.state !== 'running' ? graph.context.resume() : Promise.resolve();
      // Both calls happen in the gesture, before awaiting either promise.
      await Promise.all([resume, audio.play()]);
      if (mounted.current && playAttempt.current === attempt) {
        hasPlayed.current = true;
        setPlaying(!audio.paused);
      }
    } catch (reason) {
      if (mounted.current && playAttempt.current === attempt) {
        wantsPlayback.current = false;
        audio.pause();
        setPlaying(false);
        setError(reason instanceof DOMException && reason.name === 'NotAllowedError' ? '브라우저가 재생을 막았어요. 다시 눌러주세요.' : '음악을 불러오지 못했어요. 다시 시도해 주세요.');
      }
    } finally {
      if (mounted.current && playAttempt.current === attempt) setPending(false);
    }
  }

  function pause() {
    wantsPlayback.current = false;
    playAttempt.current++;
    audioRef.current?.pause();
    setPlaying(false); setPending(false);
  }

  const switchWeather = useEffectEvent(() => {
    if (wantsPlayback.current) void play();
  });
  useEffect(() => { switchWeather(); }, [snow]);

  const quiet = muted || volume === 0;
  const playbackState = !playing ? '일시정지' : quiet ? '음소거' : '재생 중';
  const firstPlay = !hasPlayed.current && !playing && !pending;
  const trigger = <button ref={triggerRef} type="button" className={styles.trigger} aria-controls={panelId} aria-expanded={open} aria-haspopup="dialog" aria-label={firstPlay ? '음악 켜기' : '배경음악 설정'} onClick={() => {
    setOpen(value => !value);
    if (firstPlay) void play();
  }}>
    {playing && quiet ? <VolumeX aria-hidden="true" /> : <Music2 aria-hidden="true" />}<span>{firstPlay ? '음악 켜기' : '배경음악'}</span>
  </button>;
  return <div ref={rootRef} className={home ? `${styles.root} ${styles.home}` : styles.root} data-stage-dock-open={home ? undefined : menuOpen} data-stage-music-open={open}>
    <audio ref={audioRef} loop={snow} preload="none" aria-hidden="true"
      onPlaying={() => { if (mounted.current) { hasPlayed.current = true; setPlaying(!audioRef.current?.paused); } }}
      onPause={({ currentTarget: audio }) => {
        if (mounted.current && audio.paused) {
          setPlaying(false);
          if (!audio.ended) wantsPlayback.current = false;
        }
      }}
      onEnded={() => { if (wantsPlayback.current) void play(true); }}
      onError={({ currentTarget: audio }) => {
        if (mounted.current && audio.error) {
          wantsPlayback.current = false;
          setPlaying(false); setPending(false); setError('음악을 불러오지 못했어요. 다시 시도해 주세요.');
        }
      }} />
    {open ? <div ref={panelRef} id={panelId} className={styles.panel} role="dialog" aria-modal="false" aria-labelledby={titleId}>
      <div className={styles.heading}><h2 id={titleId}>배경음악</h2><button type="button" className={styles.iconButton} onClick={close} aria-label="음악 설정 닫기"><X aria-hidden="true" /></button></div>
      <div className={styles.controls}>
        <button type="button" data-music-play className={styles.playButton} onClick={() => { if (playing || pending) pause(); else void play(); }} aria-pressed={playing}>
          {playing || pending ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}<span>{pending ? '재생 취소' : playing ? '일시정지' : error ? '다시 시도' : '음악 재생'}</span>
        </button>
        <button type="button" className={styles.iconButton} disabled={Boolean(error)} onClick={() => setMuted(value => !value)} aria-label={muted ? '음소거 해제' : '음소거'} aria-pressed={muted}>
          {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        </button>
      </div>
      <div className={styles.volumeLabel}><label htmlFor={volumeId}>볼륨</label><output htmlFor={volumeId}>{volume}%</output></div>
      <input id={volumeId} className={styles.range} type="range" min="0" max="100" step="1" value={volume} disabled={Boolean(error)} onChange={event => setVolume(Number(event.target.value))} aria-valuetext={`${volume}%`} />
      <p className={styles.status} role="status">{error || (pending ? '음악을 준비하고 있어요.' : track ? `${track.title} · ${playbackState}` : '재생 버튼을 누르면 음악이 시작돼요.')}</p>
      {track && <a className={styles.credit} href={track.sourceUrl} target="_blank" rel="noopener noreferrer">{track.artist} · 원본 연주</a>}
    </div> : null}
    {home ? trigger : <div className={styles.dock} role="group" aria-label="화면 메뉴">
      <div id={menuId} className={styles.items} hidden={!menuOpen} inert={!menuOpen} onClick={event => {
        if (event.target instanceof Element && event.target.closest('button') !== triggerRef.current) setOpen(false);
      }}>
        {trigger}
        {children}
      </div>
      <button ref={menuToggleRef} type="button" className={styles.menuToggle} aria-label={menuOpen ? '화면 메뉴 숨기기' : '화면 메뉴 보이기'} aria-controls={menuId} aria-expanded={menuOpen} onClick={() => {
        if (menuOpen) hideMenu(); else setMenuOpen(true);
      }}>{menuOpen ? <ChevronDown aria-hidden="true" /> : <Menu aria-hidden="true" />}</button>
    </div>}
  </div>;
}
