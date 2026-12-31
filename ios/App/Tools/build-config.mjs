// Checks jrydesk.config.json and prints it as lines for $GITHUB_ENV, from where XcodeGen puts it into Info.plist.
// Run: node ios/App/Tools/build-config.mjs jrydesk.config.json
import { readFileSync } from 'node:fs';

const { serverUrl = '', formerUrl = '', updateKey = '', updatesFolder = '' } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const fail = (text) => {
  console.error(`jrydesk.config.json: ${text}`);
  process.exit(1);
};
if (typeof serverUrl !== 'string' || typeof updateKey !== 'string') fail('serverUrl and updateKey must be texts');
if (serverUrl) {
  let url;
  try { url = new URL(serverUrl); } catch { fail('serverUrl is no address'); }
  // The app refuses plain http to the internet, and only the origin counts.
  if (url.protocol !== 'https:' && !/^(localhost|(10|127)(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2})$/.test(url.hostname)) fail('serverUrl must use https');
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) fail('serverUrl must be an origin such as https://desk.example.com');
}
if (formerUrl && (!URL.canParse(formerUrl) || new URL(formerUrl).origin !== formerUrl)) fail('formerUrl must be an origin such as https://old.example.com');
if (updateKey && (!/^[A-Za-z0-9+/]{43}=$/.test(updateKey) || Buffer.from(updateKey, 'base64').length !== 32)) fail('updateKey must be 32 bytes in base64');
if (typeof updatesFolder !== 'string' || !/^[A-Za-z0-9_-]{0,64}$/.test(updatesFolder)) fail('updatesFolder may only have letters, digits, - and _');
console.log(`PD_SERVER_URL=${serverUrl ? new URL(serverUrl).origin : ''}\nPD_FORMER_URL=${formerUrl}\nPD_UPDATE_KEY=${updateKey}\nPD_UPDATES_FOLDER=${updatesFolder}`);
