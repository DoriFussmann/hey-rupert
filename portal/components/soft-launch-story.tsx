"use client";

import { useEffect, useRef, useState } from "react";
import type { SoftLaunchStory } from "@/lib/outreach/soft-launch-story";

// The client's Soft Launch Summary: one screen per idea, each animating in as it scrolls into view.
// No chart library: CSS transitions, one IntersectionObserver per section, requestAnimationFrame
// counters. Motion is skipped for readers who ask for reduced motion.

const DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dayText = (d: string) => DAY.format(new Date(`${d}T12:00:00Z`));
const shortText = (d: string) => SHORT.format(new Date(`${d}T12:00:00Z`));

function reducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** True once the element has scrolled into view (and stays true). */
function useSeen<T extends Element>(threshold = 0.35) {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion() || typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, seen] as const;
}

function CountUp({ to, run, duration = 1400, suffix = "" }: { to: number; run: boolean; duration?: number; suffix?: string }) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (!run) return;
    if (reducedMotion()) {
      setValue(to);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setValue(Math.round(to * eased));
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, run, duration]);
  return (
    <span className="tabular-nums">
      {value.toLocaleString("en-US")}
      {suffix}
    </span>
  );
}

function Section({ eyebrow, title, children, tone = "plain" }: { eyebrow: string; title: string; children: (seen: boolean) => React.ReactNode; tone?: "plain" | "tint" }) {
  const [ref, seen] = useSeen<HTMLElement>();
  return (
    <section
      ref={ref}
      className={`rounded-card border border-border px-lg py-xl md:px-xl ${tone === "tint" ? "bg-primary-tint/50" : "bg-surface"} transition-all duration-700 ease-out ${
        seen ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0"
      }`}
    >
      <p className="text-label uppercase text-primary">{eyebrow}</p>
      <h2 className="mt-xs text-h2 font-light text-heading">{title}</h2>
      <div className="mt-lg">{children(seen)}</div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function Hero({ s }: { s: SoftLaunchStory }) {
  const [ref, seen] = useSeen<HTMLDivElement>(0.1);
  return (
    <div ref={ref} className="relative overflow-hidden rounded-card bg-heading px-lg py-xl text-white md:px-xl md:py-[56px]">
      <div
        aria-hidden
        className={`pointer-events-none absolute -right-24 -top-24 h-[340px] w-[340px] rounded-full bg-primary/40 blur-3xl transition-all duration-[1600ms] ${seen ? "scale-100 opacity-100" : "scale-50 opacity-0"}`}
      />
      <p className="relative text-label uppercase text-white/60">Soft Launch · {s.company}</p>
      <h1 className={`relative mt-sm max-w-[18ch] text-h1 font-light leading-tight transition-all delay-150 duration-700 md:text-display ${seen ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"}`}>
        {s.days} Sending Days. Everything Checked.
      </h1>
      <p className={`relative mt-md max-w-prose text-body-lg text-white/75 transition-opacity delay-300 duration-700 ${seen ? "opacity-100" : "opacity-0"}`}>
        We sent from your inbox at up to {s.softPace} emails a day to prove delivery, your inbox and your copy before
        sending more. Here is what happened.
      </p>
      <dl className="relative mt-xl grid grid-cols-2 gap-lg md:grid-cols-4">
        {[
          { label: "Emails sent", value: s.funnel.sent },
          { label: "Investors reached", value: s.firsts },
          { label: "Funds reached", value: s.fundsReached },
          { label: "Replies", value: s.funnel.replies },
        ].map((x, i) => (
          <div key={x.label} className={`transition-all duration-700 ${seen ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"}`} style={{ transitionDelay: `${400 + i * 120}ms` }}>
            <dt className="text-label uppercase text-white/55">{x.label}</dt>
            <dd className="mt-xs text-h1 font-light">
              <CountUp to={x.value} run={seen} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Funnel({ s }: { s: SoftLaunchStory }) {
  const f = s.funnel;
  const steps = [
    { label: "Sent", value: f.sent, note: "" },
    { label: "Delivered", value: f.delivered, note: s.rates.delivered },
    { label: "Opened", value: f.opened, note: `${s.rates.opened} of delivered` },
    { label: "Replied", value: f.replies, note: `${s.rates.replied} of delivered` },
    { label: "Interested", value: f.interested, note: `${s.rates.interested} of delivered` },
  ];
  const max = Math.max(1, f.sent);
  return (
    <Section eyebrow="The funnel" title="From Your Outbox to Their Inbox">
      {(seen) => (
        <div className="space-y-md">
          {steps.map((step, i) => {
            const width = Math.max(step.value ? 3 : 0, (step.value / max) * 100);
            return (
              <div key={step.label} className="grid grid-cols-[96px_1fr_auto] items-center gap-md md:grid-cols-[120px_1fr_150px]">
                <span className="text-body-sm text-secondary">{step.label}</span>
                <div className="h-[34px] overflow-hidden rounded-full bg-background">
                  <div
                    className="flex h-full items-center rounded-full bg-primary pl-md text-body-sm font-medium text-white transition-[width] ease-out"
                    style={{ width: seen ? `${width}%` : "0%", transitionDuration: "1100ms", transitionDelay: `${i * 180}ms`, opacity: 1 - i * 0.1 }}
                  >
                    {width > 12 ? <CountUp to={step.value} run={seen} /> : null}
                  </div>
                </div>
                <span className="text-right text-body-sm text-muted">
                  {width <= 12 ? <span className="mr-sm font-medium text-heading">{step.value}</span> : null}
                  {step.note}
                </span>
              </div>
            );
          })}
          <div className="grid gap-md pt-sm md:grid-cols-2">
            {s.inboxProof > 0 ? (
              <div className={`rounded-lg border border-border bg-background p-md transition-opacity duration-700 ${seen ? "opacity-100" : "opacity-0"}`} style={{ transitionDelay: "1200ms" }}>
                <p className="text-label uppercase text-primary">Landing in the inbox</p>
                <p className="mt-xs text-body-sm text-secondary">
                  {s.inboxProof === 1 ? "An investor replied" : `${s.inboxProof} investors replied`}: your emails are reaching the inbox they read, not spam.
                </p>
              </div>
            ) : null}
            {s.openedAgain > 0 ? (
              <div className={`rounded-lg border border-border bg-background p-md transition-opacity duration-700 ${seen ? "opacity-100" : "opacity-0"}`} style={{ transitionDelay: "1350ms" }}>
                <p className="text-label uppercase text-primary">Opened again</p>
                <p className="mt-xs text-body-sm text-secondary">
                  {s.openedAgain === 1 ? "1 investor came" : `${s.openedAgain} investors came`} back and opened your email again later: a good sign of real interest.
                </p>
              </div>
            ) : null}
          </div>
          <p className="pt-sm text-body-sm text-muted">Opens are an estimate: some email apps block them, others open every email automatically. A second open an hour or more later is a person.</p>
        </div>
      )}
    </Section>
  );
}

function Daily({ s }: { s: SoftLaunchStory }) {
  const top = Math.max(s.softPace, ...s.daily.map((d) => d.sent));
  return (
    <Section eyebrow="The pace" title={`${s.fullDays} of ${s.days} days reached ${s.softPace}`}>
      {(seen) => (
        <div>
          <div className="relative flex h-[200px] items-end gap-[6px] border-b border-border md:gap-sm">
            <div
              className="pointer-events-none absolute inset-x-0 border-t border-dashed border-primary/60 transition-opacity delay-1000 duration-500"
              style={{ bottom: `${(s.softPace / top) * 100}%`, opacity: seen ? 1 : 0 }}
            >
              <span className="absolute -top-[22px] right-0 text-[12px] text-primary">{s.softPace} a day</span>
            </div>
            {s.daily.map((d, i) => (
              <div key={d.day} className="group relative flex flex-1 flex-col items-center justify-end" style={{ height: "100%" }}>
                <span className={`mb-xs text-[12px] text-secondary transition-opacity duration-300 ${seen ? "opacity-100" : "opacity-0"}`} style={{ transitionDelay: `${600 + i * 70}ms` }}>
                  {d.sent}
                </span>
                <div
                  className={`w-full rounded-t-[6px] transition-[height] ease-out ${d.sent >= s.softPace ? "bg-primary" : "bg-primary/45"}`}
                  style={{ height: seen ? `${(d.sent / top) * 100}%` : "0%", transitionDuration: "900ms", transitionDelay: `${i * 70}ms` }}
                />
              </div>
            ))}
          </div>
          <div className="mt-xs flex gap-[6px] md:gap-sm">
            {s.daily.map((d, i) => (
              <span key={d.day} className="flex-1 text-center text-[11px] text-muted">
                <span className="hidden md:inline">{shortText(d.day)}</span>
                <span className="md:hidden">{i + 1}</span>
              </span>
            ))}
          </div>
          <p className="mt-md text-body-sm text-secondary">
            {s.firsts} first emails and {s.followups} follow-ups, sent across {s.days} weekdays, so your inbox built a steady,
            trusted sending history.
          </p>
        </div>
      )}
    </Section>
  );
}

function Protection({ s }: { s: SoftLaunchStory }) {
  const p = s.protection;
  return (
    <Section eyebrow="Protecting your inbox" title="Bad Addresses Caught Before They Cost You" tone="tint">
      {(seen) => (
        <div className="grid gap-lg md:grid-cols-3">
          {[
            { value: p.caught, label: "addresses caught before sending", text: "Each was checked on the web and with a mailbox check, then replaced by another partner at the same fund." },
            { value: p.bounced, label: p.bounced === 1 ? "bounce" : "bounces", text: `${s.funnel.delivered} of ${s.funnel.sent} emails delivered (${s.rates.delivered}). Every bounce frees its place for someone else that day.` },
            { value: p.swapped + p.corrected, label: "bounces re-routed", text: "Swapped to another partner at the same fund, so the fund still heard from you." },
          ].map((x, i) => (
            <div key={x.label} className={`transition-all duration-700 ${seen ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"}`} style={{ transitionDelay: `${i * 160}ms` }}>
              <p className="text-display font-light text-primary">
                <CountUp to={x.value} run={seen} />
              </p>
              <p className="text-h4 text-heading">{x.label}</p>
              <p className="mt-xs text-body-sm text-secondary">{x.text}</p>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function Replies({ s }: { s: SoftLaunchStory }) {
  const m = s.replyMix;
  const parts = [
    { key: "Interested", value: m.interested, cls: "bg-primary" },
    { key: "Questions", value: m.questions, cls: "bg-primary/70" },
    { key: "Other", value: m.other, cls: "bg-secondary/40" },
    { key: "Not now", value: m.notNow, cls: "bg-warning/60" },
    { key: "Passed", value: m.passes, cls: "bg-border" },
  ].filter((p) => p.value > 0);
  const total = Math.max(1, s.funnel.replies);
  return (
    <Section eyebrow="Replies" title={`${s.funnel.replies} ${s.funnel.replies === 1 ? "investor wrote back" : "investors wrote back"}`}>
      {(seen) => (
        <div>
          <div className="flex h-[18px] overflow-hidden rounded-full bg-background">
            {parts.map((p, i) => (
              <div
                key={p.key}
                className={`${p.cls} h-full transition-[width] ease-out`}
                style={{ width: seen ? `${(p.value / total) * 100}%` : "0%", transitionDuration: "900ms", transitionDelay: `${i * 150}ms` }}
              />
            ))}
          </div>
          <ul className="mt-md flex flex-wrap gap-x-lg gap-y-xs">
            {parts.map((p) => (
              <li key={p.key} className="flex items-center gap-xs text-body-sm text-secondary">
                <span className={`inline-block h-[10px] w-[10px] rounded-full ${p.cls}`} />
                {p.key} <span className="font-medium text-heading">{p.value}</span>
              </li>
            ))}
          </ul>
          {s.interestedFunds.length ? (
            <div className="mt-lg">
              <p className="text-label uppercase text-muted">Showed interest</p>
              <ul className="mt-sm flex flex-wrap gap-sm">
                {s.interestedFunds.map((fund, i) => (
                  <li
                    key={fund}
                    className={`rounded-full border border-primary/40 bg-primary-tint px-md py-[6px] text-body-sm text-heading transition-all duration-500 ${seen ? "scale-100 opacity-100" : "scale-90 opacity-0"}`}
                    style={{ transitionDelay: `${700 + i * 120}ms` }}
                  >
                    {fund}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="mt-lg max-w-prose text-body-sm text-secondary">
            Passes and &ldquo;not now&rdquo; are a normal part of outreach: each one closes the loop with a fund, and we stop
            emailing its other partners. Every reply is in your Investor Inbox.
          </p>
        </div>
      )}
    </Section>
  );
}

function Evidence({ s }: { s: SoftLaunchStory }) {
  if (!s.evidenceFunds.length) return null;
  const shown = s.evidenceFunds.slice(0, 12);
  return (
    <Section eyebrow="Notable funds reached" title="Investors Who Already Backed Your Market">
      {(seen) => (
        <div>
          <p className="max-w-prose text-body-sm text-secondary">
            These funds were first in line because they backed a competitor or a company like yours, so they need the least
            explaining.
          </p>
          <ul className="mt-lg grid gap-sm sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((f, i) => (
              <li
                key={f.fund}
                className={`rounded-card border border-border bg-background px-md py-sm transition-all duration-500 ${seen ? "translate-x-0 opacity-100" : "-translate-x-3 opacity-0"}`}
                style={{ transitionDelay: `${i * 70}ms` }}
              >
                <p className="text-body-sm font-medium text-heading">{f.fund}</p>
                <p className="text-[12px] text-muted">
                  {f.kind === "competitor" ? "Backed" : "Backed a similar company:"} {f.company}
                </p>
              </li>
            ))}
          </ul>
          {s.evidenceFunds.length > shown.length ? <p className="mt-sm text-body-sm text-muted">and {s.evidenceFunds.length - shown.length} more.</p> : null}
        </div>
      )}
    </Section>
  );
}

function Next({ s }: { s: SoftLaunchStory }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const [pace, setPace] = useState(s.softPace);
  useEffect(() => {
    if (!seen) return;
    if (reducedMotion()) {
      setPace(s.fullPace);
      return;
    }
    const t = setTimeout(() => setPace(s.fullPace), 700);
    return () => clearTimeout(t);
  }, [seen, s.fullPace]);
  const ratio = pace / s.fullPace;
  return (
    <div ref={ref} className="overflow-hidden rounded-card bg-heading px-lg py-xl text-white md:px-xl">
      <p className="text-label uppercase text-white/60">What happens next</p>
      <div className="mt-md grid items-center gap-xl md:grid-cols-[220px_1fr]">
        <div className="relative mx-auto h-[200px] w-[200px]">
          <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
            <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="10" />
            <circle
              cx="60"
              cy="60"
              r="52"
              fill="none"
              stroke="#8FB08F"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={2 * Math.PI * 52}
              strokeDashoffset={2 * Math.PI * 52 * (1 - (seen ? ratio : 0))}
              style={{ transition: "stroke-dashoffset 1200ms cubic-bezier(.2,.8,.2,1)" }}
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-display font-light tabular-nums transition-all duration-500">{pace}</span>
            <span className="text-body-sm text-white/60">emails a day</span>
          </div>
        </div>
        <div>
          <h2 className="text-h2 font-light">
            {s.liveFrom ? `From ${dayText(s.liveFrom)}, full pace: up to ${s.fullPace} a day.` : `Next: up to ${s.fullPace} a day, once Rupert confirms.`}
          </h2>
          <ul className="mt-lg space-y-md">
            <li className="flex gap-md">
              <span className="mt-[9px] h-[6px] w-[6px] shrink-0 rounded-full bg-[#8FB08F]" />
              <span className="text-body text-white/80">
                <span className="font-medium text-white">{s.remaining.toLocaleString("en-US")} investors</span> are still to
                receive a first email{s.doneBy ? `; at full pace the first emails should all be out by about ${dayText(s.doneBy)}` : ""}.
              </span>
            </li>
            <li className="flex gap-md">
              <span className="mt-[9px] h-[6px] w-[6px] shrink-0 rounded-full bg-[#8FB08F]" />
              <span className="text-body text-white/80">Each investor gets one follow-up in the same thread a week later. Follow-ups go first each day.</span>
            </li>
            <li className="flex gap-md">
              <span className="mt-[9px] h-[6px] w-[6px] shrink-0 rounded-full bg-[#8FB08F]" />
              <span className="text-body text-white/80">Every address is still checked the evening before it goes out, and a bounce is re-routed the same day.</span>
            </li>
            <li className="flex gap-md">
              <span className="mt-[9px] h-[6px] w-[6px] shrink-0 rounded-full bg-[#8FB08F]" />
              <span className="text-body text-white/80">
                Replies reach your Investor Inbox once Rupert has read them. Answer the interested ones within a day: speed is
                what turns a reply into a meeting.
              </span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}

export function SoftLaunchStoryView({ story }: { story: SoftLaunchStory }) {
  return (
    <div className="space-y-lg">
      <Hero s={story} />
      <Funnel s={story} />
      <Daily s={story} />
      <Protection s={story} />
      <Replies s={story} />
      <Evidence s={story} />
      <Next s={story} />
    </div>
  );
}
