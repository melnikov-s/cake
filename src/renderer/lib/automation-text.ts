import type {
  AutomationDefinition,
  AutomationSchedule,
} from "../../contracts/automations/automation-data";
import {
  describeCondition,
  describeWaitsFor,
  formatRepeatInterval,
} from "../../utils/trigger-text";
import { calendarControls } from "./automation-schedule";
import { shortDateTime } from "./short-date-time";
import { sentence } from "./waiting-message";

const weekday = (day: number) =>
  // January 4, 1970 was a Sunday.
  new Date(1970, 0, 4 + day).toLocaleDateString(undefined, { weekday: "long" });
const clock = (time: string) =>
  new Date(`1970-01-01T${time}`).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

function describeCalendar(schedule: Extract<AutomationSchedule, { _tag: "Calendar" }>) {
  const { repeat, time, weekday: day, day: date } = calendarControls(schedule);
  const at = `at ${clock(time)}`;
  switch (repeat) {
    case "daily":
      return `Every day ${at}`;
    case "weekdays":
      return `Every weekday ${at}`;
    case "weekly":
      return `Every ${weekday(day)} ${at}`;
    case "monthly":
      return `Every month on day ${date} ${at}`;
    case "custom":
      return schedule.expression;
  }
}

function describeSchedule(schedule: AutomationSchedule) {
  switch (schedule._tag) {
    case "Once":
      return `Once, ${shortDateTime(schedule.at)}`;
    case "Interval":
      return schedule.everySeconds === 86_400
        ? "Every day"
        : `Every ${formatRepeatInterval(schedule.everySeconds)}`;
    case "Calendar":
      return describeCalendar(schedule);
  }
}

/** When it runs, in a few words. What it waits for right now is in its summary. */
export function describeTrigger({ trigger }: Pick<AutomationDefinition, "trigger">) {
  switch (trigger._tag) {
    case "Schedule":
      return describeSchedule(trigger.schedule);
    case "Condition":
      return sentence(describeCondition(trigger.condition));
    case "Webhook":
      return sentence(describeWaitsFor({ _tag: "Webhook", ...trigger.filter }));
    case "Event":
      return sentence(describeWaitsFor({ _tag: "Event", event: trigger.filter.event }));
  }
}
