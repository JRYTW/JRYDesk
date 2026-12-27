import { t } from '@jrydesk/i18n';
import { DEFAULT_LOOK } from '@jrydesk/paper';
import { socketUrl } from '@jrydesk/protocol';
import { wearLook } from '../lib/look.ts';
import type { DeskBridge } from './bridge.ts';
import { mountDesk, mountNotice } from './mount.tsx';

const bridge = (window as { jrydeskDesk?: DeskBridge }).jrydeskDesk;

if (!bridge) {
  wearLook(DEFAULT_LOOK, { locales: navigator.languages, page: true });
  mountNotice(t('請從 JRYDesk 開啟'), t('這是 JRYDesk for Windows 的控制視窗，不能單獨在瀏覽器裡使用。'));
} else {
  const info = await bridge.info();
  mountDesk(bridge, info, {
    openSocket: () => new WebSocket(socketUrl(info.server)),
    createPeer: (iceServers) => new RTCPeerConnection({ iceServers }),
  });
}
