import { language } from '@jrydesk/i18n';

/** Dates and times as people write them in the language of the interface. */
export const dateText = (at: number, o: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string => new Intl.DateTimeFormat(language(), o).format(at);
