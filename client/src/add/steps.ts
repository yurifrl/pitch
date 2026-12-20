/**
 * The four steps the add-song screen lists, in plain Portuguese, worked out
 * from where the job is. Pure: the phase and the times each step was first
 * seen in, nothing else.
 */

import { stepAtProgress, type JobStatus, type JobView } from "@shared/contract";
import type { AddPhase } from "./add-song";

export type StepState = "done" | "active" | "waiting" | "failed";

export interface StepView {
  readonly status: WorkingStatus;
  readonly title: string;
  readonly detail: string;
  readonly state: StepState;
}

export type WorkingStatus = "fetching" | "timing" | "pitch" | "building";

const STEPS: readonly { status: WorkingStatus; title: string; working: string; short: string }[] = [
  { status: "fetching", title: "Pegar a música", working: "Baixando no servidor", short: "pegando a música" },
  { status: "timing", title: "Alinhar a letra com o canto", working: "Ouvindo o canto, pelo servidor", short: "alinhando a letra" },
  { status: "pitch", title: "Encontrar as notas", working: "Ouvindo a melodia no servidor", short: "encontrando as notas" },
  { status: "building", title: "Montar a música", working: "Juntando letra e notas", short: "montando" },
];

/** When each status was first seen, in milliseconds. */
export type SeenAt = Partial<Record<JobStatus | "saving", number>>;

/** Index of the step a job is on: -1 while queued, `STEPS.length` once done. */
function stepIndex(job: JobView): number {
  if (job.status === "queued") return -1;
  if (job.status === "done") return STEPS.length;
  if (job.status === "failed") {
    // `progress` keeps the furthest step reached; a failure before the first step stops on it.
    const reached = stepAtProgress(job.progress);
    if (reached === "done") return STEPS.length - 1;
    return Math.max(0, STEPS.findIndex((step) => step.status === reached));
  }
  return STEPS.findIndex((step) => step.status === job.status);
}

function took(seen: SeenAt, from: JobStatus | "saving", to: JobStatus | "saving"): string {
  const start = seen[from];
  const stop = seen[to];
  if (start === undefined || stop === undefined || stop < start) return "Pronto";
  const seconds = Math.max(1, Math.round((stop - start) / 1000));
  return seconds < 60 ? `Pronto em ${seconds} s` : `Pronto em ${Math.round(seconds / 60)} min`;
}

export function stepsOf(phase: AddPhase, seen: SeenAt = {}): StepView[] {
  const job = "job" in phase ? phase.job : null;
  let at: number;
  let failedAt = -1;
  switch (phase.kind) {
    case "sending":
    case "cancelled":
      at = -1;
      break;
    case "processing":
      at = stepIndex(phase.job);
      break;
    case "saving":
      at = STEPS.length - 1;
      break;
    case "done":
      at = STEPS.length;
      break;
    case "paused":
      at = phase.job === null ? -1 : phase.job.status === "done" ? STEPS.length - 1 : stepIndex(phase.job);
      break;
    case "failed":
      at = phase.job === null ? -1 : phase.job.status === "done" ? STEPS.length - 1 : stepIndex(phase.job);
      failedAt = phase.job === null ? -1 : at;
      break;
  }

  return STEPS.map((step, index): StepView => {
    const next: JobStatus | "saving" = index === STEPS.length - 1 ? "saving" : (STEPS[index + 1]?.status ?? "done");
    if (index === failedAt) return { status: step.status, title: step.title, detail: "Parou aqui", state: "failed" };
    if (index < at) return { status: step.status, title: step.title, detail: took(seen, step.status, next), state: "done" };
    if (index === at) {
      const detail = phase.kind === "paused" ? "Pausado: continua sozinho" : phase.kind === "saving" ? "Guardando no aparelho" : step.working;
      return { status: step.status, title: step.title, detail, state: phase.kind === "paused" ? "waiting" : "active" };
    }
    if (index === 0 && phase.kind === "paused") {
      return { status: step.status, title: step.title, detail: "Pausado: continua sozinho", state: "waiting" };
    }
    if (index === 0 && phase.kind === "processing" && job?.status === "queued") {
      return { status: step.status, title: step.title, detail: "Na fila do servidor", state: "active" };
    }
    if (index === 0 && phase.kind === "sending") {
      return { status: step.status, title: step.title, detail: "Enviando o pedido", state: "active" };
    }
    return { status: step.status, title: step.title, detail: "Aguardando", state: "waiting" };
  });
}

/** One short line for the song list: "processando · alinhando a letra…". */
export function statusLine(phase: AddPhase | null): string {
  if (phase === null) return "processando";
  switch (phase.kind) {
    case "sending":
      return "enviando…";
    case "saving":
      return "processando · guardando no aparelho…";
    case "processing": {
      if (phase.job.status === "queued") return "processando · na fila…";
      const step = STEPS.find((candidate) => candidate.status === phase.job.status);
      return `processando · ${step?.short ?? "trabalhando"}…`;
    }
    case "paused":
      return phase.failure === "settings_unreadable"
        ? "pausada · confira os Ajustes"
        : phase.failure === "storage"
          ? "pausada · falta espaço no aparelho"
          : "pausada · continua quando a conexão voltar";
    case "done":
      return phase.pianoComing === true ? "pronta · piano a caminho…" : "pronta";
    case "failed":
      return "não deu certo";
    case "cancelled":
      return "cancelada";
  }
}

/** 0..1 for the list's progress bar: the server's own, then the save as the last stretch. */
export function progressOf(phase: AddPhase | null): number {
  if (phase === null || phase.kind === "sending" || phase.kind === "cancelled") return 0;
  if (phase.kind === "done") return 1;
  if (phase.kind === "saving") return 0.9;
  if (phase.job === null) return 0;
  if (phase.job.status === "done") return 0.9;
  return Math.min(0.85, phase.job.progress * 0.9);
}
