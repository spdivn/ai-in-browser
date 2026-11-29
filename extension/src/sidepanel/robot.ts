/** The logo robot's mood ("asking": it waits for the user), read by the CSS as `body[data-bot]`. */
export type BotState = "idle" | "thinking" | "writing" | "asking" | "happy" | "sad";

let timer: ReturnType<typeof setTimeout> | undefined;

/** Sets the robot's state; with `ms` it goes back to idle after that time (a short reaction). */
export function setBot(state: BotState, ms?: number): void {
  clearTimeout(timer);
  timer = undefined;
  document.body.dataset.bot = state;
  if (ms) timer = setTimeout(() => setBot("idle"), ms);
}

/** What the robot logo is currently showing. */
export function botState(): BotState {
  return (document.body.dataset.bot as BotState | undefined) ?? "idle";
}
