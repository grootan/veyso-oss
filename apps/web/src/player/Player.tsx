import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
// Imported from their own files, not the package index: the index also loads
// zod and the rest of core, and this page has a small download budget.
import { startLanguage } from "../../../../packages/core/src/share.js";
import { toWebVtt } from "../../../../packages/core/src/subtitles.js";
import { Controls } from "./Controls.js";
import { Gate } from "./Gate.js";
import {
  NOT_AVAILABLE,
  captionsOnStart,
  loadFailure,
  parseShare,
  readGateToken,
  resumeAt,
  saveGateToken,
  shouldCountView,
  viewerId,
  wantsAutoplay,
} from "./playerLogic.js";
import type { PublicShare } from "./types.js";

type Where = { surface: "link" | "embed"; slug: string } | null;

const json = { "content-type": "application/json" };

function openStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const Failed = ({ message }: { message: string }) => <div className="pl-center">{message}</div>;

export function Player({ where }: { where: Where }) {
  const storage = useMemo(openStorage, []);
  const [share, setShare] = useState<PublicShare | null>(null);
  const [failure, setFailure] = useState<string | null>(where === null ? NOT_AVAILABLE : null);
  const [token, setToken] = useState<string | null>(() => (where ? readGateToken(storage, where.slug) : null));
  const [language, setLanguage] = useState<string | null>(null);
  const [captions, setCaptions] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const autoplay = useMemo(() => wantsAutoplay(window.location.search), []);
  const [muted, setMuted] = useState(autoplay);
  const [trackUrl, setTrackUrl] = useState<string | null>(null);

  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const carry = useRef<{ time: number; playing: boolean } | null>(null);
  const played = useRef({ seconds: 0, last: 0 });
  const viewId = useRef<string | null>(null);
  const counting = useRef(false);
  const everPlayed = useRef(false);

  // 1. Load (and reload once the gate has given a token).
  useEffect(() => {
    if (!where) return;
    let current = true;
    // The token goes in a header, not the address, which ends up in logs.
    fetch(`/api/public/shares/${where.slug}`, { headers: token ? { "x-share-token": token } : {} })
      .then(async (response) => {
        if (!current) return;
        if (!response.ok) return setFailure(loadFailure(response.status));
        const data = parseShare(await response.json().catch(() => null));
        if (!current) return;
        if (data) setShare(data);
        else setFailure(NOT_AVAILABLE);
      })
      .catch(() => current && setFailure(loadFailure(null)));
    return () => {
      current = false;
    };
  }, [where, token]);

  // 2. Title.
  useEffect(() => {
    if (!share) return;
    document.title = share.title;
    document.querySelector('meta[property="og:title"]')?.setAttribute("content", share.title);
  }, [share]);

  // 4. Starting language, chosen once.
  useEffect(() => {
    if (!share || language) return;
    setLanguage(
      startLanguage({
        asked: new URLSearchParams(window.location.search).get("lang"),
        preferred: navigator.languages ?? [navigator.language],
        startIn: share.startIn,
        available: share.languages.map((l) => l.code),
      }),
    );
  }, [share, language]);

  const film = share?.languages.find((l) => l.code === language) ?? share?.languages[0];
  const cues = film?.cues ?? [];

  // 5. Subtitles as a blob the <track> reads, made after render and revoked on change.
  useEffect(() => {
    if (!film?.cues.length) {
      setTrackUrl(null);
      return;
    }
    const url = URL.createObjectURL(new Blob([toWebVtt(film.cues)], { type: "text/vtt" }));
    setTrackUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [film]);

  const applyTrackMode = useCallback(() => {
    const track = video.current?.textTracks[0];
    if (track) track.mode = captions ? "showing" : "hidden";
  }, [captions]);
  useEffect(applyTrackMode, [applyTrackMode, trackUrl]);

  // 8. A new element for the new language: ask it to load (iOS will not preload on its own).
  useEffect(() => {
    const keep = carry.current;
    if (!keep || !video.current) return;
    video.current.load();
    if (keep.playing) void video.current.play().catch(() => undefined);
  }, [language]);

  // 10. Progress: the same message on a timer and when the page goes away.
  const sendProgress = useCallback(
    (keepalive: boolean) => {
      const id = viewId.current;
      if (!where || !id || !video.current) return;
      void fetch(`/api/public/shares/${where.slug}/views/${id}`, {
        method: "PATCH",
        keepalive,
        headers: json,
        body: JSON.stringify({ watchedSeconds: video.current.currentTime, language }),
      }).catch(() => undefined);
    },
    [where, language],
  );
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => sendProgress(false), 10_000);
    return () => window.clearInterval(timer);
  }, [playing, sendProgress]);
  useEffect(() => {
    const hide = () => document.visibilityState === "hidden" && sendProgress(true);
    const leave = () => sendProgress(true);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
    };
  }, [sendProgress]);

  if (!where || failure) return <Failed message={failure ?? NOT_AVAILABLE} />;
  if (!share || !film || !language) return <div className="pl-center" />;

  const english = share.languages[0];
  const locked = share.emailGate && !english?.video;

  const toggle = () => {
    const el = video.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  };
  const seekTo = (seconds: number) => {
    if (video.current) video.current.currentTime = Math.max(0, Math.min(seconds, video.current.duration || seconds));
  };
  const toggleMute = () => {
    if (video.current) video.current.muted = !video.current.muted;
  };
  // iOS has no fullscreen for an element, only for the video itself.
  const fullscreen = () => {
    if (box.current?.requestFullscreen) void box.current.requestFullscreen().catch(() => undefined);
    else
      (video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
  };

  const chooseLanguage = (code: string) => {
    if (code === language) return;
    const el = video.current;
    if (el) carry.current = { time: el.currentTime, playing: !el.paused };
    setPlaying(false);
    setLanguage(code);
  };

  // 8. After a language swap, return to the same moment.
  const loaded = () => {
    const el = video.current;
    if (!el) return;
    setDuration(el.duration || share.durationSeconds);
    applyTrackMode();
    const keep = carry.current;
    if (!keep) return;
    carry.current = null;
    el.currentTime = resumeAt(keep.time, el.duration);
    if (keep.playing) void el.play().catch(() => undefined);
  };

  // 9. First play, muted: captions are the only way to follow along.
  const started = () => {
    setPlaying(true);
    if (everPlayed.current) return;
    everPlayed.current = true;
    const on = captionsOnStart({
      muted: video.current?.muted ?? false,
      subtitlesWhenMuted: share.subtitlesWhenMuted,
      hasCues: cues.length > 0,
      ccOn: captions,
    });
    if (on !== captions) setCaptions(on);
  };

  // 10. Seconds actually watched, not the position reached.
  const tick = () => {
    const el = video.current;
    if (!el) return;
    setTime(el.currentTime);
    const delta = el.currentTime - played.current.last;
    played.current.last = el.currentTime;
    if (delta > 0 && delta < 1.5) played.current.seconds += delta;
    if (shouldCountView(played.current.seconds, counting.current)) {
      counting.current = true;
      fetch(`/api/public/shares/${where.slug}/views`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({
          viewerId: viewerId(storage),
          surface: where.surface,
          language,
          leadToken: token ?? undefined,
        }),
      })
        .then(async (response) => {
          if (response.ok) viewId.current = ((await response.json()) as { id: string }).id;
        })
        .catch(() => undefined);
    }
  };

  // 7. Keyboard, unless a control already owns the key.
  const keys = (event: React.KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement) return;
    const onButton = target instanceof HTMLButtonElement;
    const el = video.current;
    if (event.key === " " && !onButton) toggle();
    else if (event.key === "ArrowLeft" && el) seekTo(el.currentTime - 5);
    else if (event.key === "ArrowRight" && el) seekTo(el.currentTime + 5);
    else if (event.key === "f") fullscreen();
    else if (event.key === "m") toggleMute();
    else if (event.key === "c" && cues.length) setCaptions((on) => !on);
    else return;
    event.preventDefault();
  };

  const embed = where.surface === "embed";
  return (
    <div className={embed ? "pl-page pl-embed" : "pl-page"}>
      {!embed && <h1>{share.title}</h1>}
      <div className="pl-box" ref={box} tabIndex={0} onKeyDown={keys} aria-label={share.title}>
        {embed && (
          <a
            className={playing ? "pl-corner" : "pl-corner pl-show"}
            href="https://veyso.io"
            target="_blank"
            rel="noopener"
          >
            Veyso
          </a>
        )}
        <div
          className={locked ? "pl-stage pl-locked" : "pl-stage"}
          lang={film.code}
          dir={film.direction}
          style={locked && share.poster ? { backgroundImage: `url(${share.poster})` } : undefined}
        >
          {film.video && (
            <video
              ref={video}
              key={film.code}
              playsInline
              muted={muted}
              autoPlay={autoplay && !everPlayed.current}
              onVolumeChange={(e) => setMuted(e.currentTarget.muted)}
              preload="metadata"
              poster={share.poster ?? undefined}
              src={film.video}
              onClick={toggle}
              onLoadedMetadata={loaded}
              onTimeUpdate={tick}
              onPlay={started}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
            >
              {trackUrl && <track kind="subtitles" srcLang={film.code} label={film.nativeName} src={trackUrl} />}
            </video>
          )}
          {locked && (
            <Gate
              slug={where.slug}
              title={share.title}
              language={language}
              onToken={(t) => {
                saveGateToken(storage, where.slug, t);
                setToken(t);
              }}
            />
          )}
        </div>
        {!locked && (
          <Controls
            playing={playing}
            time={time}
            duration={duration || share.durationSeconds}
            languages={share.languages}
            language={language}
            captionsAvailable={cues.length > 0}
            captionsOn={captions}
            onToggle={toggle}
            onSeek={seekTo}
            onLanguage={chooseLanguage}
            onCaptions={() => setCaptions((on) => !on)}
            muted={muted}
            onMute={toggleMute}
            onFullscreen={fullscreen}
          />
        )}
      </div>
      {!embed && (
        <p className="pl-made">
          Made with{" "}
          <a href="https://veyso.io" target="_blank" rel="noopener">
            Veyso
          </a>
        </p>
      )}
    </div>
  );
}
