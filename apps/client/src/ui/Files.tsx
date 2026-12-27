import { t } from '@jrydesk/i18n';
import type { FileEntry } from '@jrydesk/protocol';
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app.ts';
import { formatBytes } from '../lib/env.ts';
import { dateText } from '../lib/text.ts';
import { fileErrorText } from '../session/failures.ts';
import { saveBlob, savedName } from '../lib/save.ts';
import { groupFolders, type Transfer } from '../session/files.ts';
import { Icon } from './icons.tsx';
import { Btn, Cut } from './paper.tsx';
import { Waiting } from './Connect.tsx';
import { Bar } from './Toasts.tsx';

const PAGE = 200;
const dots = (parts: string[]): string => parts.join(' · ');
type Picker = (o: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;

/** `auto`: finished downloads have already been saved, as on Windows. */
export function Files({ auto = false }: { auto?: boolean }) {
  const { session, state } = useApp();
  const { files } = session;
  const { listing, loading, listError } = state.files;
  const transfers = state.files.transfers.filter((x) => x.from === 'files');
  const folders = state.features.has('tree');
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    if (!session.files.state.listing) session.files.list('');
  }, [session]);

  const go = (path: string) => {
    setFilter('');
    setLimit(PAGE);
    files.list(path);
  };
  /** Writes real folders where the browser can; elsewhere the folder becomes one zip. */
  const getFolder = async (e: FileEntry) => {
    const pick = (window as { showDirectoryPicker?: Picker }).showDirectoryPicker;
    if (auto || !pick) return void files.download(e);
    try {
      files.download(e, await pick.call(window, { mode: 'readwrite' }));
    } catch (err) {
      if ((err as DOMException).name !== 'AbortError') files.download(e);
    }
  };
  const entries = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (listing?.entries ?? []).filter((e) => !q || e.name.toLowerCase().includes(q));
  }, [listing, filter]);

  return (
    <div className="files">
      {transfers.length > 0 && (
        <ul className="transfers" aria-label={t('傳輸')}>
          {transfers.map((x) => (
            <TransferRow key={x.id} transfer={x} auto={auto} />
          ))}
        </ul>
      )}
      <div className="path">
        <button className="icon-btn" aria-label={t('上一層')} title={t('上一層')} disabled={!listing || listing.parent === null} onClick={() => go(listing!.parent!)}>
          <Icon name="up" />
        </button>
        <span className="path-text">{listing?.path || t('遠端電腦')}</span>
        <label className="btn go upload">
          <Cut round={11} />
          <Icon name="upload" />
          {t('上傳')}
          <input
            type="file"
            multiple
            onChange={(e) => {
              files.upload([...(e.target.files ?? [])], listing?.path ?? '');
              e.target.value = '';
            }}
          />
        </label>
        {folders && FOLDER_INPUT && (
          <label className="btn square upload" title={t('上傳資料夾')}>
            <Cut round={11} />
            <Icon name="folderUp" />
            <input
              type="file"
              multiple
              aria-label={t('上傳資料夾')}
              ref={(el) => void el?.setAttribute('webkitdirectory', '')}
              onChange={(e) => {
                for (const f of groupFolders(e.target.files ?? [])) files.uploadFolder(f.name, f.sources, listing?.path ?? '');
                e.target.value = '';
              }}
            />
          </label>
        )}
      </div>
      {listing && !listing.path && <p className="muted small">{t('上傳到「{folder}」', { folder: t('下載\\JRYDesk') })}</p>}
      {listing?.truncated && <p className="muted small">{t('項目太多，只顯示前 {n} 個。', { n: listing.entries.length })}</p>}
      {(listing?.entries.length ?? 0) > 20 && (
        <input className="filter" type="search" placeholder={t('搜尋這個資料夾')} aria-label={t('搜尋這個資料夾')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      {listError && (
        <p className="notice bad" role="alert">
          {fileErrorText(listError)}
          <button className="link" onClick={() => go(listing?.path ?? '')}>
            {t('重新載入')}
          </button>
        </p>
      )}
      <ul className={`entries${loading ? ' loading' : ''}`} aria-busy={loading}>
        {entries.slice(0, limit).map((e) => (
          <li key={e.path}>
            <Entry entry={e} onOpen={() => (e.kind === 'file' ? files.download(e) : go(e.path))} />
            {folders && e.kind === 'dir' && listing?.path && (
              <button className="icon-btn" aria-label={t('下載資料夾 {name}', { name: e.name })} title={t('下載整個資料夾')} onClick={() => void getFolder(e)}>
                <Icon name="download" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {entries.length > limit && (
        <Btn className="wide" onClick={() => setLimit(limit + PAGE)}>
          {t('再顯示 {n} 個', { n: Math.min(PAGE, entries.length - limit) })}
        </Btn>
      )}
      {!loading && listing && entries.length === 0 && <p className="muted empty">{filter ? t('沒有符合的項目') : t('這個資料夾是空的')}</p>}
      {loading && !listing && (
        <p className="busy">
          <Waiting />
          {t('讀取中…')}
        </p>
      )}
    </div>
  );
}

/** iOS has the attribute from 18.4 on, and Android does not. */
const FOLDER_INPUT = typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;

function Entry({ entry: e, onOpen }: { entry: FileEntry; onOpen(): void }) {
  return (
    <button className="entry" onClick={onOpen}>
      <Icon name={e.kind === 'dir' ? 'folder' : e.kind} />
      <span className="entry-text">
        <span>{e.name}</span>
        {e.kind === 'file' && (
          <small className="muted">
            {formatBytes(e.size)}
            {e.modified > 0 && ` · ${dateText(e.modified)}`}
          </small>
        )}
      </span>
      {e.kind === 'file' && <Icon name="download" />}
    </button>
  );
}

function status(x: Transfer, auto: boolean): string {
  const { folder } = x;
  const more = folder?.skipped ? [t('略過 {n} 個', { n: folder.skipped })] : [];
  switch (x.state) {
    case 'queued':
      return t('等候中');
    case 'waiting':
      return t('等待重新連線，已完成 {size}', { size: formatBytes(x.done) });
    case 'active':
      if (folder && !folder.total && !x.size) return t('正在讀取資料夾…');
      return dots([...(folder ? [t('{done} / {total} 個檔案', { done: folder.done, total: folder.total })] : []), `${formatBytes(x.done)} / ${formatBytes(x.size)}`]);
    case 'failed':
      return fileErrorText(x.error ?? 'io');
    default:
      if (x.kind === 'upload') return dots([t('已傳到電腦'), ...more]);
      if (x.saved === undefined && !auto) return dots([formatBytes(x.size), ...more]);
      return dots([t('已存到「{folder}」', { folder: auto ? t('下載\\JRYDesk') : x.saved! }), ...more]);
  }
}

function TransferRow({ transfer: x, auto }: { transfer: Transfer; auto: boolean }) {
  const { session } = useApp();
  const { files } = session;
  const over = x.state === 'finished' || x.state === 'failed';
  const { blob } = x;
  return (
    <li className={`transfer ${x.state}`}>
      <Icon name={x.folder ? (x.kind === 'upload' ? 'folderUp' : 'folder') : x.kind} />
      <span className="entry-text">
        <span>{x.name}</span>
        <small className="muted">{status(x, auto)}</small>
        {!over && <Bar name={x.name} value={x.size ? x.done / x.size : 0} />}
      </span>
      {/* iOS only saves a file in direct response to a tap, so a finished download waits here for one. */}
      {blob && !auto && (
        <button className="link" onClick={() => saveBlob(blob, savedName(x.name, blob))}>
          {t('儲存')}
        </button>
      )}
      {x.retry && (
        <button className="link" onClick={() => files.retry(x.id)}>
          {x.done > 0 ? t('繼續') : t('重試')}
        </button>
      )}
      <button className="icon-btn" aria-label={over ? t('移除 {name}', { name: x.name }) : t('取消 {name}', { name: x.name })} title={over ? t('移除 {name}', { name: x.name }) : t('取消 {name}', { name: x.name })} onClick={() => (over ? files.dismiss(x.id) : files.cancel(x.id))}>
        <Icon name="close" />
      </button>
    </li>
  );
}
