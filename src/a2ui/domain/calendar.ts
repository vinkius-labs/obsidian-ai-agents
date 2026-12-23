/**
 * THE CALENDAR RENDERER: a DOM port of the calendar primitive — the events of
 * one month, grouped by date, each with its tone.
 */

import type { CalendarBlock } from '../canonical/calendar';

export function drawCalendar(host: HTMLElement, block: CalendarBlock): void {
  const section = host.createDiv('a2ui-calendar');
  section.createDiv({ text: block.month, cls: 'a2ui-calendar-month' });
  const groups = new Map<string, CalendarBlock['events']>();
  for (const event of block.events) {
    const list = groups.get(event.date) ?? [];
    list.push(event);
    groups.set(event.date, list);
  }
  const list = section.createEl('ul', { cls: 'a2ui-calendar-days' });
  for (const [date, events] of groups) {
    const item = list.createEl('li', { cls: 'a2ui-calendar-day' });
    item.createSpan({ text: date, cls: 'a2ui-calendar-date' });
    const dayList = item.createEl('ul', { cls: 'a2ui-calendar-events' });
    for (const event of events) {
      const eventItem = dayList.createEl('li', { cls: `a2ui-calendar-event${event.tone !== undefined ? ` is-${event.tone}` : ''}` });
      const label = eventItem.createSpan({ text: event.label, cls: 'a2ui-calendar-event-label' });
      if (event.time !== undefined) label.createSpan({ text: ` ${event.time}`, cls: 'a2ui-calendar-event-time' });
      if (event.detail !== undefined) eventItem.createDiv({ text: event.detail, cls: 'a2ui-calendar-event-detail' });
    }
  }
}