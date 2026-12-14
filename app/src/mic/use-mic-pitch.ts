/**
 * The microphone for a screen: opens the source the composition root picks
 * (`services.tsx`) while the screen is open, closes it when the screen goes or
 * the app leaves the foreground, and hands every reading to `onReading`. Its
 * times run on across a pause or a trip to the background: the readings after
 * one carry on a quarter second after the last, so a trail shows the break.
 *
 * Readings come a hundred times a second; the screen is redrawn at most once
 * an animation frame, through `frame`, which changes only when a reading came.
 * Keep what the readings build in a ref or a plain object (the meter keeps a
 * `MeterSession`) and read it when `frame` changes.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useServices } from "../services";
import { continuingClock, MicError, type MicFailure, type MicReading, type PitchSource } from "./pitch-source";

export type MicStatus = "starting" | "listening" | "paused" | "failed";

export interface MicPitch {
  status: MicStatus;
  /** Why it failed, when `status` is "failed". */
  failure: MicFailure | null;
  /** Changes once per animation frame in which a reading came. */
  frame: number;
  sampleRate: number;
  latencyMs: number;
  pause(): void;
  /** Opens the microphone again after a pause or a failure. */
  resume(): void;
}

export function useMicPitch(onReading: (reading: MicReading) => void): MicPitch {
  const { createMic } = useServices();
  const source = useRef<PitchSource | null>(null);
  const listener = useRef(onReading);
  listener.current = onReading;
  const [status, setStatus] = useState<MicStatus>("starting");
  const [failure, setFailure] = useState<MicFailure | null>(null);
  const [frame, setFrame] = useState(0);
  const wanted = useRef(true);
  const dirty = useRef(false);
  const clock = useRef(continuingClock());
  /** Bumped by every open and stop, so an open overtaken by either never sets the status. */
  const attempt = useRef(0);

  const mic = (source.current ??= createMic());

  const open = useCallback(() => {
    const mic = source.current!;
    const mine = ++attempt.current;
    setStatus("starting");
    clock.current.restart();
    mic
      .start((reading) => {
        dirty.current = true;
        listener.current(clock.current.map(reading));
      })
      .then(
        () => {
          if (mine !== attempt.current) return;
          setFailure(null);
          setStatus("listening");
        },
        (caught: unknown) => {
          if (mine !== attempt.current) return;
          setFailure(caught instanceof MicError ? caught.failure : "failed");
          setStatus("failed");
        },
      );
  }, []);

  /** Closes the microphone, and any open still on its way. */
  const halt = useCallback(() => {
    attempt.current += 1;
    source.current?.stop();
  }, []);

  useEffect(() => {
    wanted.current = true;
    open();
    let raf = 0;
    const tick = () => {
      if (dirty.current) {
        dirty.current = false;
        setFrame((n) => n + 1);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    // Another app may want the microphone; give it back while in the background.
    let away = false;
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background" && !away) {
        away = true;
        halt();
      } else if (state === "active" && away) {
        away = false;
        if (wanted.current) open();
      }
    });
    return () => {
      wanted.current = false;
      cancelAnimationFrame(raf);
      app.remove();
      halt();
    };
  }, [open, halt]);

  const pause = useCallback(() => {
    wanted.current = false;
    halt();
    setStatus("paused");
  }, [halt]);

  const resume = useCallback(() => {
    wanted.current = true;
    open();
  }, [open]);

  return { status, failure, frame, sampleRate: mic.sampleRate, latencyMs: mic.latencyMs, pause, resume };
}
