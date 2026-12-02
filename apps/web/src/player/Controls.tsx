import React from "react";
import type { ShareLanguage } from "./types.js";

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** The player's own bar: play, seek, time, language, captions, fullscreen. */
export function Controls(props: {
  playing: boolean;
  time: number;
  duration: number;
  languages: ShareLanguage[];
  language: string;
  captionsAvailable: boolean;
  captionsOn: boolean;
  onToggle: () => void;
  onSeek: (seconds: number) => void;
  onLanguage: (code: string) => void;
  onCaptions: () => void;
  muted: boolean;
  onMute: () => void;
  onFullscreen: () => void;
}) {
  return (
    <div className="pl-bar">
      <button type="button" aria-label={props.playing ? "Pause" : "Play"} onClick={props.onToggle}>
        {props.playing ? "❚❚" : "▶"}
      </button>
      <input
        type="range"
        aria-label="Seek"
        min={0}
        max={props.duration || 0}
        step={0.1}
        value={Math.min(props.time, props.duration || 0)}
        onChange={(e) => props.onSeek(Number(e.target.value))}
      />
      <span className="pl-time">
        {clock(props.time)} / {clock(props.duration)}
      </span>
      {props.languages.length > 1 && (
        <div className="pl-switch" role="group" aria-label="Language">
          {props.languages.map((l) => (
            <button
              key={l.code}
              type="button"
              title={l.nativeName}
              aria-pressed={l.code === props.language}
              onClick={() => props.onLanguage(l.code)}
            >
              {l.code.toUpperCase()}
            </button>
          ))}
        </div>
      )}
      {props.captionsAvailable && (
        <button type="button" aria-label="Captions" aria-pressed={props.captionsOn} onClick={props.onCaptions}>
          CC
        </button>
      )}
      <button
        type="button"
        aria-label={props.muted ? "Unmute" : "Mute"}
        aria-pressed={props.muted}
        onClick={props.onMute}
      >
        {props.muted ? "🔇" : "🔊"}
      </button>
      <button type="button" aria-label="Fullscreen" onClick={props.onFullscreen}>
        ⛶
      </button>
    </div>
  );
}
