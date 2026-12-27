import { t } from '@jrydesk/i18n';
import type { PermissionKey, Permissions } from '@jrydesk/protocol';

/** Key, name, and what it means where the name alone could surprise. The page is loaded again when the language changes. */
export const PERMISSIONS: readonly (readonly [PermissionKey, string, string?])[] = [
  ['input', t('滑鼠與鍵盤')], ['clipboard', t('剪貼簿')], ['files', t('檔案傳輸')], ['audio', t('電腦聲音')], ['draw', t('白板')], ['record', t('錄影')], ['print', t('遠端列印')],
  ['system', t('鎖定與關機'), t('鎖定、睡眠、重新開機與關機')], ['privacy', t('黑屏'), t('遠端操作時蓋住這台電腦的螢幕')], ['tunnel', t('TCP 通道'), t('可連到這台電腦和區域網路上的服務')],
];

export const describe = (p: Permissions): string => {
  const on = PERMISSIONS.filter(([k]) => p[k]).map(([, name]) => name);
  return on.length ? t('可看畫面、{more}', { more: on.join(t('、')) }) : t('只能看畫面');
};
