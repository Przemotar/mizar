// B492 (frame-by-frame run against Claude Code 2.1.319): a Monitor's events. Claude Code draws one
// line per event, `● Monitor event: tick 6 · <description>`; the launcher drew the first one as a
// "Subagent reported" card and folded every later one into it, payload gone. A run of events from
// one monitor that came back to back is ONE row here that names them all ("tick 6-8"), and every
// event's own text is listed under it - nothing is lost. A monitor's end is the same row, "ended".

import { Activity } from "lucide-react";
import { monitorNoticeOf, monitorPayloadsLine, type TaskNotification } from "@/lib/task-notification";

export function MonitorEventsRow({ notifications }: { notifications: TaskNotification[] }) {
  const notices = notifications.map((n) => monitorNoticeOf(n)).filter((n) => n !== null);
  if (notices.length === 0) return null;
  const description = notices.find((n) => n.description)?.description ?? "monitor";
  const events = notices.filter((n) => n.isEvent);
  const end = notices.find((n) => !n.isEvent) ?? null;
  const payloads = notices.map((n) => n.payload).filter((p): p is string => Boolean(p));
  const line = events.length
    ? monitorPayloadsLine(events.map((n) => n.payload ?? "").filter(Boolean))
    : monitorPayloadsLine(end?.payload ? [end.payload] : []);
  const head = end ? "Monitor" : events.length === 1 ? "Monitor event" : `${events.length} monitor events`;
  return (
    <div className="lc-nc-items">
      <div
        className="lc-nc-item lc-nc-compact"
        data-testid="monitor-events-row"
        data-events={events.length}
        title={[`Monitor: ${description}`, ...payloads.map((p) => p.split("\n")[0]!)].join("\n")}
      >
        <div className="lc-nc-act" style={{ cursor: "default" }}>
          <Activity size={14} className="lc-nc-ic" aria-hidden />
          <span className="lc-nc-t">
            {head}
            {line && <> <b data-testid="monitor-events-payload">{line}</b></>}
            <span className="lc-nc-r">
              {end ? `${description} · ${end.ending}` : description}
            </span>
          </span>
        </div>
        {payloads.length > 1 && (
          <div className="lc-nc-body lc-monitor-events" data-testid="monitor-events-list">
            {payloads.map((p, i) => (
              <div key={i} className="lc-nc-dline">
                {p.split("\n")[0]}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
