import { ORG_HEADER, type Attachment, type Id } from '@hive/contracts';
import { ApiError, apiUrl, platform } from '@/shell';

/**
 * Upload one file to `POST /api/chat/attachments` with progress (XMLHttpRequest — fetch has no
 * upload progress). Auth like `api`: cookie in the browser, bearer in the desktop app.
 */
export function uploadAttachment(
  file: File,
  opts: { channelId: Id; orgId: Id; onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl('/api/chat/attachments', { channelId: opts.channelId }));
    xhr.withCredentials = !platform.isNative;
    xhr.setRequestHeader('accept', 'application/json');
    xhr.setRequestHeader(ORG_HEADER, opts.orgId);
    const token = platform.token();
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(e.loaded / e.total, 1));
    };
    xhr.onload = () => {
      let data: { attachment?: Attachment; error?: { code?: string; message?: string } } | null = null;
      try {
        data = JSON.parse(xhr.responseText || 'null');
      } catch {
        data = null;
      }
      if (xhr.status === 201 && data?.attachment) resolve(data.attachment);
      else reject(new ApiError(xhr.status, data?.error?.code ?? 'http_error', data?.error?.message ?? `Błąd ${xhr.status}`));
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', 'Brak połączenia z serwerem Hive5'));
    xhr.onabort = () => reject(new DOMException('Anulowano', 'AbortError'));
    if (opts.signal) {
      if (opts.signal.aborted) {
        reject(new DOMException('Anulowano', 'AbortError'));
        return;
      }
      opts.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    const form = new FormData();
    form.append('channelId', opts.channelId);
    form.append('file', file, file.name);
    xhr.send(form);
  });
}
