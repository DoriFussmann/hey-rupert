import { followUpState, logLines, nextStepText, openFollowUp, type FollowUpView, type PersonRef, type PipelineItem, type PipelineStage } from "@/lib/pipeline/core";

// What the follow-up form shows for one person, built on the server so the
// browser formats no dates.

const formats = new Map<string, Intl.DateTimeFormat>();
/** Kept per time zone: building a formatter per row is slow. */
function whenFormat(timeZone: string) {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });
    formats.set(timeZone, format);
  }
  return format;
}

export function followUpView(input: { person: PersonRef; who: string; stage: PipelineStage; items: PipelineItem[]; today: string; timeZone: string }): FollowUpView {
  const open = openFollowUp(input.items);
  const format = whenFormat(input.timeZone);
  return {
    person: input.person,
    who: input.who,
    today: input.today,
    state: followUpState(input.stage, open, input.today),
    dueOn: open?.dueOn ?? null,
    nextStep: nextStepText(open),
    log: logLines(input.items, input.today).map((line) => ({
      id: line.id,
      kind: line.kind,
      text: line.text,
      when: `${format.format(new Date(line.at))}${line.by && line.by !== "app" && line.by !== "migration" ? ` · ${line.by}` : ""}`,
    })),
  };
}
