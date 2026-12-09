import { Check } from "lucide-react";

/** Reusable 3-step progress indicator (Upload > Review > Continue). `current` is 1-based; earlier steps show a check. */
export function ProgressSteps({ steps, current, label = "Progress" }: { steps: readonly string[]; current: number; label?: string }) {
  return (
    <ol aria-label={label} className="ps-steps">
      {steps.map((name, i) => {
        const n = i + 1;
        const state = n < current ? "done" : n === current ? "active" : "todo";
        return (
          <li aria-current={state === "active" ? "step" : undefined} className={`ps-step ${state}`} key={name}>
            <span className="ps-dot">{state === "done" ? <Check size={16} strokeWidth={3} /> : n}</span>
            <span className="ps-name">{name}</span>
          </li>
        );
      })}
    </ol>
  );
}
