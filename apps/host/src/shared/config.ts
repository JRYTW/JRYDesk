import raw from '../../../../jrydesk.config.json' with { type: 'json' };

/** Fixed when the app is built; see jrydesk.config.json in the repository. */
export const config: { serverUrl: string; formerUrl: string; updateKey: string; updatesFolder: string } = raw;

/** The server of this build under its present name, wherever the former one is in a text. */
export const renamed = (text: string, { serverUrl, formerUrl }: Pick<typeof config, 'serverUrl' | 'formerUrl'> = config): string =>
  serverUrl && formerUrl ? text.replace(new RegExp(`${formerUrl.replace(/[^A-Za-z0-9]/g, '\\$&')}(?![\\w.:-])`, 'g'), serverUrl) : text;

declare const __JOIN_TICKET__: string;
/** Lets a new computer join the server in `config` by itself; for a few computers and some weeks. Empty in updates. */
export const joinTicket = typeof __JOIN_TICKET__ === 'string' ? __JOIN_TICKET__ : '';
