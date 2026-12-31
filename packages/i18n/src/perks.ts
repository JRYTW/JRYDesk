import { t } from './index.ts';

export type Perk = 'time' | 'desks' | 'people' | 'cast' | 'pads';
/** What a member has and the free plan has not. The phones have the same list. */
export const perks = (): { id: Perk; title: string }[] => [
  { id: 'time', title: t('連線時間無限制') },
  { id: 'desks', title: t('同時控制多台裝置') },
  { id: 'people', title: t('多人同時連到你的電腦') },
  { id: 'cast', title: t('手機畫面投影到電腦') },
  { id: 'pads', title: t('虛擬按鍵組') },
];
